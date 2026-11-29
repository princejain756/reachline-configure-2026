#!/usr/bin/env node
// Standalone offline SocketCAN SAE J1939 verifier for user-supplied candump logs
// (e.g. CSU HeavyVehicleCANData candump_kw_drive.txt downloaded directly by the reviewer).
// Usage: node pipeline/scripts/verify-csu-candump.mjs <path-to-candump.txt>

import fs from "node:fs";
import path from "node:path";
import {
  decodeJ1939Frames,
  createGateState,
  evaluateRawMessage,
  commitEventId,
} from "../apps/reachline-gate/logic.js";

const args = process.argv.slice(2);
let filePath = null;
let minWindows = 1;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "-h" || a === "--help") {
    console.error("Usage: node pipeline/scripts/verify-csu-candump.mjs <path-to-candump_kw_drive.txt> [--min-windows <n>]");
    process.exit(0);
  } else if (a === "--min-windows") {
    minWindows = Math.max(1, Number.parseInt(args[++i] || "1", 10) || 1);
  } else if (!filePath) {
    filePath = a;
  }
}
if (!filePath) {
  console.error("Usage: node pipeline/scripts/verify-csu-candump.mjs <path-to-candump_kw_drive.txt> [--min-windows <n>]");
  process.exit(2);
}

const absPath = path.resolve(filePath);
if (!fs.existsSync(absPath)) {
  console.error(`File not found: ${absPath}`);
  process.exit(2);
}

const PGN_ET1 = 65262;
const PGN_EEC1 = 61444;
const PGN_ETC2 = 61445;
const PGN_CCVS1 = 65265;
const PGN_FD1 = 65213;
const PGN_AMB = 65269;
const PGN_DM1 = 65226;
const PAD_FF = ["FF", "FF", "FF", "FF", "FF", "FF", "FF", "FF"];

function parseHexBytes(hexStr) {
  const clean = hexStr.trim().toUpperCase();
  if (clean.length < 16 || clean.length % 2 !== 0) return null;
  const out = [];
  for (let i = 0; i < 16; i += 2) {
    const b = clean.slice(i, i + 2);
    if (!/^[0-9A-F]{2}$/.test(b)) return null;
    out.push(b);
  }
  return out;
}

const rawLines = fs.readFileSync(absPath, "utf8").split(/\r?\n/);
const latched = {
  eec1_61444: null,
  ccvs1_65265: null,
  etc2_61445: null,
  fd1_65213: null,
  amb_65269: null,
  dm1_65226: null,
};

let totalFrames = 0;
let ccvs1Sa00Frames = 0;
let ccvs1Sa31Frames = 0;
let assembledWindows = 0;
let passedWindows = 0;
let dlqRejected = 0;
let fieldMismatches = 0;

const gateState = createGateState();

for (const line of rawLines) {
  const m = line.match(/^\((\d+(?:\.\d+)?)\)\s+\S+\s+([0-9A-Fa-f]{8})#([0-9A-Fa-f]+)\s*$/);
  if (!m) continue;
  totalFrames += 1;

  const evTimeMs = Math.round(Number(m[1]) * 1000);
  const canId = Number.parseInt(m[2], 16) >>> 0;
  const pf = (canId >>> 16) & 0xff;
  const pgn = pf < 240 ? (canId >>> 8) & 0x3ff00 : (canId >>> 8) & 0x3ffff;
  const sa = canId & 0xff;
  const bytes = parseHexBytes(m[3]);
  if (!bytes) continue;

  if (pgn === PGN_EEC1 && sa === 0x00) {
    latched.eec1_61444 = bytes;
  } else if (pgn === PGN_CCVS1) {
    if (sa === 0x00) {
      ccvs1Sa00Frames += 1;
      latched.ccvs1_65265 = bytes;
    } else if (sa === 0x31) {
      ccvs1Sa31Frames += 1;
    }
  } else if (pgn === PGN_ETC2 && sa === 0x00) {
    latched.etc2_61445 = bytes;
  } else if (pgn === PGN_FD1 && sa === 0x00) {
    latched.fd1_65213 = bytes;
  } else if (pgn === PGN_AMB && sa === 0x00) {
    latched.amb_65269 = bytes;
  } else if (pgn === PGN_DM1) {
    latched.dm1_65226 = bytes;
  } else if (pgn === PGN_ET1 && sa === 0x00) {
    if (!latched.eec1_61444 || !latched.ccvs1_65265 || !latched.fd1_65213 || !latched.amb_65269 || !latched.dm1_65226) {
      continue;
    }
    assembledWindows += 1;
    const frames = {
      et1_65262: bytes,
      eec1_61444: latched.eec1_61444,
      ccvs1_65265: latched.ccvs1_65265,
      etc2_61445: latched.etc2_61445 || PAD_FF,
      fd1_65213: latched.fd1_65213,
      amb_65269: latched.amb_65269,
      dm1_65226: latched.dm1_65226,
    };

    const b = (hex) => Number.parseInt(hex, 16);
    const rawCoolantByte = b(frames.et1_65262[0]);
    const rawFuelByte = b(frames.et1_65262[1]);
    const rawOilVal = b(frames.et1_65262[2]) | (b(frames.et1_65262[3]) << 8);
    const rawTorqueByte = b(frames.eec1_61444[2]);
    const rawRpmVal = b(frames.eec1_61444[3]) | (b(frames.eec1_61444[4]) << 8);
    const rawSpdVal = b(frames.ccvs1_65265[1]) | (b(frames.ccvs1_65265[2]) << 8);
    const rawAmbVal = b(frames.amb_65269[3]) | (b(frames.amb_65269[4]) << 8);

    const expectedMasked = rawCoolantByte >= 0xfb;
    const refCoolant = expectedMasked ? null : rawCoolantByte - 40;
    const refFuel = rawFuelByte >= 0xfb ? null : rawFuelByte - 40;
    const refOil = rawOilVal <= 0xfaff ? Number(((rawOilVal * 0.03125) - 273).toFixed(1)) : null;
    const refTorque = rawTorqueByte >= 0xfb ? null : rawTorqueByte - 125;
    const refRpm = rawRpmVal <= 0xfaff ? Math.round(rawRpmVal * 0.125) : null;
    const refSpeed = rawSpdVal <= 0xfaff ? Number((rawSpdVal / 256).toFixed(1)) : null;
    const refAmb = rawAmbVal <= 0xfaff ? Number(((rawAmbVal * 0.03125) - 273).toFixed(1)) : null;

    const dec = decodeJ1939Frames(frames);
    if (!dec.ok) {
      dlqRejected += 1;
      continue;
    }

    const env = {
      schema_version: "reachline.telemetry.v2",
      event_id: `ext-candump-${assembledWindows}`,
      trace_id: `trace-ext-${assembledWindows}`,
      run_id: "offline_candump_verify",
      vehicle_id: "EXT-CAN",
      plate: "EXT-J1939",
      event_time_ms: evTimeMs,
      t_sim_ms: evTimeMs,
      seq: assembledWindows,
      gps: { lat: 0, lon: 0, alt_m: 0, corridor_km: 0, grade_pct: 0, speed_kmh: refSpeed },
      can_gateway: { frames },
    };

    const res = evaluateRawMessage(
      JSON.stringify(env),
      { partition: 0, offset: String(assembledWindows) },
      gateState,
      evTimeMs + 5
    );
    if (!res.norm || (res.dlq && res.dlq.kind === "rejected_frame")) {
      dlqRejected += 1;
      continue;
    }
    passedWindows += 1;
    if (res.eventIdToCommit) commitEventId(gateState, res.eventIdToCommit);

    const n = res.norm;
    const checks = [
      [n.j1939.spn110_masked, expectedMasked],
      [n.j1939.coolant_c, refCoolant],
      [n.j1939.fuel_c, refFuel],
      [n.j1939.oil_c, refOil],
      [n.j1939.torque_pct, refTorque],
      [n.j1939.rpm, refRpm],
      [n.j1939.ambient_c, refAmb],
      [n.gps.speed_kmh, refSpeed],
    ];
    for (const [actual, expected] of checks) {
      if (actual === undefined || actual !== expected) fieldMismatches += 1;
    }
  }
}

console.log(
  JSON.stringify(
    {
      file: path.basename(absPath),
      min_windows: minWindows,
      total_frames: totalFrames,
      ccvs1_sa00_frames: ccvs1Sa00Frames,
      ccvs1_sa31_collisions: ccvs1Sa31Frames,
      assembled_windows: assembledWindows,
      passed_windows: passedWindows,
      dlq_rejected: dlqRejected,
      field_mismatches: fieldMismatches,
    },
    null,
    2
  )
);

if (
  assembledWindows < minWindows ||
  passedWindows !== assembledWindows ||
  dlqRejected > 0 ||
  fieldMismatches > 0
) {
  process.exit(1);
}
