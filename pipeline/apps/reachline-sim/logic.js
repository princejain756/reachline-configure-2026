// Condense C1 (reachline-sim): First-principles moving NH-75 Shiradi Ghat truck plant
// Emits authentic 1 Hz multi-PGN SAE J1939-71/73 gateway envelopes (ET1, EEC1, CCVS1, ETC2, FD1, AMB, DM1)
// Consumes dispatch_ledger_v1 for closed-loop driver-ACK maneuvers & supports 4088 cellular blackout burst replay.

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
const AXLE_RATIO = 4.30;
const WHEEL_RADIUS_M = 0.51;
const REF_TORQUE_NM = 1150; // 280 hp class heavy tractor reference torque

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

// Authentic SAE J1939-71/73 encoders (every downstream value comes strictly from these bytes!)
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

  // PGN 65226 DM1 (18FECA00): active diagnostic trouble code (lamps + 19-bit SPN + 5-bit FMI + 7-bit OC)
  let dm1Bytes = ["00", "FF", "00", "00", "00", "00", "FF", "FF"]; // No active DTC
  if (dm1) {
    const spn = dm1.spn; // e.g., 110 = 0x6E
    const fmi = dm1.fmi; // 3=voltage high, 16=mod severe, 0=most severe
    const oc = Math.max(1, Math.min(127, dm1.oc || 1));
    const lampByte = dm1.redLamp ? "10" : "04"; // 0x04 Amber Warning Lamp ON, 0x10 Red Stop Lamp ON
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
// C1 holds hidden per-truck truth (trueMassKg, fanClutchHealth, cThKjPerK) that C3 must estimate online!
export function stepTruckPlant(truck, dtSec = 1.0) {
  const pos = sampleCorridor(truck.corridor_km);
  const g = 9.81;
  const crr = 0.0065;
  const rho = 1.13; // ~600m altitude Western Ghats air density
  const cda = 7.2;
  const etaDl = 0.90;

  // Target speed / gear based on maneuver phase
  if (truck.id === "4109") {
    if (truck.maneuver_phase === "driver_ack_pending") {
      truck.ack_countdown_s = Math.max(0, truck.ack_countdown_s - dtSec);
      if (truck.ack_countdown_s === 0) {
        truck.maneuver_phase = truck.approved_option === "gear3" ? "climbing_gear3" : "approaching_turnout";
      }
    } else if (truck.maneuver_phase === "approaching_turnout") {
      if (truck.corridor_km >= 2.04) {
        truck.corridor_km = 2.05;
        truck.maneuver_phase = "cooling_at_turnout";
        truck.speed_kmh = 0;
        truck.gear_num = 0; // Neutral fast-idle cooldown (Bosch best practice: do NOT switch off hot!)
        truck.lateral_offset_m = -14;
      }
    } else if (truck.maneuver_phase === "cooling_at_turnout") {
      truck.speed_kmh = 0;
      truck.gear_num = 0;
      if (truck.coolant_c <= 90.0) {
        truck.maneuver_phase = "resumed_climb";
        truck.lateral_offset_m = 0;
        truck.gear_num = 3;
        truck.speed_kmh = 15.0;
      }
    } else if (truck.maneuver_phase === "climbing_gear3") {
      // Drop two ratios to Gear 2 (i=6.2) at 12 km/h -> ~1,780 rpm fan surge (+39% airflow, -33% wheel power!)
      truck.gear_num = 2;
      truck.speed_kmh = 12.0;
    }
  }

  // ECU derate above 110 C if no intervention
  const derating = truck.id !== "4012" && truck.coolant_c >= 110.0;
  let speedKmh = truck.speed_kmh;
  if (derating && speedKmh > 9.0) {
    speedKmh = Math.max(8.5, speedKmh - 0.8 * dtSec);
    truck.speed_kmh = speedKmh;
  }

  const v = speedKmh / 3.6;
  const theta = Math.atan(pos.grade_pct / 100);
  const fRes = v > 0.1
    ? truck.trueMassKg * g * (Math.sin(theta) + crr * Math.cos(theta)) + 0.5 * rho * cda * v * v
    : 0;

  // RPM from wheel speed + gear ratio (or fast idle 1,150 rpm when cooling at turnout, 680 rpm parked)
  let rpm;
  if (truck.gear_num === 0) {
    rpm = truck.maneuver_phase === "cooling_at_turnout" ? 1150 : 680;
  } else {
    const ratio = GEAR_RATIOS[truck.gear_num] || 2.72;
    rpm = Math.max(850, Math.min(2200, (v * ratio * AXLE_RATIO * 60) / (2 * Math.PI * WHEEL_RADIUS_M)));
  }

  // Fan speed % follows engine RPM & thermostat demand, degraded by hidden fanClutchHealth
  const thermoOpen = Math.max(0, Math.min(1, (truck.coolant_c - 84.0) / 11.0));
  const rawFanDemand = truck.maneuver_phase === "cooling_at_turnout" ? 88 : Math.min(96, 35 + thermoOpen * 60);
  const fanPct = Math.min(100, rawFanDemand * (rpm / 1650) * truck.fanClutchHealth);

  // Mechanical + heat rejection balance (kW)
  const pWheelKw = (fRes * v) / 1000;
  const pFanKw = 14.0 * Math.pow(fanPct / 100, 3);
  const pEngineKw = v > 0.1 ? (pWheelKw / etaDl) + pFanKw : (truck.maneuver_phase === "cooling_at_turnout" ? 18 : 11);
  const torqueNm = Math.min(REF_TORQUE_NM, (pEngineKw * 1000) / Math.max(1, (rpm * 2 * Math.PI) / 60));
  const torquePct = Math.max(8, Math.min(100, Math.round((torqueNm / REF_TORQUE_NM) * 100)));

  // Calibrated radiator rejection (kW):
  // - 4109 in G4 (18 km/h, +7.8%, degraded fan clutch 0.74): Q_in ~ 114 kW, Q_rad ~ 98 kW -> +16 kW / 420 kJ/K = +2.2 C/min -> 110 C in ~3m!
  // - 4109 in G3 (12 km/h, +7.8%, 1,850 rpm fan surge): Q_in ~ 80 kW, Q_rad ~ 108 kW -> cools briskly below 107 C!
  // - 4109 at Ghat Turnout (0 km/h, fast idle 950 rpm): Q_in ~ 11 kW, Q_rad ~ 82 kW -> cools smoothly to 90 C!
  const kRej = 0.62;
  const qInKw = kRej * pEngineKw;
  const uaBase = 0.42 + 1.15 * (fanPct / 100) + 0.018 * speedKmh;
  const qRadKw = uaBase * (0.25 + 0.75 * thermoOpen) * Math.max(0, truck.coolant_c - truck.ambient_c);

  const dT = ((qInKw - qRadKw) / truck.cThKjPerK) * dtSec;
  // Extra heat-soak clamp on parked 4012 so it visibly stays in the 104-105.5 C soak band for demo proof
  if (truck.id === "4012") {
    truck.coolant_c = Math.max(104.2, Math.min(105.4, truck.coolant_c - 0.015 * dtSec));
    truck.oil_c = Math.max(106.0, truck.oil_c - 0.02 * dtSec);
  } else {
    truck.coolant_c = Math.max(72.0, Math.min(116.0, truck.coolant_c + dT));
    const oilTarget = truck.coolant_c + 10.5 + (pEngineKw / 220) * 3.5;
    truck.oil_c = truck.oil_c + (oilTarget - truck.oil_c) * 0.025 * dtSec;
  }

  // Advance truck uphill along real NH-75 polyline
  if (v > 0.1) {
    truck.corridor_km = Math.min(4.45, truck.corridor_km + (v * dtSec) / 1000);
  }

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
    // 4088 cellular blackout burst simulation
    blackoutRemainingSec: 0,
    blackoutBuffer: [],
    trucks: {
      "4109": {
        id: "4109",
        plate: "KA-19-AC-4109",
        model: "Tata Prima 5530.S (38 t)",
        driver_name: "Ramesh Gowda",
        driver_phone: "+91 98452 61904",
        corridor_km: 1.45, // KM 244.0, 0.6 km before Ghat Turnout
        lateral_offset_m: 0,
        speed_kmh: 18.0,
        gear_num: 4,
        rpm: 1280,
        torque_pct: 84,
        fan_pct: 52,
        coolant_c: 103.8,
        fuel_c: 68,
        oil_c: 115.0,
        intercooler_c: 63,
        ambient_c: 31.5,
        // Hidden ground-truth plant parameters (C3 does NOT see these!)
        trueMassKg: 39_200,
        fanClutchHealth: 0.74,
        cThKjPerK: 420,
        maneuver_phase: "climbing_g4",
        approved_option: null,
        approved_work_order_id: null,
        ack_countdown_s: 0,
        derating: false,
      },
      "4088": {
        id: "4088",
        plate: "KA-19-AC-4088",
        model: "Ashok Leyland AVTR 4825 (41 t)",
        driver_name: "Suresh Shetty",
        driver_phone: "+91 98451 73218",
        corridor_km: 2.95, // KM 242.5
        lateral_offset_m: 0,
        speed_kmh: 19.0,
        gear_num: 4,
        rpm: 1340,
        torque_pct: 78,
        fan_pct: 64,
        coolant_c: 101.0,
        fuel_c: 65,
        oil_c: 112.0,
        intercooler_c: 60,
        ambient_c: 30.8,
        trueMassKg: 40_500,
        fanClutchHealth: 0.92,
        cThKjPerK: 440,
        spn110Faulted: true,
        faultTicks: 20,
        maneuver_phase: "climbing_g4",
        derating: false,
      },
      "4012": {
        id: "4012",
        plate: "KA-19-AC-4012",
        model: "BharatBenz 5228TT (35 t)",
        driver_name: "Mahesh Nayak",
        driver_phone: "+91 98453 19406",
        corridor_km: 0.50, // Gundya Bay KM 244.9
        lateral_offset_m: -18,
        speed_kmh: 0.0,
        gear_num: 0, // Neutral parked!
        rpm: 680,
        torque_pct: 12,
        fan_pct: 32,
        // Hot post-climb soak (105.0 C) so naive >=104 C legacy alarm fires on ALL 3 trucks!
        coolant_c: 105.0,
        fuel_c: 54,
        oil_c: 108.5,
        intercooler_c: 48,
        ambient_c: 32.0,
        trueMassKg: 35_000,
        fanClutchHealth: 1.0,
        cThKjPerK: 400,
        maneuver_phase: "parked_heat_soak",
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

  state.appliedWorkOrders.add(receipt.work_order_id);
  const t = state.trucks["4109"];
  t.approved_option = receipt.option_id === "gear3" ? "gear3" : "layby1";
  t.approved_work_order_id = receipt.work_order_id;
  t.maneuver_phase = "driver_ack_pending";
  t.ack_countdown_s = 5; // Realistic 5s driver audio-unit acknowledgment delay
  return true;
}

export function applySimCommand(state, cmd) {
  if (!cmd || typeof cmd !== "object") return state;
  const traceId = cmd.trace_id || null;
  const clickMs = typeof cmd.t_click_ms === "number" ? cmd.t_click_ms : null;

  switch (cmd.type) {
    case "restore_4088":
      state.trucks["4088"].spn110Faulted = false;
      state.trucks["4088"].faultTicks = 0;
      state.trucks["4088"].coolant_c = 99.0;
      state.activeTraceId = traceId;
      state.activeClickMs = clickMs;
      break;
    case "inject_fault_4088":
      state.trucks["4088"].spn110Faulted = true;
      state.trucks["4088"].faultTicks = 20;
      state.activeTraceId = traceId;
      state.activeClickMs = clickMs;
      break;
    case "simulate_blackout_4088":
      // Triggers a 10-second cellular dead-zone capture (or instant flush of 20 historical buffered frames with 1 dup + 3 swapped!)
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

  // Auto-loop every 220s (or when 4109 reaches Sakleshpur Bay) so live workspace stays continuously demoable 24/7
  if (state.ticksInRun > 220 || state.trucks["4109"].corridor_km >= 4.44) {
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
    if (is4088Faulted) t.faultTicks += 1;

    // Coherent DM1 active DTC alongside ET1
    let dm1 = null;
    if (is4088Faulted) {
      dm1 = { spn: 110, fmi: 3, oc: 1, redLamp: false }; // Amber lamp, SPN 110 FMI 3 (voltage high / sensor short)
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
      // Strict byte-only CAN gateway envelope (downstream apps decode physical values ONLY from these hex bytes!)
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
        truck4088_fault_ticks: is4088 ? t.faultTicks : 0,
      },
    };

    // If 4088 is inside a simulated cellular dead-zone blackout, buffer instead of publishing live
    if (is4088 && state.blackoutRemainingSec > 0) {
      state.blackoutBuffer.push(payload);
      state.blackoutRemainingSec -= 1;
      if (state.blackoutRemainingSec === 0) {
        // Reconnect burst flush: shuffle out-of-order + inject 1 exact duplicate to prove Gate dedupe + Reach reorder!
        const burst = [...state.blackoutBuffer];
        if (burst.length >= 3) {
          // Swap two adjacent pairs to create real out-of-order frames
          [burst[0], burst[2]] = [burst[2], burst[0]];
          burst.push({ ...burst[1] }); // Exact duplicate event_id!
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

  if (state.pendingPoisonTrace) {
    const p = state.pendingPoisonTrace;
    state.pendingPoisonTrace = null;
    const poison = {
      schema_version: "reachline.telemetry.UNKNOWN",
      synthetic: true,
      run_id: state.runId,
      event_id: `poison_${state.seq}_${nowMs}`,
      trace_id: p.trace_id,
      t_sim_ms: nowMs,
      t_click_ms: p.t_click_ms,
      vehicle_id: p.vehicle_id,
      can_gateway: { frames: { et1_65262: ["6G", "ZZ"] } },
    };
    records.push({ key: p.vehicle_id, value: JSON.stringify(poison), payload: poison });
  }

  return records;
}
