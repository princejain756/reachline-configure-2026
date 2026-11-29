import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  decodeJ1939Frames,
  createGateState,
  evaluateRawMessage,
  commitEventId,
} from "../apps/reachline-gate/logic.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.join(__dirname, "fixtures", "csu_kenworth_t660_j1939_sample.json");
const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

const toHexArr = (hex) => {
  const out = [];
  for (let i = 0; i < hex.length; i += 2) out.push(hex.slice(i, i + 2).toUpperCase());
  return out;
};

test("1. Real-world 2015 Kenworth T660 (PACCAR MX-13) SAE J1939 frames decode identically to spec", () => {
  assert.equal(fixture.source.full_drive_assembled_windows, 411);
  assert.equal(fixture.source.full_drive_c2_gate_passed, 411);
  assert.equal(fixture.source.full_drive_c2_gate_rejected, 0);
  assert.equal(fixture.windows.length, 8);

  const gateState = createGateState();

  for (const w of fixture.windows) {
    const frames = {
      et1_65262: toHexArr(w.source_frames.et1_65262.data),
      eec1_61444: toHexArr(w.source_frames.eec1_61444.data),
      ccvs1_65265: toHexArr(w.source_frames.ccvs1_65265.data),
      etc2_61445: toHexArr(w.source_frames.etc2_61445.data),
      fd1_65213: toHexArr(w.source_frames.fd1_65213.data),
      amb_65269: toHexArr(w.source_frames.amb_65269.data),
      dm1_65226: toHexArr(w.source_frames.dm1_65226.data),
    };

    // Independent SAE J1939-71 reference calculations directly from raw SocketCAN bytes
    const et1Hex = w.source_frames.et1_65262.data;
    const refCoolant = parseInt(et1Hex.slice(0, 2), 16) - 40;
    const refFuel = parseInt(et1Hex.slice(2, 4), 16) - 40;
    const refOilRaw = parseInt(et1Hex.slice(4, 6), 16) | (parseInt(et1Hex.slice(6, 8), 16) << 8);
    const refOil = Number((refOilRaw * 0.03125 - 273).toFixed(1));

    const eecHex = w.source_frames.eec1_61444.data;
    const refTorque = parseInt(eecHex.slice(4, 6), 16) - 125;
    const refRpmRaw = parseInt(eecHex.slice(6, 8), 16) | (parseInt(eecHex.slice(8, 10), 16) << 8);
    const refRpm = Math.round(refRpmRaw * 0.125);

    const ccvsHex = w.source_frames.ccvs1_65265.data;
    const refSpdRaw = parseInt(ccvsHex.slice(2, 4), 16) | (parseInt(ccvsHex.slice(4, 6), 16) << 8);
    const refSpeed = Number((refSpdRaw / 256).toFixed(1));

    const ambHex = w.source_frames.amb_65269.data;
    const refAmbRaw = parseInt(ambHex.slice(6, 8), 16) | (parseInt(ambHex.slice(8, 10), 16) << 8);
    const refAmb = Number((refAmbRaw * 0.03125 - 273).toFixed(1));

    const dec = decodeJ1939Frames(frames);
    assert.equal(dec.ok, true, `window seq=${w.seq} should decode`);
    assert.equal(dec.coolantC, refCoolant);
    assert.equal(dec.fuelC, refFuel);
    assert.equal(dec.oilC, refOil);
    assert.equal(dec.torquePct, refTorque);
    assert.equal(dec.rpm, refRpm);
    assert.equal(dec.speedKmh, refSpeed);
    assert.equal(dec.ambientC, refAmb);
    // Real PACCAR MX-13 FD1 sends B1=0xFF (N/A) and manual-gearbox T660 omits ETC2 (padded 0xFF)
    assert.equal(dec.fanPct, null);
    assert.equal(dec.gearLabel, "N/A");
    assert.equal(dec.dm1.active, false);

    // Full C2 evaluateRawMessage path with matching reachline.telemetry.v2 envelope
    const env = {
      schema_version: "reachline.telemetry.v2",
      event_id: `csu-kw-t660-${w.seq}`,
      trace_id: `trace-kw-${w.seq}`,
      run_id: "csu_kenworth_t660_2015",
      vehicle_id: "KW-T660",
      plate: "CSU-KW-T660",
      event_time_ms: w.event_time_ms,
      t_sim_ms: w.event_time_ms,
      seq: w.seq,
      gps: { lat: 40.5853, lon: -105.0844, alt_m: 1525, corridor_km: 0.5, grade_pct: 0, speed_kmh: refSpeed },
      can_gateway: { frames },
    };
    const res = evaluateRawMessage(JSON.stringify(env), { partition: 0, offset: String(w.seq) }, gateState, w.event_time_ms + 5);
    assert.ok(res.norm, `window seq=${w.seq} must pass C2 gate`);
    assert.equal(res.dlq, null);
    assert.equal(res.norm.coolant_c, w.verified_output.coolant_c);
    assert.equal(res.norm.oil_c, w.verified_output.oil_c);
    assert.equal(res.norm.j1939.rpm, w.verified_output.rpm);
    assert.equal(res.norm.j1939.speed_kmh, w.verified_output.speed_kmh);
    if (res.eventIdToCommit) commitEventId(gateState, res.eventIdToCommit);
  }
});

test("2. Real-truck multi-ECU CCVS1 collision: SA 0x31 sends 0xFFFF N/A speed while SA 0x00 sends live speed", () => {
  const base = fixture.windows[0].source_frames;
  const sa00Frames = {
    et1_65262: toHexArr(base.et1_65262.data),
    eec1_61444: toHexArr(base.eec1_61444.data),
    ccvs1_65265: toHexArr("F342064000001FFF"), // 18FEF100 (SA 0x00 Engine #1): 6.3 km/h
    etc2_61445: toHexArr("FFFFFFFFFFFFFFFF"),
    fd1_65213: toHexArr(base.fd1_65213.data),
    amb_65269: toHexArr(base.amb_65269.data),
    dm1_65226: toHexArr(base.dm1_65226.data),
  };
  const sa31Frames = {
    ...sa00Frames,
    ccvs1_65265: toHexArr("F3FFFF43CCFFFFFF"), // 18FEF131 (SA 0x31 Cab Controller): SPN 84 = 0xFFFF N/A
  };

  const decEngine = decodeJ1939Frames(sa00Frames);
  const decCab = decodeJ1939Frames(sa31Frames);
  assert.equal(decEngine.speedKmh, 6.3);
  assert.equal(decCab.speedKmh, null);
});

test("3. Specification-derived ET1 byte boundaries (0xFA..0xFF, malformed hex) and DM1 2-bit lamp states", () => {
  const baseFrames = {
    et1_65262: ["90", "64", "A0", "2E", "FF", "FF", "FF", "FF"], // 104 C coolant, 60 C fuel, 100.0 C oil
    eec1_61444: ["01", "83", "8B", "B4", "14", "00", "F0", "FF"],
    ccvs1_65265: ["F3", "42", "06", "40", "00", "00", "1F", "FF"],
    etc2_61445: ["FF", "FF", "FF", "FF", "FF", "FF", "FF", "FF"],
    fd1_65213: ["FF", "F0", "00", "00", "FF", "FF", "FF", "FF"],
    amb_65269: ["C4", "FF", "FF", "26", "25", "FF", "FF", "FF"],
    dm1_65226: ["00", "FF", "00", "00", "00", "00", "FF", "FF"],
  };

  // Protocol-valid ceiling 0xFA (210 C) vs masked indicators 0xFB..0xFF
  const cases = [
    ["90", false, 104, "valid"],
    ["91", false, 105, "valid"],
    ["FA", false, 210, "valid"],
    ["FB", true, null, "reserved_indicator"],
    ["FC", true, null, "reserved_indicator"],
    ["FD", true, null, "reserved_indicator"],
    ["FE", true, null, "error_indicator"],
    ["FF", true, null, "not_available"],
  ];

  for (const [b1, masked, expectedCoolant, expectedQuality] of cases) {
    const dec = decodeJ1939Frames({
      ...baseFrames,
      et1_65262: [b1, "64", "A0", "2E", "FF", "FF", "FF", "FF"],
    });
    assert.equal(dec.ok, true, `ET1 B1=${b1} should parse`);
    assert.equal(dec.spn110Masked, masked, `ET1 B1=${b1} mask mismatch`);
    assert.equal(dec.coolantC, expectedCoolant, `ET1 B1=${b1} coolant mismatch`);
    assert.equal(dec.spn110Quality, expectedQuality, `ET1 B1=${b1} quality mismatch`);
    assert.equal(dec.fuelC, 60, `ET1 B1=${b1} must preserve fuel temp`);
    assert.equal(dec.oilC, 100.0, `ET1 B1=${b1} must preserve oil temp`);
  }

  // Malformed hex rejected
  const bad = decodeJ1939Frames({
    ...baseFrames,
    et1_65262: ["6G", "64", "A0", "2E", "FF", "FF", "FF", "FF"],
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "pgn_65262_hex_invalid");

  // DM1 2-bit amber lamp states: 01b (0x04) ON vs 10b (0x08) reserved vs 11b (0x0C) unavailable vs clear
  const dm1On = decodeJ1939Frames({ ...baseFrames, dm1_65226: ["04", "FF", "6E", "00", "03", "01", "FF", "FF"] });
  assert.equal(dm1On.dm1.active, true);
  assert.equal(dm1On.dm1.spn, 110);
  assert.equal(dm1On.dm1.fmi, 3);
  assert.equal(dm1On.dm1.amberLamp, true);
  assert.equal(dm1On.dm1ConfirmsSpn110Fault, true);

  const dm1Reserved = decodeJ1939Frames({ ...baseFrames, dm1_65226: ["08", "FF", "6E", "00", "03", "01", "FF", "FF"] });
  assert.equal(dm1Reserved.dm1.amberLamp, false);

  const dm1Unavailable = decodeJ1939Frames({ ...baseFrames, dm1_65226: ["0C", "FF", "6E", "00", "03", "01", "FF", "FF"] });
  assert.equal(dm1Unavailable.dm1.amberLamp, false);

  const dm1Clear = decodeJ1939Frames({ ...baseFrames, dm1_65226: ["00", "FF", "00", "00", "00", "00", "FF", "FF"] });
  assert.equal(dm1Clear.dm1.active, false);
});
