// Condense C4 (reachline-ledger): Idempotent simulated dispatch work-order ledger with backend safety interlock

export const MAX_IDEMPOTENCY_KEYS = 2000;

export function createLedgerStore() {
  return {
    latestAdvisories: new Map(), // vehicle_id -> latest reach advisory
    processedKeys: new Map(),    // idempotency_key -> receipt
    keyOrder: [],
    totalDispatched: 0,
    totalDeduplicated: 0,
    totalRejectedLocked: 0,
  };
}

export function updateLatestAdvisory(store, advisory) {
  if (!advisory || !advisory.vehicle_id) return;
  store.latestAdvisories.set(String(advisory.vehicle_id), advisory);
}

const CAB_PREVIEWS = {
  layby1: "PULL OFF GHAT TURNOUT (KM 243.4) - COOL TO <=90 C",
  gear3: "SHIFT GEAR 3 <=12 KM/H TO SAKLESHPUR - PEAK 107 C",
};

export function processDispatchCommand(cmd, store, nowMs = Date.now()) {
  if (!cmd || cmd.type !== "approve_advisory") {
    return null;
  }

  const vid = String(cmd.vehicle_id || "4109");
  const optionId = cmd.option_id === "gear3" ? "gear3" : "layby1";
  const traceId = cmd.trace_id || `cmd_${nowMs}`;
  const idempotencyKey = cmd.idempotency_key || `${vid}:${optionId}:${traceId}`;

  // 1. Strict idempotency check (zero duplicate work orders on retry!)
  if (store.processedKeys.has(idempotencyKey)) {
    store.totalDeduplicated += 1;
    const prev = store.processedKeys.get(idempotencyKey);
    return {
      ...prev,
      status: "deduplicated",
      t_ledger_ms: nowMs,
      deduplicated_count: store.totalDeduplicated,
      e2e_cmd_ms: cmd.t_click_ms ? Math.max(0, nowMs - Number(cmd.t_click_ms)) : prev.e2e_cmd_ms,
    };
  }

  // 2. Backend-enforced safety interlock (never dispatch to a sensor-locked truck!)
  const latest = store.latestAdvisories.get(vid);
  if (latest && latest.advisory_locked) {
    store.totalRejectedLocked += 1;
    return {
      schema_version: "reachline.ledger.v1",
      synthetic: true,
      simulated: true,
      status: "rejected_locked",
      reason: latest.lock_reason || "Vehicle advisory locked due to SPN 110 fault",
      work_order_id: null,
      idempotency_key: idempotencyKey,
      vehicle_id: vid,
      option_id: optionId,
      trace_id: traceId,
      t_click_ms: cmd.t_click_ms || null,
      t_ledger_ms: nowMs,
      e2e_cmd_ms: cmd.t_click_ms ? Math.max(0, nowMs - Number(cmd.t_click_ms)) : 0,
      total_dispatched: store.totalDispatched,
      total_deduplicated: store.totalDeduplicated,
    };
  }

  // 3. Issue exactly one simulated dispatch work order
  store.totalDispatched += 1;
  const workOrderId = `WO-RL-${vid}-${String(store.totalDispatched).padStart(4, "0")}`;
  const receipt = {
    schema_version: "reachline.ledger.v1",
    synthetic: true,
    simulated: true,
    status: "dispatched",
    work_order_id: workOrderId,
    idempotency_key: idempotencyKey,
    vehicle_id: vid,
    plate: latest?.plate || `KA-19-AC-${vid}`,
    option_id: optionId,
    cab_preview: CAB_PREVIEWS[optionId],
    trace_id: traceId,
    t_click_ms: cmd.t_click_ms || null,
    t_ledger_ms: nowMs,
    e2e_cmd_ms: cmd.t_click_ms ? Math.max(0, nowMs - Number(cmd.t_click_ms)) : 0,
    total_dispatched: store.totalDispatched,
    total_deduplicated: store.totalDeduplicated,
  };

  store.processedKeys.set(idempotencyKey, receipt);
  store.keyOrder.push(idempotencyKey);
  if (store.keyOrder.length > MAX_IDEMPOTENCY_KEYS) {
    const oldest = store.keyOrder.shift();
    store.processedKeys.delete(oldest);
  }

  return receipt;
}
