import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeJ1939Frames,
  createGateState,
  evaluateRawMessage,
  commitEventId,
} from "../apps/reachline-gate/logic.js";

function hexBytes(arr) {
  return arr.map((b) => b.toString(16).padStart(2, "0").toUpperCase());
}

function encodeSyntheticWindow({
  seq,
  eventTimeMs,
  coolantC,
  fuelC,
  oilC,
  torquePct,
  rpm,
  speedKmh,
  ambientC,
  gearNum = null,
  fanPct = null,
}) {
  const b1 = coolantC + 40;
  const b2 = fuelC + 40;
  const oilRaw = Math.round((oilC + 273) / 0.03125);
  const b3 = oilRaw & 0xff;
  const b4 = (oilRaw >> 8) & 0xff;

  const tqByte = torquePct + 125;
  const rpmRaw = Math.round(rpm / 0.125);
  const rLo = rpmRaw & 0xff;
  const rHi = (rpmRaw >> 8) & 0xff;

  const spdRaw = Math.round(speedKmh * 256);
  const sLo = spdRaw & 0xff;
  const sHi = (spdRaw >> 8) & 0xff;

  const ambRaw = Math.round((ambientC + 273) / 0.03125);
  const aLo = ambRaw & 0xff;
  const aHi = (ambRaw >> 8) & 0xff;

  const gearByte = gearNum === null ? 0xff : gearNum + 125;
  const fanByte = fanPct === null ? 0xff : Math.round(fanPct / 0.4);

  return {
    seq,
    eventTimeMs,
    frames: {
      et1_65262: hexBytes([b1, b2, b3, b4, 0xff, 0xff, 0xff, 0xff]),
      eec1_61444: hexBytes([0xf0, 0xff, tqByte, rLo, rHi, 0xff, 0xff, 0xff]),
      ccvs1_65265: hexBytes([0xf3, sLo, sHi, 0xff, 0xff, 0xff, 0x1f, 0xff]),
      etc2_61445: hexBytes([0xff, 0xff, 0xff, gearByte, 0xff, 0xff, 0xff, 0xff]),
      fd1_65213: hexBytes([fanByte, 0xf1, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff]),
      amb_65269: hexBytes([0xc4, 0xff, 0xff, aLo, aHi, 0xff, 0xff, 0xff]),
      dm1_65226: hexBytes([0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff]),
    },
  };
}

test("1. Synthetic SAE J1939-71/73 multi-PGN suite (including OEM FD1 N/A and absent ETC2 patterns) decodes cleanly", () => {
  const baseTs = 1795900000000;
  const cases = [
    { seq: 1, coolantC: 74, fuelC: 32, oilC: 72.0, torquePct: 12, rpm: 650, speedKmh: 0.0, ambientC: 22.5, gearNum: null, fanPct: null },
    { seq: 2, coolantC: 79, fuelC: 33, oilC: 76.5, torquePct: 48, rpm: 1280, speedKmh: 18.4, ambientC: 23.0, gearNum: null, fanPct: null },
    { seq: 3, coolantC: 84, fuelC: 34, oilC: 81.2, torquePct: 86, rpm: 1680, speedKmh: 42.6, ambientC: 23.5, gearNum: null, fanPct: null },
    { seq: 4, coolantC: 89, fuelC: 36, oilC: 85.8, torquePct: 92, rpm: 1705, speedKmh: 54.5, ambientC: 24.2, gearNum: null, fanPct: null },
    { seq: 5, coolantC: 98, fuelC: 48, oilC: 96.4, torquePct: 94, rpm: 1550, speedKmh: 15.0, ambientC: 30.0, gearNum: 3, fanPct: 88.0 },
    { seq: 6, coolantC: 104, fuelC: 54, oilC: 103.5, torquePct: 95, rpm: 1525, speedKmh: 14.2, ambientC: 31.5, gearNum: 3, fanPct: 96.0 },
    { seq: 7, coolantC: 107, fuelC: 58, oilC: 106.8, torquePct: 72, rpm: 1525, speedKmh: 10.5, ambientC: 32.0, gearNum: 2, fanPct: 100.0 },
    { seq: 8, coolantC: 105, fuelC: 55, oilC: 102.0, torquePct: 8, rpm: 680, speedKmh: 0.0, ambientC: 34.0, gearNum: 0, fanPct: 60.0 },
  ];

  const gateState = createGateState();

  for (const c of cases) {
    const w = encodeSyntheticWindow({ ...c, eventTimeMs: baseTs + c.seq * 1000 });
    const f = w.frames;

    // Independent SAE J1939-71 bit reference calculation directly from encoded hex bytes
    const refCoolant = parseInt(f.et1_65262[0], 16) - 40;
    const refFuel = parseInt(f.et1_65262[1], 16) - 40;
    const refOilRaw = parseInt(f.et1_65262[2], 16) | (parseInt(f.et1_65262[3], 16) << 8);
    const refOil = Number((refOilRaw * 0.03125 - 273).toFixed(1));

    const refTorque = parseInt(f.eec1_61444[2], 16) - 125;
    const refRpmRaw = parseInt(f.eec1_61444[3], 16) | (parseInt(f.eec1_61444[4], 16) << 8);
    const refRpm = Math.round(refRpmRaw * 0.125);

    const refSpdRaw = parseInt(f.ccvs1_65265[1], 16) | (parseInt(f.ccvs1_65265[2], 16) << 8);
    const refSpeed = Number((refSpdRaw / 256).toFixed(1));

    const refAmbRaw = parseInt(f.amb_65269[3], 16) | (parseInt(f.amb_65269[4], 16) << 8);
    const refAmb = Number((refAmbRaw * 0.03125 - 273).toFixed(1));

    const dec = decodeJ1939Frames(f);
    assert.equal(dec.ok, true, `synthetic seq=${w.seq} should decode`);
    assert.equal(dec.coolantC, refCoolant);
    assert.equal(dec.fuelC, refFuel);
    assert.equal(dec.oilC, refOil);
    assert.equal(dec.torquePct, refTorque);
    assert.equal(dec.rpm, refRpm);
    assert.equal(dec.speedKmh, refSpeed);
    assert.equal(dec.ambientC, refAmb);

    if (c.fanPct === null) {
      assert.equal(dec.fanPct, null);
    } else {
      assert.equal(dec.fanPct, c.fanPct);
    }
    if (c.gearNum === null) {
      assert.equal(dec.gearLabel, "N/A");
    } else if (c.gearNum === 0) {
      assert.equal(dec.gearLabel, "N");
    } else {
      assert.equal(dec.gearLabel, `G${c.gearNum}`);
    }
    assert.equal(dec.dm1.active, false);

    // Full C2 evaluateRawMessage path asserting non-undefined normalized schema fields
    const env = {
      schema_version: "reachline.telemetry.v2",
      event_id: `syn-j1939-${w.seq}`,
      trace_id: `trace-syn-${w.seq}`,
      run_id: "synthetic_j1939_suite",
      vehicle_id: "SYN-4109",
      plate: "KA-19-AC-4109",
      event_time_ms: w.eventTimeMs,
      t_sim_ms: w.eventTimeMs,
      seq: w.seq,
      gps: { lat: 12.85, lon: 75.69, alt_m: 620, corridor_km: 1.4, grade_pct: 6.8, speed_kmh: refSpeed },
      can_gateway: { frames: f },
    };

    const res = evaluateRawMessage(
      JSON.stringify(env),
      { partition: 0, offset: String(w.seq) },
      gateState,
      w.eventTimeMs + 5
    );
    assert.ok(res.norm, `synthetic seq=${w.seq} must pass C2 gate`);
    assert.equal(res.dlq, null);
    assert.notEqual(res.norm.j1939.coolant_c, undefined);
    assert.notEqual(res.norm.j1939.oil_c, undefined);
    assert.notEqual(res.norm.gps.speed_kmh, undefined);
    assert.equal(res.norm.j1939.coolant_c, refCoolant);
    assert.equal(res.norm.j1939.oil_c, refOil);
    assert.equal(res.norm.j1939.fuel_c, refFuel);
    assert.equal(res.norm.j1939.torque_pct, refTorque);
    assert.equal(res.norm.j1939.rpm, refRpm);
    assert.equal(res.norm.j1939.ambient_c, refAmb);
    assert.equal(res.norm.gps.speed_kmh, refSpeed);
    if (res.eventIdToCommit) commitEventId(gateState, res.eventIdToCommit);
  }
});

test("2. Multi-ECU CCVS1 collision: SA 0x31 0xFFFF N/A speed vs SA 0x00 live wheel speed", () => {
  const w = encodeSyntheticWindow({
    seq: 1,
    eventTimeMs: 1795900001000,
    coolantC: 88,
    fuelC: 35,
    oilC: 85.0,
    torquePct: 60,
    rpm: 1400,
    speedKmh: 24.5,
    ambientC: 24.0,
  });

  const decEngineSa00 = decodeJ1939Frames(w.frames);
  const decCabSa31 = decodeJ1939Frames({
    ...w.frames,
    ccvs1_65265: ["F3", "FF", "FF", "FF", "FF", "FF", "1F", "FF"],
  });
  assert.equal(decEngineSa00.speedKmh, 24.5);
  assert.equal(decCabSa31.speedKmh, null);
});

test("3. Specification-derived ET1 byte boundaries (0xFA..0xFF, malformed hex) and DM1 2-bit lamp states", () => {
  const baseFrames = {
    et1_65262: ["90", "64", "A0", "2E", "FF", "FF", "FF", "FF"],
    eec1_61444: ["F0", "FF", "89", "E0", "2E", "FF", "FF", "FF"],
    ccvs1_65265: ["F3", "80", "18", "FF", "FF", "FF", "1F", "FF"],
    etc2_61445: ["FF", "FF", "FF", "FF", "FF", "FF", "FF", "FF"],
    fd1_65213: ["FF", "F0", "00", "00", "FF", "FF", "FF", "FF"],
    amb_65269: ["C4", "FF", "FF", "26", "25", "FF", "FF", "FF"],
    dm1_65226: ["00", "FF", "00", "00", "00", "00", "FF", "FF"],
  };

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

  const bad = decodeJ1939Frames({
    ...baseFrames,
    et1_65262: ["6G", "64", "A0", "2E", "FF", "FF", "FF", "FF"],
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "pgn_65262_hex_invalid");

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
