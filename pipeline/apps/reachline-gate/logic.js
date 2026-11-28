// Condense C2 (reachline-gate): Byte-strict multi-PGN SAE J1939-71/73 decoder,
// full 1-byte indicator classification (0x00..0xFA valid, 0xFB..0xFD reserved, 0xFE error, 0xFF N/A),
// 2-bit DM1 lamp & DTC corroboration, split future/past skew check, retry-safe dedupe, and corridor enrichment.

export const EXPECTED_SCHEMA = "reachline.telemetry.v2";
export const MAX_FUTURE_SKEW_MS = 5_000;     // Reject clock-future frames (>5s ahead)
export const MAX_PAST_LATENESS_MS = 600_000; // Allow store-and-forward bursts up to 10 min old
export const DEDUPE_LIMIT = 5000;

const HEX_BYTE_RE = /^[0-9A-Fa-f]{2}$/;

// Scenario corridor bay metadata (bay availability is a configured scenario assumption)
export const NH75_LANDMARKS = [
  { id: "bay1", name: "Gundya Bay", corridor_km: 0.5, chainage_km: 244.9, elev_m: 513, open_label: "1/2 open (sim)" },
  { id: "layby1", name: "Ghat Turnout", corridor_km: 2.05, chainage_km: 243.4, elev_m: 612, open_label: "1/1 open (sim)" },
  { id: "bay2", name: "Sakleshpur Bay", corridor_km: 4.45, chainage_km: 241.0, elev_m: 744, open_label: "3/3 open (sim)" },
];

export function createGateState() {
  return {
    seenEventIds: new Set(),
    seenOrder: [],
    spnFaultCountsByVehicle: { "4109": 0, "4088": 0, "4012": 0 },
    duplicatesDropped: 0,
    totalProcessed: 0,
    totalRejectedDlq: 0,
    totalSpnQuarantine: 0,
  };
}

export function isDuplicateEventId(state, eventId) {
  return state.seenEventIds.has(eventId);
}

// Commit to dedupe set ONLY AFTER Kafka outputs succeed (prevents losing a branch on transient retry)
export function commitEventId(state, eventId) {
  if (state.seenEventIds.has(eventId)) return;
  state.seenEventIds.add(eventId);
  state.seenOrder.push(eventId);
  if (state.seenOrder.length > DEDUPE_LIMIT) {
    const oldest = state.seenOrder.shift();
    state.seenEventIds.delete(oldest);
  }
}

function parseStrict8Bytes(bytesHex) {
  if (!Array.isArray(bytesHex) || bytesHex.length !== 8) return null;
  const nums = [];
  for (const h of bytesHex) {
    if (typeof h !== "string" || !HEX_BYTE_RE.test(h)) return null;
    nums.push(Number.parseInt(h, 16));
  }
  return nums;
}

function classifyByteSignal(b) {
  if (b === 0xfe) return "error_indicator";
  if (b === 0xff) return "not_available";
  if (b >= 0xfb && b <= 0xfd) return "reserved_indicator";
  return "valid";
}

function isUint16Valid(raw) {
  return raw <= 0xfaff; // 0xFB00..0xFDFF reserved/PSI, 0xFE00..0xFEFF error, 0xFF00..0xFFFF N/A
}

// Byte-strict SAE J1939-71/73 decoder (single-frame PGNs; separates 0xFB-0xFD, 0xFE, and 0xFF)
export function decodeJ1939Frames(frames) {
  if (!frames || typeof frames !== "object") {
    return { ok: false, error: "missing_can_frames" };
  }
  const et1 = parseStrict8Bytes(frames.et1_65262);
  if (!et1) return { ok: false, error: "pgn_65262_hex_invalid" };

  const eec1 = parseStrict8Bytes(frames.eec1_61444);
  const ccvs1 = parseStrict8Bytes(frames.ccvs1_65265);
  const etc2 = parseStrict8Bytes(frames.etc2_61445);
  const fd1 = parseStrict8Bytes(frames.fd1_65213);
  const amb = parseStrict8Bytes(frames.amb_65269);
  const dm1 = parseStrict8Bytes(frames.dm1_65226);

  if (!eec1 || !ccvs1 || !etc2 || !fd1 || !amb || !dm1) {
    return { ok: false, error: "pgn_envelope_hex_invalid" };
  }

  // ET1 (PGN 65262): B1=SPN 110 Coolant, B2=SPN 174 Fuel, B3-B4=SPN 175 Oil (0.03125 C/bit, -273), B7=SPN 52 Intercooler
  const [b1, b2, b3, b4, , , b7] = et1;
  const spn110Quality = classifyByteSignal(b1);
  const spn110Masked = spn110Quality !== "valid";
  const coolantC = spn110Masked ? null : b1 - 40;
  const naiveLegacyCoolantC = b1 - 40; // Shows naive raw-40 decode (0xFE -> 214 C)
  const fuelC = classifyByteSignal(b2) === "valid" ? b2 - 40 : null;
  const oilRaw = b3 | (b4 << 8);
  const oilC = isUint16Valid(oilRaw) ? Number((oilRaw * 0.03125 - 273).toFixed(1)) : null;
  const intercoolerC = classifyByteSignal(b7) === "valid" ? b7 - 40 : null;

  // EEC1 (PGN 61444): B3=SPN 513 Actual Engine % Torque (+125), B4-B5=SPN 190 Engine Speed (0.125 rpm/bit LE)
  const torquePct = classifyByteSignal(eec1[2]) === "valid" ? eec1[2] - 125 : null;
  const rpmRaw = eec1[3] | (eec1[4] << 8);
  const rpm = isUint16Valid(rpmRaw) ? Math.round(rpmRaw * 0.125) : null;

  // CCVS1 (PGN 65265): B2-B3=SPN 84 Wheel-Based Vehicle Speed (1/256 km/h/bit LE)
  const spdRaw = ccvs1[1] | (ccvs1[2] << 8);
  const speedKmh = isUint16Valid(spdRaw) ? Number((spdRaw / 256).toFixed(1)) : null;

  // ETC2 (PGN 61445): B4=SPN 523 Current Gear (+125, 0=Neutral -> 0x7D)
  const gearNum = classifyByteSignal(etc2[3]) === "valid" ? etc2[3] - 125 : null;
  const gearLabel = gearNum === null ? "N/A" : gearNum === 0 ? "N" : `G${gearNum}`;

  // FD1 (PGN 65213): B1=SPN 975 Estimated Percent Fan Speed (0.4 %/bit)
  const fanPct = classifyByteSignal(fd1[0]) === "valid" ? Number((fd1[0] * 0.4).toFixed(1)) : null;

  // AMB (PGN 65269): B4-B5=SPN 171 Ambient Air Temperature (0.03125 C/bit, -273 LE)
  const ambRaw = amb[3] | (amb[4] << 8);
  const ambientC = isUint16Valid(ambRaw) ? Number((ambRaw * 0.03125 - 273).toFixed(1)) : null;

  // DM1 (PGN 65226, single-frame active DTC, version 4 / CM=0): 2-bit lamp fields per J1939-73
  const dm1LampByte = dm1[0];
  const amberLampState = (dm1LampByte >> 2) & 0x03; // 01b = Lamp ON
  const redLampState = (dm1LampByte >> 4) & 0x03;   // 01b = Lamp ON
  const dm1Spn = dm1[2] | (dm1[3] << 8) | (((dm1[4] >> 5) & 0x07) << 16);
  const dm1Fmi = dm1[4] & 0x1f;
  const dm1Oc = dm1[5] & 0x7f;
  const dm1Active = dm1Spn > 0 && dm1Oc > 0;

  return {
    ok: true,
    b1Hex: frames.et1_65262[0].toUpperCase(),
    spn110Quality,
    spn110Masked,
    coolantC,
    naiveLegacyCoolantC,
    fuelC,
    oilC,
    intercoolerC,
    rpm,
    torquePct,
    speedKmh,
    gearNum,
    gearLabel,
    fanPct,
    ambientC,
    dm1: dm1Active
      ? {
          active: true,
          spn: dm1Spn,
          fmi: dm1Fmi,
          oc: dm1Oc,
          amberLamp: amberLampState === 0x01,
          redLamp: redLampState === 0x01,
        }
      : { active: false, spn: 0, fmi: 0, oc: 0, amberLamp: false, redLamp: false },
    dm1ConfirmsSpn110Fault: dm1Active && dm1Spn === 110 && (dm1Fmi === 3 || dm1Fmi === 4),
  };
}

export function evaluateRawMessage(rawString, kafkaMeta, state, nowMs = Date.now()) {
  state.totalProcessed += 1;
  const out = { norm: null, dlq: null, droppedDuplicate: false, eventIdToCommit: null };

  let record;
  try {
    record = JSON.parse(rawString);
  } catch {
    state.totalRejectedDlq += 1;
    out.dlq = {
      schema_version: "reachline.dlq.v2",
      kind: "rejected_frame",
      synthetic: true,
      stage: "reachline-gate",
      error_class: "json_parse_error",
      trace_id: `parse_err_${nowMs}`,
      vehicle_id: "unknown",
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
      sanitized_snippet: String(rawString).slice(0, 160),
    };
    return out;
  }

  const vid = String(record?.vehicle_id || "unknown");
  const traceId = record?.trace_id || `trace_${nowMs}`;

  if (record?.schema_version !== EXPECTED_SCHEMA || !record?.event_id || !record?.gps || !record?.can_gateway?.frames) {
    state.totalRejectedDlq += 1;
    out.dlq = {
      schema_version: "reachline.dlq.v2",
      kind: "rejected_frame",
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
    };
    return out;
  }

  // Dedupe check (committed ONLY after producer ack)
  if (isDuplicateEventId(state, record.event_id)) {
    state.duplicatesDropped += 1;
    out.droppedDuplicate = true;
    return out;
  }

  // Split skew check: reject >5s future, accept <=10min past store-and-forward replays
  const evTime = Number(record.event_time_ms);
  if (!Number.isFinite(evTime) || evTime - nowMs > MAX_FUTURE_SKEW_MS) {
    state.totalRejectedDlq += 1;
    out.dlq = {
      schema_version: "reachline.dlq.v2",
      kind: "rejected_frame",
      synthetic: true,
      stage: "reachline-gate",
      error_class: "future_skew",
      reason: `event_time_ms is ${Math.round(evTime - nowMs)}ms in future (> ${MAX_FUTURE_SKEW_MS}ms)`,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      t_sim_ms: record.t_sim_ms,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
    };
    return out;
  }
  const latenessMs = Math.max(0, nowMs - evTime);
  if (latenessMs > MAX_PAST_LATENESS_MS) {
    state.totalRejectedDlq += 1;
    out.dlq = {
      schema_version: "reachline.dlq.v2",
      kind: "rejected_frame",
      synthetic: true,
      stage: "reachline-gate",
      error_class: "expired_past_skew",
      reason: `Frame too old (${Math.round(latenessMs / 1000)}s > 600s)`,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      t_sim_ms: record.t_sim_ms,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
    };
    return out;
  }

  // Strict multi-PGN J1939 decode (every physical telemetry signal comes strictly from these bytes)
  const dec = decodeJ1939Frames(record.can_gateway.frames);
  if (!dec.ok) {
    state.totalRejectedDlq += 1;
    out.dlq = {
      schema_version: "reachline.dlq.v2",
      kind: "rejected_frame",
      synthetic: true,
      stage: "reachline-gate",
      error_class: dec.error,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      t_sim_ms: record.t_sim_ms,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
    };
    return out;
  }

  const grade = Number(record.gps.grade_pct);
  if (!Number.isFinite(grade) || Math.abs(grade) > 30 || dec.speedKmh === null || dec.speedKmh < 0 || dec.speedKmh > 140) {
    state.totalRejectedDlq += 1;
    out.dlq = {
      schema_version: "reachline.dlq.v2",
      kind: "rejected_frame",
      synthetic: true,
      stage: "reachline-gate",
      error_class: "unit_invalid",
      reason: `Out-of-range speed=${dec.speedKmh} grade=${grade}`,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      t_sim_ms: record.t_sim_ms,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
    };
    return out;
  }

  // Inline SPN-level quality masking (distinguishes 0xFE error indicator, 0xFB-0xFD reserved, and 0xFF unavailable)
  if (dec.spn110Quality === "error_indicator" || dec.spn110Quality === "reserved_indicator") {
    state.totalSpnQuarantine += 1;
    state.spnFaultCountsByVehicle[vid] = (state.spnFaultCountsByVehicle[vid] || 0) + 1;
    const dm1Text = dec.dm1ConfirmsSpn110Fault
      ? `DM1 SPN 110 FMI ${dec.dm1.fmi} corroborated`
      : "DM1 corroboration absent";
    out.dlq = {
      schema_version: "reachline.dlq.v2",
      kind: "spn_quarantine",
      synthetic: true,
      stage: "reachline-gate",
      error_class: dec.spn110Quality === "error_indicator" ? "spn_110_error_0xfe" : "spn_110_reserved_indicator",
      reason: `ET1 B1=0x${dec.b1Hex} (naive ${dec.naiveLegacyCoolantC} C) masked; ${dm1Text}; SPN 174/175 live`,
      dm1_confirmed: dec.dm1ConfirmsSpn110Fault,
      event_id: record.event_id,
      trace_id: traceId,
      vehicle_id: vid,
      plate: record.plate,
      pgn: 65262,
      bytes_hex: record.can_gateway.frames.et1_65262,
      t_sim_ms: record.t_sim_ms,
      t_click_ms: record.t_click_ms || null,
      t_gate_ms: nowMs,
      raw_partition: kafkaMeta.partition,
      raw_offset: kafkaMeta.offset,
      spn_quarantine_count_vehicle: state.spnFaultCountsByVehicle[vid],
    };
  }

  const corridorKm = Number(record.gps.corridor_km);
  out.eventIdToCommit = record.event_id;
  out.norm = {
    schema_version: "reachline.norm.v2",
    synthetic: true,
    run_id: record.run_id || "run_default",
    event_id: record.event_id,
    trace_id: traceId,
    seq: record.seq,
    replayed: Boolean(record.store_and_forward || latenessMs > 2500),
    event_time_ms: evTime,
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
    gps: {
      ...record.gps,
      speed_kmh: dec.speedKmh, // Strictly decoded from CCVS1 SPN 84
    },
    enrichment: {
      corridor: "NH-75 Shiradi Ghat",
      chainage_label: `KM ${Number(record.gps.chainage_km).toFixed(1)}`,
      in_bay_geofence: corridorKm <= 0.65 || (Math.abs(corridorKm - 2.05) <= 0.08 && dec.speedKmh === 0),
      dist_to_turnout_km: Number(Math.max(0, 2.05 - corridorKm).toFixed(2)),
      dist_to_sakleshpur_km: Number(Math.max(0, 4.45 - corridorKm).toFixed(2)),
      landmarks: NH75_LANDMARKS,
    },
    signal_quality: {
      spn110: dec.spn110Quality,
      naive_legacy_coolant_c: dec.naiveLegacyCoolantC,
      dm1_confirmed: dec.dm1ConfirmsSpn110Fault,
    },
    j1939: {
      pgn: 65262,
      pgn_label: "PGN 65262 (ET1)",
      bytes_hex: record.can_gateway.frames.et1_65262,
      ref_torque_nm: record.can_gateway.ref_torque_nm || 1100,
      gear_num: dec.gearNum,
      gear: dec.gearLabel,
      rpm: dec.rpm,
      torque_pct: dec.torquePct,
      fan_pct: dec.fanPct,
      ambient_c: dec.ambientC,
      spn110_masked: dec.spn110Masked,
      spn110_quality: dec.spn110Quality,
      coolant_c: dec.coolantC,
      fuel_c: dec.fuelC,
      oil_c: dec.oilC,
      intercooler_c: dec.intercoolerC,
      dm1: dec.dm1,
      all_frames: record.can_gateway.frames,
    },
    gate_metrics: {
      dlq_count_vehicle: state.spnFaultCountsByVehicle[vid] || 0,
      duplicates_dropped: state.duplicatesDropped,
      total_rejected_dlq: state.totalRejectedDlq,
      total_spn_quarantine: state.totalSpnQuarantine,
    },
    scenario_meta: record.scenario_meta || {},
  };

  return out;
}
