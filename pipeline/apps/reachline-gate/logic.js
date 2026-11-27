// Condense C2 (reachline-gate): Schema/unit validation, bounded dedupe, SAE J1939-71 PGN 65262 SPN-level masking, DLQ routing & NH-75 enrichment

export const EXPECTED_SCHEMA = "reachline.telemetry.v1";
export const MAX_SKEW_MS = 120_000;
export const DEDUPE_LIMIT = 5000;

export const NH75_LANDMARKS = [
  { id: "bay1", name: "Gundya Bay", corridor_km: 0.5, chainage_km: 244.9, elev_m: 542, open_label: "1/2 open" },
  { id: "layby1", name: "Ghat Turnout", corridor_km: 2.05, chainage_km: 243.4, elev_m: 589, open_label: "1/1 open" },
  { id: "bay2", name: "Sakleshpur Bay", corridor_km: 4.45, chainage_km: 241.0, elev_m: 740, open_label: "3/3 open" },
];

export function createGateState() {
  return {
    seenEventIds: new Set(),
    seenOrder: [],
    dlqCountsByVehicle: { "4109": 0, "4088": 20, "4012": 0 },
    duplicatesDropped: 0,
    totalProcessed: 0,
    totalDlq: 20,
  };
}

function rememberEventId(state, eventId) {
  if (state.seenEventIds.has(eventId)) return true;
  state.seenEventIds.add(eventId);
  state.seenOrder.push(eventId);
  if (state.seenOrder.length > DEDUPE_LIMIT) {
    const oldest = state.seenOrder.shift();
    state.seenEventIds.delete(oldest);
  }
  return false;
}

export function decodePgn65262(bytesHex) {
  if (!Array.isArray(bytesHex) || bytesHex.length !== 8) {
    return { validFrame: false, error: "pgn_length_invalid" };
  }
  const nums = bytesHex.map((h) => Number.parseInt(String(h), 16));
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return { validFrame: false, error: "pgn_hex_invalid" };
  }

  const [b1, b2, b3, b4, , , b7] = nums;
  const spn110IsError = b1 === 0xfe;
  const spn110IsSna = b1 === 0xff;
  const spn110Masked = spn110IsError || spn110IsSna;
  const coolantC = spn110Masked ? null : b1 - 40;
  const fuelC = b2 >= 0xfe ? null : b2 - 40;
  const oilRaw = b3 | (b4 << 8);
  const oilC = oilRaw >= 0xfe00 ? null : Number((oilRaw * 0.03125 - 273).toFixed(1));
  const turboC = b7 >= 0xfe ? null : b7 - 40;

  return {
    validFrame: true,
    b1Hex: bytesHex[0].toUpperCase(),
    spn110Masked,
    spn110FaultKind: spn110IsError ? "ERROR_0xFE" : spn110IsSna ? "SNA_0xFF" : null,
    coolantC,
    fuelC,
    oilC,
    turboC,
  };
}

export function processRawMessage(rawString, kafkaMeta, state, nowMs = Date.now()) {
  state.totalProcessed += 1;
  const out = { norm: null, dlq: null, droppedDuplicate: false };

  let record;
  try {
    record = JSON.parse(rawString);
  } catch {
    state.totalDlq += 1;
    out.dlq = {
      schema_version: "reachline.dlq.v1",
      synthetic: true,
      stage: "reachline-gate",
      error_class: "json_parse_error",
      trace_id: `parse_err_${nowMs}`,
      vehicle_id: "unknown",
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
      sanitized_snippet: String(rawString).slice(0, 200),
    };
    return out;
  }

  const vid = String(record?.vehicle_id || "unknown");
  const traceId = record?.trace_id || `trace_${nowMs}`;

  // 1. Schema version check
  if (record?.schema_version !== EXPECTED_SCHEMA || !record?.event_id || !record?.gps || !record?.can) {
    state.totalDlq += 1;
    state.dlqCountsByVehicle[vid] = (state.dlqCountsByVehicle[vid] || 0) + 1;
    out.dlq = {
      schema_version: "reachline.dlq.v1",
      synthetic: true,
      stage: "reachline-gate",
      error_class: "schema_invalid",
      reason: `Unexpected schema_version=${record?.schema_version}`,
      event_id: record?.event_id || null,
      trace_id: traceId,
      vehicle_id: vid,
      t_sim_ms: record?.t_sim_ms || null,
      t_click_ms: record?.t_click_ms || null,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
      dlq_count_vehicle: state.dlqCountsByVehicle[vid],
      sanitized_payload: record,
    };
    return out;
  }

  // 2. Bounded deduplication
  if (rememberEventId(state, record.event_id)) {
    state.duplicatesDropped += 1;
    out.droppedDuplicate = true;
    return out;
  }

  // 3. Kinematic & timestamp skew validation
  const speed = Number(record.gps.speed_kmh);
  const grade = Number(record.gps.grade_pct);
  const skew = Math.abs(nowMs - Number(record.event_time_ms || nowMs));
  if (!Number.isFinite(speed) || speed < 0 || speed > 140 || !Number.isFinite(grade) || Math.abs(grade) > 30) {
    state.totalDlq += 1;
    state.dlqCountsByVehicle[vid] = (state.dlqCountsByVehicle[vid] || 0) + 1;
    out.dlq = {
      schema_version: "reachline.dlq.v1",
      synthetic: true,
      stage: "reachline-gate",
      error_class: "unit_invalid",
      reason: `Out-of-range kinematics speed=${speed} grade=${grade}`,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      t_sim_ms: record.t_sim_ms,
      t_click_ms: record.t_click_ms || null,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
      dlq_count_vehicle: state.dlqCountsByVehicle[vid],
    };
    return out;
  }
  if (skew > MAX_SKEW_MS) {
    state.totalDlq += 1;
    state.dlqCountsByVehicle[vid] = (state.dlqCountsByVehicle[vid] || 0) + 1;
    out.dlq = {
      schema_version: "reachline.dlq.v1",
      synthetic: true,
      stage: "reachline-gate",
      error_class: "timestamp_skew",
      reason: `Event timestamp skew ${skew}ms > ${MAX_SKEW_MS}ms`,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      t_sim_ms: record.t_sim_ms,
      t_click_ms: record.t_click_ms || null,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
      dlq_count_vehicle: state.dlqCountsByVehicle[vid],
    };
    return out;
  }

  // 4. SAE J1939-71 PGN 65262 decode + SPN-level masking
  const decoded = decodePgn65262(record.can.bytes_hex);
  if (!decoded.validFrame) {
    state.totalDlq += 1;
    state.dlqCountsByVehicle[vid] = (state.dlqCountsByVehicle[vid] || 0) + 1;
    out.dlq = {
      schema_version: "reachline.dlq.v1",
      synthetic: true,
      stage: "reachline-gate",
      error_class: decoded.error,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      t_sim_ms: record.t_sim_ms,
      t_click_ms: record.t_click_ms || null,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
      dlq_count_vehicle: state.dlqCountsByVehicle[vid],
    };
    return out;
  }

  // SPN-level masking: route ONLY faulted SPN 110 (0xFE/0xFF) to DLQ while forwarding live SPN 174/175!
  if (decoded.spn110Masked) {
    state.totalDlq += 1;
    state.dlqCountsByVehicle[vid] = (state.dlqCountsByVehicle[vid] || 0) + 1;
    out.dlq = {
      schema_version: "reachline.dlq.v1",
      synthetic: true,
      stage: "reachline-gate",
      error_class: decoded.spn110FaultKind === "ERROR_0xFE" ? "spn_110_error_0xfe" : "spn_110_sna_0xff",
      reason: `PGN 65262 B1=0x${decoded.b1Hex} masked; SPN 174 (${decoded.fuelC} C) & SPN 175 (${decoded.oilC} C) forwarded live`,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      plate: record.plate,
      pgn: 65262,
      bytes_hex: record.can.bytes_hex,
      t_sim_ms: record.t_sim_ms,
      t_click_ms: record.t_click_ms || null,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
      dlq_count_vehicle: state.dlqCountsByVehicle[vid],
    };
  }

  // 5. Enrich with NH-75 Shiradi Ghat landmark distances and emit clean/masked normalized record
  const corridorKm = Number(record.gps.corridor_km);
  const distToTurnoutKm = Number(Math.max(0, 2.05 - corridorKm).toFixed(2));
  const distToSakleshpurKm = Number(Math.max(0, 4.45 - corridorKm).toFixed(2));

  out.norm = {
    schema_version: "reachline.norm.v1",
    synthetic: true,
    event_id: record.event_id,
    trace_id: traceId,
    seq: record.seq,
    event_time_ms: record.event_time_ms,
    t_sim_ms: record.t_sim_ms,
    t_click_ms: record.t_click_ms || null,
    t_gate_ms: nowMs,
    gate_latency_ms: Math.max(0, nowMs - Number(record.t_sim_ms || nowMs)),
    raw_partition: kafkaMeta.partition,
    raw_offset: kafkaMeta.offset,
    vehicle_id: vid,
    plate: record.plate,
    model: record.model,
    driver_name: record.driver_name,
    driver_phone: record.driver_phone,
    gps: record.gps,
    enrichment: {
      corridor: "NH-75 Shiradi Ghat",
      chainage_label: `KM ${Number(record.gps.chainage_km).toFixed(1)}`,
      dist_to_turnout_km: distToTurnoutKm,
      dist_to_sakleshpur_km: distToSakleshpurKm,
      landmarks: NH75_LANDMARKS,
    },
    j1939: {
      pgn: 65262,
      pgn_label: record.can.pgn_label || "PGN 65262 (ET1)",
      bytes_hex: record.can.bytes_hex,
      gear: record.can.gear,
      rpm: record.can.rpm,
      spn110_masked: decoded.spn110Masked,
      spn110_fault_kind: decoded.spn110FaultKind,
      coolant_c: decoded.coolantC,
      fuel_c: decoded.fuelC,
      oil_c: decoded.oilC,
      turbo_c: decoded.turboC,
    },
    gate_metrics: {
      dlq_count_vehicle: state.dlqCountsByVehicle[vid] || 0,
      duplicates_dropped: state.duplicatesDropped,
      total_dlq: state.totalDlq,
    },
    scenario_meta: record.scenario_meta || {},
  };

  return out;
}
