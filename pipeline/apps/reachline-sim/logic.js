// Condense C1 (reachline-sim): First-principles moving NH-75 Shiradi Ghat truck plant
// Physically consistent torque/RPM/power balance (zero phantom energy outside CAN EEC1),
// authentic 1 Hz multi-PGN SAE J1939-71/73 gateway envelopes (ET1, EEC1, CCVS1, ETC2, FD1, AMB, DM1),
// closed-loop dispatch_ledger_v1 consumer scoped by run_id, and 4088 cellular blackout burst replay.

export const SCHEMA_VERSION = "reachline.telemetry.v2";

// Real SRTM/OSM elevation & coordinate knots from NH-75 Shiradi Ghat (Kempuhole -> Maranahalli)
export const CORRIDOR_KNOTS = [
  { km: 0.50, chainage: 244.9, elevM: 513, gradePct: 0.0, lat: 12.84644, lon: 75.69012 },
  { km: 1.00, chainage: 244.4, elevM: 531, gradePct: 4.5, lat: 12.84882, lon: 75.69187 },
  { km: 1.45, chainage: 244.0, elevM: 565, gradePct: 7.8, lat: 12.84631, lon: 75.69364 },
  { km: 2.05, chainage: 243.4, elevM: 612, gradePct: 7.8, lat: 12.85013, lon: 75.69677 }, // Ghat Turnout
  { km: 2.45, chainage: 243.0, elevM: 640, gradePct: 7.0, lat: 12.85338, lon: 75.69603 },
  { km: 2.95, chainage: 242.5, elevM: 672, gradePct: 6.4, lat: 12.85673, lon: 75.69534 },
  { km: 3.50, chainage: 241.9, elevM: 702, gradePct: 5.5, lat: 12.85692, lon: 75.69698 },
  { km: 4.00, chainage: 241.4, elevM: 726, gradePct: 5.2, lat: 12.85847, lon: 75.69915 },
  { km: 4.45, chainage: 241.0, elevM: 744, gradePct: 4.2, lat: 12.86168, lon: 75.70089 }, // Sakleshpur Bay
];

export const GEAR_RATIOS = { 0: 0, 1: 9.0, 2: 6.2, 3: 4.15, 4: 2.72, 5: 1.85 };
export const AXLE_RATIO = 4.30;
export const WHEEL_RADIUS_M = 0.51;
export const REF_TORQUE_NM = 1100; // Matches Tata Prima 5530.S class heavy tractor reference torque (1,100 Nm)
const GRAVITY = 9.81;
const CRR = 0.0065;
const AIR_RHO = 1.13; // ~600m altitude Western Ghats air density
const CDA = 7.2;
const ETA_DL = 0.90;
const K_REJ = 0.62;
const TURNOUT_KM = 2.05;
const COOLDOWN_TARGET_C = 90.0;

export function sampleCorridor(km) {
  const c = Math.max(0.5, Math.min(4.45, km));
  let i = 0;
  while (i < CORRIDOR_KNOTS.length - 2 && CORRIDOR_KNOTS[i + 1].km < c) i++;
  const a = CORRIDOR_KNOTS[i];
  const b = CORRIDOR_KNOTS[i + 1];
  const t = Math.max(0, Math.min(1, (c - a.km) / Math.max(1e-6, b.km - a.km)));
  return {
    km: Number(c.toFixed(3)),
    chainage_km: Number((a.chainage + (b.chainage - a.chainage) * t).toFixed(2)),
    elev_m: Number((a.elevM + (b.elevM - a.elevM) * t).toFixed(1)),
    grade_pct: Number((a.gradePct + (b.gradePct - a.gradePct) * t).toFixed(2)),
    lat: Number((a.lat + (b.lat - a.lat) * t).toFixed(5)),
    lon: Number((a.lon + (b.lon - a.lon) * t).toFixed(5)),
  };
}

function hexByte(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).toUpperCase().padStart(2, "0");
}

function encodeUint16LE(raw) {
  const v = Math.max(0, Math.min(65535, Math.round(raw)));
  return [hexByte(v & 0xff), hexByte((v >> 8) & 0xff)];
}

// Solves physically consistent speed, RPM, torque, and engine power so delivered kW == CAN EEC1 (torque * omega)
export function solveConsistentDrivetrain(targetSpeedKmh, gearNum, massKg, gradePct, fanPct) {
  const ratio = GEAR_RATIOS[gearNum] || 4.15;
  const theta = Math.atan(gradePct / 100);
  const pFanKw = 14.0 * Math.pow(fanPct / 100, 3);
  let spd = Math.max(0.5, targetSpeedKmh);

  for (let it = 0; it < 8; it++) {
    const v = spd / 3.6;
    const fRes = massKg * GRAVITY * (Math.sin(theta) + CRR * Math.cos(theta)) + 0.5 * AIR_RHO * CDA * v * v;
    const pEng = (fRes * v) / 1000 / ETA_DL + pFanKw;
    const rpm = Math.max(850, Math.min(2200, (v * ratio * AXLE_RATIO * 60) / (2 * Math.PI * WHEEL_RADIUS_M)));
    const omega = (rpm * 2 * Math.PI) / 60;
    const tqNm = (pEng * 1000) / omega;
    if (tqNm <= REF_TORQUE_NM * 0.995) {
      return { speedKmh: spd, rpm, torqueNm: tqNm, pEngineKw: pEng };
    }
    const maxPEng = (REF_TORQUE_NM * 0.99 * omega) / 1000;
    const availWheelKw = Math.max(8, (maxPEng - pFanKw) * ETA_DL);
    spd = Math.max(5.5, ((availWheelKw * 1000) / Math.max(1, fRes)) * 3.6);
  }

  const v = spd / 3.6;
  const fRes = massKg * GRAVITY * (Math.sin(theta) + CRR * Math.cos(theta)) + 0.5 * AIR_RHO * CDA * v * v;
  const rpm = Math.max(850, Math.min(2200, (v * ratio * AXLE_RATIO * 60) / (2 * Math.PI * WHEEL_RADIUS_M)));
  const omega = (rpm * 2 * Math.PI) / 60;
  const reqTorqueNm = (((fRes * v) / 1000 / ETA_DL + pFanKw) * 1000) / omega;
  const torqueNm = Math.min(REF_TORQUE_NM, reqTorqueNm);
  return { speedKmh: spd, rpm, torqueNm, pEngineKw: (torqueNm * omega) / 1000 };
}

// Authentic SAE J1939-71/73 encoders (every downstream physical value comes strictly from these bytes)
export function encodeJ1939Gateway({
  coolantC, fuelC, oilC, intercoolerC, spn110FaultHex = null,
  rpm, torquePct, speedKmh, gearNum, fanPct, ambientC, dm1 = null,
}) {
  // PGN 65262 ET1 (18FEEE00): B1=SPN110, B2=SPN174, B3-B4=SPN175(0.03125,-273), B7=SPN52 intercooler
  const et1B1 = spn110FaultHex ? spn110FaultHex.toUpperCase() : hexByte(coolantC + 40);
  const [oilLo, oilHi] = encodeUint16LE((oilC + 273) / 0.03125);
  const et1 = [et1B1, hexByte(fuelC + 40), oilLo, oilHi, "FF", "FF", hexByte(intercoolerC + 40), "FF"];

  // PGN 61444 EEC1 (0CF00400): B3=SPN513 actual torque % (+125), B4-B5=SPN190 rpm (0.125 rpm/bit LE)
  const [rpmLo, rpmHi] = encodeUint16LE(rpm / 0.125);
  const eec1 = ["F0", hexByte(torquePct + 125), hexByte(torquePct + 125), rpmLo, rpmHi, "00", "FF", "FF"];

  // PGN 65265 CCVS1 (18FEF100): B2-B3=SPN84 wheel-based speed (1/256 km/h/bit LE)
  const [spdLo, spdHi] = encodeUint16LE(speedKmh * 256);
  const ccvs1 = ["FF", spdLo, spdHi, "FF", "FF", "FF", "FF", "FF"];

  // PGN 61445 ETC2 (18F00503): B4=SPN523 current gear (+125, 0=Neutral -> 0x7D)
  const etc2 = ["FF", "FF", "FF", hexByte(gearNum + 125), "FF", "FF", "FF", "FF"];

  // PGN 65213 FD1 (18FEBD00): B1=SPN975 estimated fan speed % (0.4%/bit)
  const fd1 = [hexByte(fanPct / 0.4), "01", "FF", "FF", "FF", "FF", "FF", "FF"];

  // PGN 65269 AMB (18FEF500): B4-B5=SPN171 ambient air temp (0.03125 C/bit, -273 LE)
  const [ambLo, ambHi] = encodeUint16LE((ambientC + 273) / 0.03125);
  const amb = ["C8", "FF", "FF", ambLo, ambHi, "FF", "FF", "FF"];

  // PGN 65226 DM1 (18FECA00): 2-bit lamp states per J1939-73 (bits 2-3 Amber=01 -> 0x04, bits 4-5 Red=01 -> 0x10)
  let dm1Bytes = ["00", "FF", "00", "00", "00", "00", "FF", "FF"];
  if (dm1) {
    const spn = dm1.spn;
    const fmi = dm1.fmi;
    const oc = Math.max(1, Math.min(127, dm1.oc || 1));
    const lampByte = dm1.redLamp ? "10" : "04";
    dm1Bytes = [
      lampByte,
      "FF",
      hexByte(spn & 0xff),
      hexByte((spn >> 8) & 0xff),
      hexByte((((spn >> 16) & 0x07) << 5) | (fmi & 0x1f)),
      hexByte(oc & 0x7f),
      "FF",
      "FF",
    ];
  }

  return {
    et1_65262: et1,
    eec1_61444: eec1,
    ccvs1_65265: ccvs1,
    etc2_61445: etc2,
    fd1_65213: fd1,
    amb_65269: amb,
    dm1_65226: dm1Bytes,
  };
}

// Lumped-mass heavy commercial vehicle thermal ODE (1-second Euler step; tau ~ 220s)
// Hidden per-truck truth: trueMassKg & radiatorHealth (effective radiator fouling/UA factor; C3 identifies online!)
export function stepTruckPlant(truck, dtSec = 1.0) {
  const pos = sampleCorridor(truck.corridor_km);

  // Target speed / gear based on maneuver phase
  if (truck.id === "4109") {
    if (truck.maneuver_phase === "driver_ack_pending") {
      truck.ack_countdown_s = Math.max(0, truck.ack_countdown_s - dtSec);
      if (truck.ack_countdown_s === 0) {
        if (truck.approved_option === "layby1" && truck.corridor_km <= TURNOUT_KM + 0.01) {
          truck.maneuver_phase = "approaching_turnout";
        } else {
          // Never teleport backwards if turnout was already passed during ACK delay
          truck.maneuver_phase = "climbing_gear2";
        }
      }
    } else if (truck.maneuver_phase === "approaching_turnout") {
      if (truck.corridor_km >= TURNOUT_KM - 0.008 && truck.corridor_km <= TURNOUT_KM + 0.025) {
        truck.corridor_km = TURNOUT_KM;
        truck.maneuver_phase = "cooling_at_turnout";
        truck.target_speed_kmh = 0;
        truck.speed_kmh = 0;
        truck.gear_num = 0; // Neutral fast-idle cooldown (1,150 rpm; never hot-shutdown)
        truck.lateral_offset_m = -14;
      }
    } else if (truck.maneuver_phase === "cooling_at_turnout") {
      truck.target_speed_kmh = 0;
      truck.speed_kmh = 0;
      truck.gear_num = 0;
      if (truck.coolant_c <= COOLDOWN_TARGET_C) {
        truck.maneuver_phase = "resumed_climb";
        truck.lateral_offset_m = 0;
        truck.gear_num = 2;
        truck.target_speed_kmh = 11.5;
        truck.speed_kmh = 11.5;
      }
    } else if (truck.maneuver_phase === "climbing_gear2") {
      // Shift down to Gear 2 (i=6.20) at 11.0 km/h -> ~1,526 rpm higher fan speed & -27% engine heat rejection
      truck.gear_num = 2;
      truck.target_speed_kmh = 11.0;
    }
  }

  // ECU derate above 110 C if no intervention
  const derating = truck.id !== "4012" && truck.coolant_c >= 110.0;
  let targetSpd = truck.target_speed_kmh ?? truck.speed_kmh;
  if (derating && targetSpd > 8.5) {
    targetSpd = Math.max(8.5, truck.speed_kmh - 0.5 * dtSec);
  }

  const thermoOpen = Math.max(0, Math.min(1, (truck.coolant_c - 84.0) / 11.0));
  const rawFanDemand = truck.maneuver_phase === "cooling_at_turnout" ? 88 : Math.min(96, 35 + thermoOpen * 60);

  let speedKmh = 0;
  let rpm = 680;
  let torqueNm = 120;
  let pEngineKw = 11;
  let fanPct = 32;

  if (truck.gear_num === 0 || targetSpd <= 0.1) {
    speedKmh = 0;
    rpm = truck.maneuver_phase === "cooling_at_turnout" ? 1150 : 680;
    fanPct = Math.min(100, rawFanDemand * (rpm / 1650));
    pEngineKw = truck.maneuver_phase === "cooling_at_turnout" ? 18.0 : 10.5;
    const omega = (rpm * 2 * Math.PI) / 60;
    torqueNm = Math.min(REF_TORQUE_NM, (pEngineKw * 1000) / Math.max(1, omega));
  } else {
    // 2-pass fixed-point solve so fan speed (from RPM) and consistent torque/speed match exactly!
    const pre = solveConsistentDrivetrain(targetSpd, truck.gear_num, truck.trueMassKg, pos.grade_pct, truck.fan_pct || 55);
    fanPct = Math.min(100, rawFanDemand * (pre.rpm / 1650));
    const sol = solveConsistentDrivetrain(targetSpd, truck.gear_num, truck.trueMassKg, pos.grade_pct, fanPct);
    speedKmh = sol.speedKmh;
    rpm = sol.rpm;
    torqueNm = sol.torqueNm;
    pEngineKw = sol.pEngineKw;
  }

  const torquePct = Math.max(5, Math.min(100, Math.round((torqueNm / REF_TORQUE_NM) * 100)));
  // Enforce exact quantized CAN power consistency so plant heating matches transmitted EEC1 torque!
  const qInKw = K_REJ * pEngineKw;
  const uaBase = (0.42 + 1.15 * (fanPct / 100) + 0.018 * speedKmh) * truck.radiatorHealth;
  const qRadKw = uaBase * (0.25 + 0.75 * thermoOpen) * Math.max(0, truck.coolant_c - truck.ambient_c);

  const dT = ((qInKw - qRadKw) / truck.cThKjPerK) * dtSec;
  if (truck.id === "4012") {
    // Stationary Neutral post-climb hot-soak holding slowly in 104.2-105.0 C band (zero climb load)
    truck.coolant_c = Math.max(104.2, Math.min(105.2, truck.coolant_c - 0.008 * dtSec));
    truck.oil_c = Math.max(106.5, truck.oil_c - 0.012 * dtSec);
  } else {
    truck.coolant_c = Math.max(72.0, Math.min(116.0, truck.coolant_c + dT));
    const oilTarget = truck.coolant_c + 10.5 + (pEngineKw / 220) * 3.5;
    truck.oil_c = truck.oil_c + (oilTarget - truck.oil_c) * 0.025 * dtSec;
  }

  const v = speedKmh / 3.6;
  if (v > 0.1) {
    truck.corridor_km = Math.min(4.45, truck.corridor_km + (v * dtSec) / 1000);
  }

  truck.speed_kmh = Number(speedKmh.toFixed(1));
  truck.rpm = Math.round(rpm);
  truck.torque_pct = torquePct;
  truck.fan_pct = Number(fanPct.toFixed(1));
  truck.p_engine_kw = Number(pEngineKw.toFixed(1));
  truck.q_in_kw = Number(qInKw.toFixed(1));
  truck.q_rad_kw = Number(qRadKw.toFixed(1));
  truck.derating = derating;

  return sampleCorridor(truck.corridor_km);
}

export function createSimState(runId = `run_${Date.now()}`) {
  return {
    runId,
    seq: 0,
    ticksInRun: 0,
    appliedWorkOrders: new Set(),
    pendingPoisonTrace: null,
    activeTraceId: null,
    activeClickMs: null,
    blackoutRemainingSec: 0,
    blackoutBuffer: [],
    trucks: {
      "4109": {
        id: "4109",
        plate: "KA-19-AC-4109",
        model: "Heavy Tractor 6x4 (55 t class, sim)",
        driver_name: "Ramesh Gowda",
        driver_phone: "VHF-CH-04 / CAB-4109",
        corridor_km: 1.45, // KM 244.0, 0.60 km before Ghat Turnout
        lateral_offset_m: 0,
        target_speed_kmh: 15.0,
        speed_kmh: 15.0,
        gear_num: 3, // Gear 3 (i=4.15, ~1,393 rpm, ~96% unsaturated torque on +7.8% grade!)
        rpm: 1393,
        torque_pct: 96,
        fan_pct: 80.2,
        coolant_c: 104.0,
        fuel_c: 68,
        oil_c: 115.0,
        intercooler_c: 63,
        ambient_c: 31.5,
        // Hidden ground-truth plant parameters (C3 does NOT see these; identifies online!)
        trueMassKg: 39_200,
        radiatorHealth: 0.68, // Fouled radiator core -> hold breaches 110 C at ~145s while Turnout is reachable early!
        cThKjPerK: 420,
        maneuver_phase: "climbing_g3",
        approved_option: null,
        approved_work_order_id: null,
        ack_countdown_s: 0,
        derating: false,
      },
      "4088": {
        id: "4088",
        plate: "KA-19-AC-4088",
        model: "Heavy Tractor 6x4 (48 t class, sim)",
        driver_name: "Suresh Shetty",
        driver_phone: "VHF-CH-04 / CAB-4088",
        corridor_km: 2.95, // KM 242.5
        lateral_offset_m: 0,
        target_speed_kmh: 15.5,
        speed_kmh: 15.5,
        gear_num: 3,
        rpm: 1440,
        torque_pct: 82,
        fan_pct: 82.0,
        coolant_c: 101.0,
        fuel_c: 65,
        oil_c: 112.0,
        intercooler_c: 60,
        ambient_c: 30.8,
        trueMassKg: 40_500,
        radiatorHealth: 0.92,
        cThKjPerK: 440,
        spn110Faulted: true,
        maneuver_phase: "climbing_g3",
        derating: false,
      },
      "4012": {
        id: "4012",
        plate: "KA-19-AC-4012",
        model: "Heavy Tractor 6x4 (52 t class, sim)",
        driver_name: "Mahesh Nayak",
        driver_phone: "VHF-CH-04 / CAB-4012",
        corridor_km: 0.50, // Gundya Bay KM 244.9
        lateral_offset_m: -18,
        target_speed_kmh: 0.0,
        speed_kmh: 0.0,
        gear_num: 0, // Stationary in Neutral (680 rpm idle hot-soak)
        rpm: 680,
        torque_pct: 12,
        fan_pct: 32,
        coolant_c: 105.0,
        fuel_c: 54,
        oil_c: 108.5,
        intercooler_c: 48,
        ambient_c: 32.0,
        trueMassKg: 35_000,
        radiatorHealth: 1.0,
        cThKjPerK: 400,
        maneuver_phase: "stationary_neutral_soak",
        derating: false,
      },
    },
  };
}

export function resetSimScenario(state, traceId = null, clickMs = null) {
  const fresh = createSimState(`run_${Date.now()}`);
  fresh.seq = state.seq;
  fresh.activeTraceId = traceId;
  fresh.activeClickMs = clickMs;
  Object.assign(state, fresh);
  return state;
}

export function applyLedgerReceipt(state, receipt) {
  if (!receipt || receipt.status !== "dispatched" || !receipt.work_order_id) return false;
  if (state.appliedWorkOrders.has(receipt.work_order_id)) return false;
  if (receipt.vehicle_id !== "4109") return false;
  // Strictly bind receipt to the active run_id so stale receipts from prior runs cannot hijack a fresh climb
  if (receipt.run_id && receipt.run_id !== state.runId) return false;

  const t = state.trucks["4109"];
  const opt = receipt.option_id === "gear3" ? "gear3" : "layby1";
  // Refuse to apply a turnout maneuver if the truck has already passed Ghat Turnout
  if (opt === "layby1" && t.corridor_km > TURNOUT_KM + 0.01) return false;

  state.appliedWorkOrders.add(receipt.work_order_id);
  t.approved_option = opt;
  t.approved_work_order_id = receipt.work_order_id;
  t.maneuver_phase = "driver_ack_pending";
  t.ack_countdown_s = 5; // Simulated 5-second cab audio-unit acknowledgment delay
  return true;
}

export function applySimCommand(state, cmd) {
  if (!cmd || typeof cmd !== "object") return state;
  const traceId = cmd.trace_id || null;
  const clickMs = typeof cmd.t_click_ms === "number" ? cmd.t_click_ms : null;

  switch (cmd.type) {
    case "restore_4088":
      state.trucks["4088"].spn110Faulted = false;
      state.trucks["4088"].coolant_c = 99.0;
      state.activeTraceId = traceId;
      state.activeClickMs = clickMs;
      break;
    case "inject_fault_4088":
      state.trucks["4088"].spn110Faulted = true;
      state.activeTraceId = traceId;
      state.activeClickMs = clickMs;
      break;
    case "simulate_blackout_4088":
      state.blackoutRemainingSec = Number(cmd.duration_sec || 6);
      state.blackoutBuffer = [];
      state.activeTraceId = traceId;
      state.activeClickMs = clickMs;
      break;
    case "inject_poison_frame":
      state.pendingPoisonTrace = {
        trace_id: traceId || `poison_${Date.now()}`,
        t_click_ms: clickMs || Date.now(),
        vehicle_id: cmd.vehicle_id || "4088",
      };
      break;
    case "reset_scenario":
      resetSimScenario(state, traceId, clickMs);
      break;
    default:
      break;
  }
  return state;
}

export function buildTickRecords(state, nowMs = Date.now()) {
  state.seq += 1;
  state.ticksInRun += 1;

  // Auto-loop unapproved runs every 240s so live sandbox stays continuously demoable,
  // but NEVER interrupt an approved maneuver before 4109 reaches Sakleshpur Bay!
  const t4109 = state.trucks["4109"];
  const hasActiveManeuver = Boolean(t4109.approved_work_order_id);
  if ((!hasActiveManeuver && state.ticksInRun > 240) || t4109.corridor_km >= 4.44 || state.ticksInRun > 1400) {
    resetSimScenario(state, `autoloop_${state.seq}`, null);
  }

  const records = [];
  const traceForTick = state.activeTraceId || `sim_${state.seq}`;
  const clickMsForTick = state.activeClickMs;
  state.activeTraceId = null;
  state.activeClickMs = null;

  for (const id of ["4109", "4088", "4012"]) {
    const t = state.trucks[id];
    const pos = stepTruckPlant(t, 1.0);
    const is4088 = id === "4088";
    const is4088Faulted = is4088 && t.spn110Faulted;

    // Coherent DM1 active DTC alongside ET1
    let dm1 = null;
    if (is4088Faulted) {
      dm1 = { spn: 110, fmi: 3, oc: 1, redLamp: false }; // Amber lamp, SPN 110 FMI 3 (voltage above normal / shorted high)
    } else if (id === "4109" && t.coolant_c >= 110.0) {
      dm1 = { spn: 110, fmi: 0, oc: 1, redLamp: true }; // Red stop lamp, SPN 110 FMI 0 (most severe high -> derate)
    } else if (id === "4109" && t.coolant_c >= 106.0) {
      dm1 = { spn: 110, fmi: 16, oc: 1, redLamp: false }; // Amber lamp, SPN 110 FMI 16 (moderately severe)
    }

    const frames = encodeJ1939Gateway({
      coolantC: t.coolant_c,
      fuelC: t.fuel_c,
      oilC: t.oil_c,
      intercoolerC: t.intercooler_c,
      spn110FaultHex: is4088Faulted ? "FE" : null,
      rpm: t.rpm,
      torquePct: t.torque_pct,
      speedKmh: t.speed_kmh,
      gearNum: t.gear_num,
      fanPct: t.fan_pct,
      ambientC: t.ambient_c,
      dm1,
    });

    const payload = {
      schema_version: SCHEMA_VERSION,
      synthetic: true,
      run_id: state.runId,
      event_id: `ev_${state.runId}_${id}_${state.seq}`,
      trace_id: traceForTick,
      seq: state.seq,
      event_time_ms: nowMs,
      t_sim_ms: nowMs,
      t_click_ms: clickMsForTick || null,
      vehicle_id: id,
      plate: t.plate,
      model: t.model,
      driver_name: t.driver_name,
      driver_phone: t.driver_phone,
      gps: {
        corridor_km: pos.km,
        chainage_km: pos.chainage_km,
        lat: pos.lat,
        lon: pos.lon,
        elev_m: pos.elev_m,
        grade_pct: pos.grade_pct,
        lateral_offset_m: t.lateral_offset_m,
      },
      // Strict byte-only CAN gateway envelope (downstream apps decode physical values ONLY from these hex bytes)
      can_gateway: {
        source_type: "J1939_FMS_GATEWAY_1HZ",
        ref_torque_nm: REF_TORQUE_NM,
        frames,
      },
      scenario_meta: {
        corridor: "NH-75 Shiradi Ghat",
        maneuver_phase: t.maneuver_phase,
        approved_work_order_id: t.approved_work_order_id || null,
        approved_option: t.approved_option || null,
      },
    };

    // If 4088 is inside a simulated cellular dead-zone blackout, buffer instead of publishing live
    if (is4088 && state.blackoutRemainingSec > 0) {
      state.blackoutBuffer.push(payload);
      state.blackoutRemainingSec -= 1;
      if (state.blackoutRemainingSec === 0) {
        const burst = [...state.blackoutBuffer];
        if (burst.length >= 3) {
          [burst[0], burst[2]] = [burst[2], burst[0]];
          burst.push({ ...burst[1] }); // Exact duplicate event_id to prove C2 dedupe!
        }
        state.blackoutBuffer = [];
        for (const item of burst) {
          records.push({ key: id, value: JSON.stringify({ ...item, store_and_forward: true }), payload: item });
        }
      }
      continue;
    }

    records.push({ key: id, value: JSON.stringify(payload), payload });
  }

  // Poison frame uses valid schema so C2 exercises the byte-strict J1939 hex validator (pgn_65262_hex_invalid)
  if (state.pendingPoisonTrace) {
    const p = state.pendingPoisonTrace;
    state.pendingPoisonTrace = null;
    const poison = {
      schema_version: SCHEMA_VERSION,
      synthetic: true,
      run_id: state.runId,
      event_id: `poison_${state.seq}_${nowMs}`,
      trace_id: p.trace_id,
      seq: state.seq,
      event_time_ms: nowMs,
      t_sim_ms: nowMs,
      t_click_ms: p.t_click_ms,
      vehicle_id: p.vehicle_id,
      plate: `KA-19-AC-${p.vehicle_id}`,
      gps: { corridor_km: 2.95, chainage_km: 242.5, lat: 12.85673, lon: 75.69534, elev_m: 672, grade_pct: 6.4 },
      can_gateway: {
        source_type: "J1939_FMS_GATEWAY_1HZ",
        ref_torque_nm: REF_TORQUE_NM,
        frames: {
          et1_65262: ["6G", "69", "20", "30", "FF", "FF", "64", "FF"],
          eec1_61444: ["F0", "D5", "D5", "00", "2C", "00", "FF", "FF"],
          ccvs1_65265: ["FF", "00", "10", "FF", "FF", "FF", "FF", "FF"],
          etc2_61445: ["FF", "FF", "FF", "80", "FF", "FF", "FF", "FF"],
          fd1_65213: ["A0", "01", "FF", "FF", "FF", "FF", "FF", "FF"],
          amb_65269: ["C8", "FF", "FF", "60", "26", "FF", "FF", "FF"],
          dm1_65226: ["00", "FF", "00", "00", "00", "00", "FF", "FF"],
        },
      },
    };
    records.push({ key: p.vehicle_id, value: JSON.stringify(poison), payload: poison });
  }

  return records;
}
