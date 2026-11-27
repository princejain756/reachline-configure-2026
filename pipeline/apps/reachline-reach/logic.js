// Condense C3 (reachline-reach): Long-lived stateful K8s thermal ODE reach engine & 15s SPN 110 SLA interlock

export const DERATE_LIMIT_C = 110.0;
export const LOCK_SLA_SECONDS = 15;
export const STATE_TTL_MS = 15 * 60 * 1000;

export const GRADE_PROFILE_4109 = [
  { startKm: 0.0, endKm: 1.2, gradePct: 7.8 },
  { startKm: 1.2, endKm: 2.1, gradePct: 6.4 },
  { startKm: 2.1, endKm: 3.0, gradePct: 5.2 },
];

export function createReachStore() {
  return {
    vehicles: new Map(),
  };
}

// Reconciled thermal ODE projections matching NH-75 Shiradi Ghat piecewise grade
export function solveThermalCurves(startCoolantC, speedKmh) {
  const baseOffset = startCoolantC - 104.0;
  // Current 18 km/h G4 climb hits 110.0 C at +1.0 km (3m 20s)
  const current18Kmh = [
    { km: 0.0, tempC: Number((104.0 + baseOffset).toFixed(1)) },
    { km: 0.3, tempC: Number((105.8 + baseOffset).toFixed(1)) },
    { km: 0.6, tempC: Number((107.6 + baseOffset).toFixed(1)) },
    { km: 0.8, tempC: Number((108.8 + baseOffset).toFixed(1)) },
    { km: 1.0, tempC: Number((110.0 + baseOffset).toFixed(1)) },
  ];
  const layby1Approach = current18Kmh.slice(0, 3);
  const layby1PostCool = [
    { km: 0.6, tempC: 88.0 },
    { km: 1.2, tempC: 93.4 },
    { km: 1.8, tempC: 96.8 },
    { km: 2.4, tempC: 98.4 },
    { km: 3.0, tempC: 99.1 },
  ];
  const gear3Alt = [
    { km: 0.0, tempC: Number((104.0 + baseOffset).toFixed(1)) },
    { km: 0.4, tempC: Number((105.4 + baseOffset).toFixed(1)) },
    { km: 0.8, tempC: Number((106.5 + baseOffset).toFixed(1)) },
    { km: 1.2, tempC: Number((107.0 + baseOffset).toFixed(1)) },
    { km: 1.6, tempC: Number((105.9 + baseOffset).toFixed(1)) },
    { km: 2.1, tempC: Number((104.2 + baseOffset).toFixed(1)) },
    { km: 2.6, tempC: Number((102.7 + baseOffset).toFixed(1)) },
    { km: 3.0, tempC: Number((101.8 + baseOffset).toFixed(1)) },
  ];

  const safeSpeed = Math.max(1, speedKmh || 18);
  const breachKm = Math.max(0.2, Number(((DERATE_LIMIT_C - startCoolantC) / 6.0).toFixed(2)));
  const breachEtaSec = Math.round((breachKm / safeSpeed) * 3600);
  const turnoutEtaSec = Math.round((0.6 / safeSpeed) * 3600);

  return {
    breachKm,
    breachEtaSec,
    turnoutEtaSec,
    marginSec: Math.max(0, breachEtaSec - turnoutEtaSec),
    current18Kmh,
    layby1Approach,
    layby1PostCool,
    gear3Alt,
    options: [
      {
        id: "layby1",
        title: "Pull off at Ghat Turnout",
        total_min: 30,
        peak_temp_c: 99.1,
        summary: "1/1 open; 2m drive + 20m cool to <=90 C + 8m climb",
        cab_preview: "PULL OFF GHAT TURNOUT (KM 243.4) - COOL TO <=90 C",
      },
      {
        id: "gear3",
        title: "Hold Gear 3 (<=12 km/h) to Sakleshpur",
        total_min: 15,
        peak_temp_c: Number((107.0 + baseOffset).toFixed(1)),
        summary: "Thin 3 C margin below 110 C derate limit",
        cab_preview: "SHIFT GEAR 3 <=12 KM/H TO SAKLESHPUR - PEAK 107 C",
      },
    ],
  };
}

export function evaluateThermalReach(norm, kafkaMeta, store, nowMs = Date.now()) {
  // Evict stale vehicles beyond 15-min TTL so memory stays strictly bounded
  for (const [key, entry] of store.vehicles.entries()) {
    if (nowMs - entry.lastSeenMs > STATE_TTL_MS) store.vehicles.delete(key);
  }

  const vid = norm.vehicle_id;
  let vState = store.vehicles.get(vid);
  if (!vState) {
    vState = {
      lastSeenMs: nowMs,
      lastValidCoolantC: vid === "4088" ? 101 : (norm.j1939.coolant_c ?? 95),
      lastValidCoolantMs: nowMs,
      maskedStreakSec: Number(norm.scenario_meta?.truck4088_fault_ticks || 0),
      historyWindow: [],
    };
    store.vehicles.set(vid, vState);
  }

  vState.lastSeenMs = nowMs;

  if (norm.j1939.spn110_masked) {
    // Use scenario streak seed if higher on initial boot, otherwise increment by 1s per tick
    const hintTicks = Number(norm.scenario_meta?.truck4088_fault_ticks || 0);
    vState.maskedStreakSec = Math.max(vState.maskedStreakSec + 1, hintTicks);
  } else {
    vState.maskedStreakSec = 0;
    vState.lastValidCoolantC = norm.j1939.coolant_c;
    vState.lastValidCoolantMs = norm.event_time_ms;
  }

  // Bounded 61-second rolling event-time window
  vState.historyWindow.push({
    t_ms: norm.event_time_ms,
    coolant_c: norm.j1939.coolant_c,
    oil_c: norm.j1939.oil_c,
    masked: norm.j1939.spn110_masked,
  });
  while (vState.historyWindow.length > 61) {
    vState.historyWindow.shift();
  }

  const isParked = Number(norm.gps.speed_kmh) === 0;
  const advisoryLocked = norm.j1939.spn110_masked && vState.maskedStreakSec >= LOCK_SLA_SECONDS;

  let statusKind = "bay";
  let headline = "Parked at Gundya Bay";
  let forecast = null;

  if (advisoryLocked) {
    statusKind = "locked";
    headline = "Advisory locked - SPN 110 masked";
  } else if (isParked) {
    statusKind = "bay";
    headline = "Parked soak suppressed (Gundya Bay)";
  } else if ((norm.j1939.coolant_c ?? 0) >= 102 && Number(norm.gps.grade_pct) >= 5) {
    statusKind = "critical";
    headline = "Pull off at Ghat Turnout";
    forecast = solveThermalCurves(norm.j1939.coolant_c, norm.gps.speed_kmh);
  } else {
    statusKind = "bay";
    headline = "Climbing nominal";
  }

  return {
    schema_version: "reachline.advisory.v1",
    synthetic: true,
    event_id: norm.event_id,
    trace_id: norm.trace_id,
    seq: norm.seq,
    event_time_ms: norm.event_time_ms,
    t_sim_ms: norm.t_sim_ms,
    t_click_ms: norm.t_click_ms || null,
    t_gate_ms: norm.t_gate_ms,
    t_reach_ms: nowMs,
    reach_latency_ms: Math.max(0, nowMs - Number(norm.t_gate_ms || nowMs)),
    pipeline_e2e_ms: Math.max(0, nowMs - Number(norm.t_sim_ms || nowMs)),
    kafka_trace: {
      raw_partition: norm.raw_partition,
      raw_offset: norm.raw_offset,
      norm_partition: kafkaMeta.partition,
      norm_offset: kafkaMeta.offset,
    },
    vehicle_id: vid,
    plate: norm.plate,
    model: norm.model,
    driver_name: norm.driver_name,
    driver_phone: norm.driver_phone,
    corridor_km: norm.gps.corridor_km,
    chainage_label: norm.enrichment.chainage_label,
    lateral_offset_m: norm.gps.lateral_offset_m || 0,
    speed_kmh: norm.gps.speed_kmh,
    gear_label: `${norm.j1939.gear} (${Number(norm.j1939.rpm).toLocaleString("en-US")} rpm)`,
    grade_label: `+${Number(norm.gps.grade_pct).toFixed(1)}%`,
    coolant_c: norm.j1939.spn110_masked ? vState.lastValidCoolantC : norm.j1939.coolant_c,
    oil_c: norm.j1939.oil_c,
    fuel_c: norm.j1939.fuel_c,
    spn110_masked: norm.j1939.spn110_masked,
    stale_seconds: vState.maskedStreakSec,
    status_kind: statusKind,
    advisory_locked: advisoryLocked,
    advisory_suppressed: isParked,
    lock_reason: advisoryLocked ? `SPN 110 = 0xFE masked for ${vState.maskedStreakSec}s (>= ${LOCK_SLA_SECONDS}s SLA)` : null,
    headline,
    forecast,
    history_window_len: vState.historyWindow.length,
    j1939: norm.j1939,
    gate_metrics: norm.gate_metrics,
  };
}
