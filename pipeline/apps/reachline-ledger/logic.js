// Condense C4 (reachline-ledger): Fail-closed safety interlock + replay-durable idempotent dispatch ledger!

export const MAX_IDEMPOTENCY_KEYS = 4000;
export const MAX_ADVISORY_AGE_MS = 12_000; // Stale advisory (>12s old) fails closed!

export function createLedgerStore() {
  return {
    latestAdvisories: new Map(), // vehicle_id -> latest reach advisory
    processedKeys: new Map(),    // idempotency_key -> receipt
    keyOrder: [],
    totalDispatched: 0,
    totalDeduplicated: 0,
    totalRejected: 0,
  };
}

// Rehydrates idempotency keys & sequence counter from dispatch_ledger_v1 on K8s pod restart!
export function hydrateLedgerRecord(store, rec) {
  if (!rec || !rec.idempotency_key || rec.status !== "dispatched") return;
  if (!store.processedKeys.has(rec.idempotency_key)) {
    store.processedKeys.set(rec.idempotency_key, rec);
    store.keyOrder.push(rec.idempotency_key);
    store.totalDispatched = Math.max(store.totalDispatched + 1, Number(rec.total_dispatched || 0));
  }
}

export function updateLatestAdvisory(store, advisory) {
  if (!advisory || !advisory.vehicle_id) return;
  const vid = String(advisory.vehicle_id);
  const existing = store.latestAdvisories.get(vid);
  // Never let an older out-of-order advisory overwrite newer eligibility state!
  if (existing && existing.run_id === advisory.run_id && Number(advisory.event_time_ms || 0) < Number(existing.event_time_ms || 0)) {
    return;
  }
  store.latestAdvisories.set(vid, advisory);
}

const CAB_PREVIEWS = {
  layby1: "PULL OFF GHAT TURNOUT (KM 243.4) - FAST IDLE COOL TO <=90 C",
  gear3: "SHIFT GEAR 2 (1780 RPM, <=12 KM/H) TO SAKLESHPUR - MONITOR SPN 110",
};

export function processDispatchCommand(cmd, store, nowMs = Date.now()) {
  if (!cmd || cmd.type !== "approve_advisory") return null;

  const vid = String(cmd.vehicle_id || "");
  const optionId = cmd.option_id === "gear3" ? "gear3" : "layby1";
  const traceId = cmd.trace_id || `cmd_${nowMs}`;
  const idempotencyKey = cmd.idempotency_key || `${vid}:${optionId}:${traceId}`;

  // 1. Strict idempotency check FIRST (survives K8s pod restart via startup ledger replay!)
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

  // 2. FAIL-CLOSED safety eligibility checks (fixes cold-start, parked 4012, stale, and locked 4088 bugs!)
  const latest = store.latestAdvisories.get(vid);
  const reject = (status, reason) => {
    store.totalRejected += 1;
    return {
      schema_version: "reachline.ledger.v2",
      synthetic: true,
      simulated: true,
      status,
      reason,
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
      total_rejected: store.totalRejected,
    };
  };

  if (!latest) {
    return reject("rejected_cold_state", `No live advisory in memory for vehicle ${vid} (fail-closed)`);
  }
  const ageMs = nowMs - Number(latest.t_reach_ms || latest.event_time_ms || 0);
  if (ageMs > MAX_ADVISORY_AGE_MS) {
    return reject("rejected_stale", `Latest advisory for ${vid} is ${Math.round(ageMs / 1000)}s old (>12s fail-closed limit)`);
  }
  if (latest.advisory_locked || latest.spn110_masked) {
    return reject("rejected_locked", latest.lock_reason || `Vehicle ${vid} coolant SPN 110 masked / advisory locked`);
  }
  if (latest.advisory_suppressed) {
    return reject("rejected_suppressed", `Vehicle ${vid} is parked in bay (climb advisory suppressed)`);
  }
  if (latest.status_kind !== "critical") {
    return reject("rejected_not_critical", `Vehicle ${vid} status is ${latest.status_kind}; no active thermal dispatch required`);
  }

  // 3. Issue exactly one simulated dispatch work order scoped by run_id
  store.totalDispatched += 1;
  const workOrderId = `WO-RL-${vid}-${String(store.totalDispatched).padStart(4, "0")}`;
  const receipt = {
    schema_version: "reachline.ledger.v2",
    synthetic: true,
    simulated: true,
    status: "dispatched",
    run_id: latest.run_id || "run_default",
    work_order_id: workOrderId,
    idempotency_key: idempotencyKey,
    vehicle_id: vid,
    plate: latest.plate || `KA-19-AC-${vid}`,
    option_id: optionId,
    cab_preview: CAB_PREVIEWS[optionId],
    trace_id: traceId,
    t_click_ms: cmd.t_click_ms || null,
    t_ledger_ms: nowMs,
    e2e_cmd_ms: cmd.t_click_ms ? Math.max(0, nowMs - Number(cmd.t_click_ms)) : 0,
    total_dispatched: store.totalDispatched,
    total_deduplicated: store.totalDeduplicated,
    total_rejected: store.totalRejected,
  };

  store.processedKeys.set(idempotencyKey, receipt);
  store.keyOrder.push(idempotencyKey);
  if (store.keyOrder.length > MAX_IDEMPOTENCY_KEYS) {
    const oldest = store.keyOrder.shift();
    store.processedKeys.delete(oldest);
  }

  return receipt;
}
