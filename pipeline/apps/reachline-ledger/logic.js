// Condense C4 (reachline-ledger): Authoritative fail-closed safety interlock + write-after-ack replay-durable ledger

export const MAX_IDEMPOTENCY_KEYS = 4000;
export const MAX_ADVISORY_AGE_MS = 12_000; // Both event-time and processing-time >12s fail closed!

export function createLedgerStore() {
  return {
    latestAdvisories: new Map(), // vehicle_id -> latest reach advisory
    processedKeys: new Map(),    // idempotency_key -> committed receipt
    keyOrder: [],
    totalDispatched: 0,
    totalDeduplicated: 0,
    totalRejected: 0,
  };
}

// Rehydrates idempotency keys & sequence counter from dispatch_ledger_v1 on K8s pod restart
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
  // Never let an older out-of-order advisory overwrite newer eligibility state
  if (existing && existing.run_id === advisory.run_id && Number(advisory.event_time_ms || 0) < Number(existing.event_time_ms || 0)) {
    return;
  }
  store.latestAdvisories.set(vid, advisory);
}

const CAB_PREVIEWS = {
  layby1: "PULL OFF GHAT TURNOUT (KM 243.4) - FAST IDLE COOL TO <=90 C",
  gear3: "SHIFT GEAR 2 (<=11 KM/H) TO SAKLESHPUR - MONITOR SPN 110",
};

// Pure evaluation that stages a receipt WITHOUT mutating processedKeys until Kafka acknowledges the write!
export function evaluateDispatchCommand(cmd, store, nowMs = Date.now()) {
  if (!cmd || cmd.type !== "approve_advisory") return null;

  const vid = String(cmd.vehicle_id || "");
  const optionId = cmd.option_id === "gear3" ? "gear3" : "layby1";
  const traceId = cmd.trace_id || `cmd_${nowMs}`;
  const idempotencyKey = cmd.idempotency_key || `${vid}:${optionId}:${traceId}`;

  // 1. Strict idempotency check FIRST (survives K8s pod restart via startup per-partition offset replay)
  if (store.processedKeys.has(idempotencyKey)) {
    const prev = store.processedKeys.get(idempotencyKey);
    return {
      commitKind: "deduplicated",
      receipt: {
        ...prev,
        status: "deduplicated",
        t_ledger_ms: nowMs,
        deduplicated_count: store.totalDeduplicated + 1,
        total_deduplicated: store.totalDeduplicated + 1,
        e2e_cmd_ms: cmd.t_click_ms ? Math.max(0, nowMs - Number(cmd.t_click_ms)) : prev.e2e_cmd_ms,
      },
    };
  }

  // 2. FAIL-CLOSED safety & forecast-eligibility checks
  const latest = store.latestAdvisories.get(vid);
  const reject = (status, reason) => ({
    commitKind: "rejected",
    receipt: {
      schema_version: "reachline.ledger.v2",
      synthetic: true,
      simulated: true,
      status,
      reason,
      run_id: latest?.run_id || cmd.run_id || null,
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
      total_rejected: store.totalRejected + 1,
    },
  });

  if (!latest) {
    return reject("rejected_cold_state", `No live advisory in memory for vehicle ${vid} (fail-closed)`);
  }
  if (cmd.run_id && latest.run_id && cmd.run_id !== latest.run_id) {
    return reject("rejected_run_mismatch", `Command run_id ${cmd.run_id} does not match live ${latest.run_id}`);
  }
  // Check BOTH vehicle event-time and processing-time so 90s seek replay cannot authorize fresh dispatch!
  const eventAgeMs = nowMs - Number(latest.event_time_ms || 0);
  const procAgeMs = nowMs - Number(latest.t_reach_ms || latest.event_time_ms || 0);
  if (eventAgeMs > MAX_ADVISORY_AGE_MS || procAgeMs > MAX_ADVISORY_AGE_MS) {
    const worstSec = Math.round(Math.max(eventAgeMs, procAgeMs) / 1000);
    return reject("rejected_stale", `Latest advisory event is ${worstSec}s old (>12s fail-closed limit)`);
  }
  if (latest.advisory_locked || latest.spn110_masked) {
    return reject("rejected_locked", latest.lock_reason || `Vehicle ${vid} coolant SPN 110 masked / advisory locked`);
  }
  if (latest.advisory_suppressed) {
    return reject("rejected_suppressed", `Vehicle ${vid} is stationary in bay (climb advisory suppressed)`);
  }
  if (latest.status_kind !== "critical") {
    return reject("rejected_not_critical", `Vehicle ${vid} status is ${latest.status_kind}; no active thermal dispatch required`);
  }

  // Authoritative option-eligibility check: ledger MUST obey C3's forward ODE feasibility!
  const opt = latest.forecast?.options?.find((o) => o.id === optionId);
  if (!opt || opt.eligible !== true) {
    return reject(
      "rejected_option_ineligible",
      opt?.ineligible_reason || `Option ${optionId} is not forecast-eligible for vehicle ${vid}`
    );
  }

  // 3. Stage simulated dispatch work order (committed ONLY after Kafka acks=-1 succeeds!)
  const nextCount = store.totalDispatched + 1;
  const workOrderId = `WO-RL-${vid}-${String(nextCount).padStart(4, "0")}`;
  return {
    commitKind: "dispatched",
    receipt: {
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
      cab_preview: opt.cab_preview || CAB_PREVIEWS[optionId],
      trace_id: traceId,
      t_click_ms: cmd.t_click_ms || null,
      t_ledger_ms: nowMs,
      e2e_cmd_ms: cmd.t_click_ms ? Math.max(0, nowMs - Number(cmd.t_click_ms)) : 0,
      total_dispatched: nextCount,
      total_deduplicated: store.totalDeduplicated,
      total_rejected: store.totalRejected,
    },
  };
}

// Call ONLY AFTER Kafka producer.send({ topic: TOPIC_LEDGER, acks: -1 }) resolves!
export function commitLedgerEvaluation(store, evaluation) {
  if (!evaluation || !evaluation.receipt) return;
  const { commitKind, receipt } = evaluation;
  if (commitKind === "dispatched") {
    store.totalDispatched = Math.max(store.totalDispatched + 1, Number(receipt.total_dispatched || 0));
    store.processedKeys.set(receipt.idempotency_key, receipt);
    store.keyOrder.push(receipt.idempotency_key);
    if (store.keyOrder.length > MAX_IDEMPOTENCY_KEYS) {
      const oldest = store.keyOrder.shift();
      store.processedKeys.delete(oldest);
    }
  } else if (commitKind === "deduplicated") {
    store.totalDeduplicated += 1;
  } else if (commitKind === "rejected") {
    store.totalRejected += 1;
  }
}

// Convenience helper for deterministic in-memory unit tests
export function processDispatchCommand(cmd, store, nowMs = Date.now()) {
  const ev = evaluateDispatchCommand(cmd, store, nowMs);
  if (!ev) return null;
  commitLedgerEvaluation(store, ev);
  return ev.receipt;
}
