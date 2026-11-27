// Deterministic NH-75 Shiradi Ghat J1939 + GPS telemetry generator for Condense C1 (reachline-sim)

export const SCHEMA_VERSION = "reachline.telemetry.v1";

export const BASE_VEHICLES = {
  "4109": {
    vehicle_id: "4109",
    plate: "KA-19-AC-4109",
    model: "Tata Prima 5530.S (38 t)",
    driver_name: "Ramesh Gowda",
    driver_phone: "+91 98452 61904",
    corridor_km: 1.45,
    chainage_km: 244.0,
    lat: 12.8382,
    lon: 75.6624,
    elev_m: 569,
    grade_pct: 7.8,
    speed_kmh: 18,
    gear: "G4",
    rpm: 1280,
    coolant_c: 104,
    fuel_c: 68,
    oil_c: 115.0,
    turbo_c: 63,
    lateral_offset_m: 0,
  },
  "4088": {
    vehicle_id: "4088",
    plate: "KA-19-AC-4088",
    model: "Ashok Leyland AVTR 4825 (41 t)",
    driver_name: "Suresh Shetty",
    driver_phone: "+91 98451 73218",
    corridor_km: 2.95,
    chainage_km: 242.5,
    lat: 12.8456,
    lon: 75.6731,
    elev_m: 641,
    grade_pct: 6.4,
    speed_kmh: 19,
    gear: "G4",
    rpm: 1340,
    coolant_c: 101,
    fuel_c: 65,
    oil_c: 112.0,
    turbo_c: 60,
    lateral_offset_m: 0,
  },
  "4012": {
    vehicle_id: "4012",
    plate: "KA-19-AC-4012",
    model: "BharatBenz 5228TT (35 t)",
    driver_name: "Mahesh Nayak",
    driver_phone: "+91 98453 19406",
    corridor_km: 0.5,
    chainage_km: 244.9,
    lat: 12.8331,
    lon: 75.6542,
    elev_m: 542,
    grade_pct: 0.0,
    speed_kmh: 0,
    gear: "N",
    rpm: 680,
    coolant_c: 89,
    fuel_c: 52,
    oil_c: 94.0,
    turbo_c: 45,
    lateral_offset_m: -18,
  },
};

function toHexByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .toUpperCase()
    .padStart(2, "0");
}

// Authentic SAE J1939-71 PGN 65262 (Engine Temperature 1) encoder:
// B1 = SPN 110 Coolant (1 C/bit, -40 offset; 0xFE = Parameter Error Indicator)
// B2 = SPN 174 Fuel Temp (1 C/bit, -40 offset)
// B3-B4 = SPN 175 Engine Oil Temp (0.03125 C/bit LE, -273 offset)
// B5-B6 = 0xFF 0xFF (unused)
// B7 = SPN 52 Intercooler/Turbo Temp (1 C/bit, -40 offset)
// B8 = 0xFF (unused)
export function encodePgn65262({ coolantC, fuelC, oilC, turboC, spn110FaultHex = null }) {
  const b1 = spn110FaultHex ? spn110FaultHex.toUpperCase() : toHexByte(coolantC + 40);
  const b2 = toHexByte(fuelC + 40);
  const oilRaw = Math.max(0, Math.min(65535, Math.round((oilC + 273) / 0.03125)));
  const b3 = toHexByte(oilRaw & 0xff);
  const b4 = toHexByte((oilRaw >> 8) & 0xff);
  const b7 = toHexByte((turboC ?? 60) + 40);
  return [b1, b2, b3, b4, "FF", "FF", b7, "FF"];
}

export function createSimState() {
  return {
    seq: 0,
    truck4088Faulted: true, // Starts in active SPN 110 = 0xFE fault scenario
    truck4088FaultTicks: 20, // Starts at 20s faulted (>15s SLA) so live console shows immediate interlock
    pendingPoisonTrace: null,
    activeTraceId: null,
    activeClickMs: null,
  };
}

export function applySimCommand(state, cmd) {
  if (!cmd || typeof cmd !== "object") return state;
  const traceId = cmd.trace_id || null;
  const clickMs = typeof cmd.t_click_ms === "number" ? cmd.t_click_ms : null;

  switch (cmd.type) {
    case "restore_4088":
      state.truck4088Faulted = false;
      state.truck4088FaultTicks = 0;
      state.activeTraceId = traceId;
      state.activeClickMs = clickMs;
      break;
    case "inject_fault_4088":
      state.truck4088Faulted = true;
      state.truck4088FaultTicks = 20;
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
      state.truck4088Faulted = true;
      state.truck4088FaultTicks = 20;
      state.pendingPoisonTrace = null;
      state.activeTraceId = traceId;
      state.activeClickMs = clickMs;
      break;
    default:
      break;
  }
  return state;
}

export function buildTickRecords(state, nowMs = Date.now()) {
  state.seq += 1;
  const records = [];
  const traceForTick = state.activeTraceId || `sim_${state.seq}`;
  const clickMsForTick = state.activeClickMs;
  state.activeTraceId = null;
  state.activeClickMs = null;

  for (const id of ["4109", "4088", "4012"]) {
    const base = BASE_VEHICLES[id];
    const is4088 = id === "4088";
    const is4088Faulted = is4088 && state.truck4088Faulted;
    if (is4088Faulted) state.truck4088FaultTicks += 1;

    // Gentle deterministic oscillation on healthy signals (realistic J1939 1 Hz sensor cadence)
    const wave = state.seq % 6 < 3 ? 0 : 0.0;
    const coolantC = is4088 ? (is4088Faulted ? 101 : 99) : base.coolant_c + wave;
    const pgnBytes = encodePgn65262({
      coolantC,
      fuelC: base.fuel_c,
      oilC: base.oil_c,
      turboC: base.turbo_c,
      spn110FaultHex: is4088Faulted ? "FE" : null,
    });

    const payload = {
      schema_version: SCHEMA_VERSION,
      synthetic: true,
      event_id: `ev_${id}_${state.seq}_${nowMs}`,
      trace_id: traceForTick,
      seq: state.seq,
      event_time_ms: nowMs,
      t_sim_ms: nowMs,
      t_click_ms: clickMsForTick || null,
      vehicle_id: id,
      plate: base.plate,
      model: base.model,
      driver_name: base.driver_name,
      driver_phone: base.driver_phone,
      gps: {
        corridor_km: base.corridor_km,
        chainage_km: base.chainage_km,
        lat: base.lat,
        lon: base.lon,
        elev_m: base.elev_m,
        grade_pct: base.grade_pct,
        speed_kmh: base.speed_kmh,
        lateral_offset_m: base.lateral_offset_m,
      },
      can: {
        pgn: 65262,
        pgn_label: "PGN 65262 (ET1)",
        bytes_hex: pgnBytes,
        gear: base.gear,
        rpm: base.rpm,
      },
      scenario_meta: {
        corridor: "NH-75 Shiradi Ghat",
        truck4088_fault_ticks: is4088 ? state.truck4088FaultTicks : 0,
      },
    };
    records.push({ key: id, value: JSON.stringify(payload), payload });
  }

  // Optional explicitly injected poison record to prove DLQ resilience live
  if (state.pendingPoisonTrace) {
    const p = state.pendingPoisonTrace;
    state.pendingPoisonTrace = null;
    const poison = {
      schema_version: "reachline.telemetry.UNKNOWN",
      synthetic: true,
      event_id: `poison_${state.seq}_${nowMs}`,
      trace_id: p.trace_id,
      t_sim_ms: nowMs,
      t_click_ms: p.t_click_ms,
      vehicle_id: p.vehicle_id,
      gps: { speed_kmh: -999, grade_pct: 99 },
      can: { pgn: 65262, bytes_hex: ["BAD"] },
    };
    records.push({ key: p.vehicle_id, value: JSON.stringify(poison), payload: poison });
  }

  return records;
}
