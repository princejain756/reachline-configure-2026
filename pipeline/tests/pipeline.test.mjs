import test from "node:test";
import assert from "node:assert/strict";

import { createSimState, applySimCommand, applyLedgerReceipt, buildTickRecords, encodeJ1939Gateway } from "../apps/reachline-sim/logic.js";
import { createGateState, decodeJ1939Frames, evaluateRawMessage, commitEventId } from "../apps/reachline-gate/logic.js";
import { createReachStore, evaluateThermalReach } from "../apps/reachline-reach/logic.js";
import { createLedgerStore, hydrateLedgerRecord, updateLatestAdvisory, processDispatchCommand } from "../apps/reachline-ledger/logic.js";

test("Byte-strict J1939 multi-PGN decode rejects malformed hex ('6G'), separates 0xFE vs 0xFF, and cross-checks DM1", () => {
  const frames = encodeJ1939Gateway({
    coolantC: 101, fuelC: 65, oilC: 112.0, intercoolerC: 60, spn110FaultHex: "FE",
    rpm: 1340, torquePct: 78, speedKmh: 19, gearNum: 4, fanPct: 64, ambientC: 30.8,
    dm1: { spn: 110, fmi: 3, oc: 1, redLamp: false },
  });
  assert.deepEqual(frames.et1_65262, ["FE", "69", "20", "30", "FF", "FF", "64", "FF"]);
  const dec = decodeJ1939Frames(frames);
  assert.equal(dec.ok, true);
  assert.equal(dec.spn110Quality, "error_indicator");
  assert.equal(dec.naiveLegacyCoolantC, 214); // Proves legacy decoder panic!
  assert.equal(dec.oilC, 112.0);
  assert.equal(dec.rpm, 1340);
  assert.equal(dec.speedKmh, 19);
  assert.equal(dec.dm1ConfirmsSpn110Fault, true);

  // Reject malformed hex like "6G" (Sol audit regression test!)
  const bad = decodeJ1939Frames({ ...frames, et1_65262: ["6G", "69", "20", "30", "FF", "FF", "64", "FF"] });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "pgn_65262_hex_invalid");

  // 0xFF is not_available, NOT error_indicator
  const sna = decodeJ1939Frames({ ...frames, et1_65262: ["FF", "69", "20", "30", "FF", "FF", "64", "FF"] });
  assert.equal(sna.ok, true);
  assert.equal(sna.spn110Quality, "not_available");
});

test("Fail-closed ledger rejects cold start, parked 4012 hot-soak, stale advisory, and locked 4088; survives pod restart via replay", () => {
  const ledger = createLedgerStore();
  const now = 1795800000000;

  // Cold start: fails CLOSED!
  const cold = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4088", option_id: "layby1", idempotency_key: "k_cold" }, ledger, now);
  assert.equal(cold.status, "rejected_cold_state");

  // Parked 4012 hot-soak (105 C): fails CLOSED!
  updateLatestAdvisory(ledger, { vehicle_id: "4012", status_kind: "bay", advisory_suppressed: true, advisory_locked: false, t_reach_ms: now, event_time_ms: now });
  const parked = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4012", option_id: "layby1", idempotency_key: "k_4012" }, ledger, now + 500);
  assert.equal(parked.status, "rejected_suppressed");

  // Stale 4109 (>12s old): fails CLOSED!
  updateLatestAdvisory(ledger, { vehicle_id: "4109", status_kind: "critical", advisory_suppressed: false, advisory_locked: false, t_reach_ms: now - 15_000, event_time_ms: now - 15_000 });
  const stale = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", idempotency_key: "k_stale" }, ledger, now);
  assert.equal(stale.status, "rejected_stale");

  // Valid fresh 4109 -> dispatched, then simulate K8s pod kill & replay hydration -> zero duplicate WO!
  updateLatestAdvisory(ledger, { vehicle_id: "4109", run_id: "r1", status_kind: "critical", advisory_suppressed: false, advisory_locked: false, t_reach_ms: now, event_time_ms: now });
  const first = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", idempotency_key: "k_live_1" }, ledger, now + 100);
  assert.equal(first.status, "dispatched");
  assert.equal(first.work_order_id, "WO-RL-4109-0001");

  const restartedLedger = createLedgerStore();
  hydrateLedgerRecord(restartedLedger, first);
  updateLatestAdvisory(restartedLedger, { vehicle_id: "4109", run_id: "r1", status_kind: "critical", advisory_suppressed: false, advisory_locked: false, t_reach_ms: now + 200, event_time_ms: now + 200 });
  const dupAfterKill = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", idempotency_key: "k_live_1" }, restartedLedger, now + 300);
  assert.equal(dupAfterKill.status, "deduplicated");
  assert.equal(dupAfterKill.work_order_id, "WO-RL-4109-0001");
});

test("Moving ODE plant + closed-loop Gear 3 cooling + 3-truck thesis + out-of-order frame cannot clear 4088 lock", () => {
  const sim = createSimState("run_test");
  const gate = createGateState();
  const reach = createReachStore();
  const ledger = createLedgerStore();
  let t = 1795800000000;

  const startKm4109 = sim.trucks["4109"].corridor_km;
  const startTemp4109 = sim.trucks["4109"].coolant_c;
  let last4109 = null, last4088 = null, last4012 = null;

  // Run 25 seconds of live uphill climbing
  for (let i = 0; i < 25; i++) {
    t += 1000;
    const recs = buildTickRecords(sim, t);
    for (const r of recs) {
      const g = evaluateRawMessage(r.value, { partition: 0, offset: String(i) }, gate, t + 5);
      if (g.eventIdToCommit) commitEventId(gate, g.eventIdToCommit);
      if (g.norm) {
        const res = evaluateThermalReach(g.norm, { partition: 0, offset: String(i) }, reach, t + 10);
        if (res.advisory) {
          updateLatestAdvisory(ledger, res.advisory);
          if (res.advisory.vehicle_id === "4109") last4109 = res.advisory;
          if (res.advisory.vehicle_id === "4088") last4088 = res.advisory;
          if (res.advisory.vehicle_id === "4012") last4012 = res.advisory;
        }
      }
    }
  }

  // 1. 4109 actually moved uphill & heated up via real ODE!
  assert.ok(last4109.corridor_km > startKm4109 + 0.1, "4109 should advance uphill along NH-75");
  assert.ok(last4109.coolant_c > startTemp4109, "4109 coolant should rise dynamically on +7.8% climb");
  assert.ok(last4109.forecast.options[0].whole_maneuver_peak_c >= last4109.coolant_c);

  // 2. 3-truck thesis proven: ALL 3 trip naive legacy >=104 C alarm, yet produce 3 distinct REACHLINE decisions!
  assert.equal(last4109.legacy_comparison.legacy_alarm_tripped, true);
  assert.equal(last4088.legacy_comparison.legacy_alarm_tripped, true);
  assert.equal(last4012.legacy_comparison.legacy_alarm_tripped, true);
  assert.equal(last4109.status_kind, "critical");
  assert.equal(last4088.advisory_locked, true);
  assert.equal(last4012.advisory_suppressed, true);

  // 3. Out-of-order older valid frame for 4088 MUST NOT clear its live lock (Sol audit regression test!)
  const oldValidNorm = {
    ...last4088,
    run_id: "run_test",
    event_id: "ev_old_valid_4088",
    event_time_ms: t - 10_000, // 10 seconds older!
    gps: { corridor_km: 2.8, chainage_km: 242.6, grade_pct: 6.4, speed_kmh: 19 },
    enrichment: { chainage_label: "KM 242.6", in_bay_geofence: false },
    j1939: { ...last4088.j1939, spn110_masked: false, coolant_c: 100 },
    signal_quality: { spn110: "valid", naive_legacy_coolant_c: 100 },
    scenario_meta: {},
  };
  const oooRes = evaluateThermalReach(oldValidNorm, { partition: 0, offset: "999" }, reach, t + 20);
  assert.equal(oooRes.advisory.advisory_locked, true, "Older out-of-order valid frame must NOT unlock live 4088!");
  assert.equal(oooRes.advisory.observer_state.reordered_frames, 1);

  // 4. Closed-loop demo beat: approve Gear 3 -> ledger writes WO -> Sim consumes WO -> truck shifts G3 & cools!
  const rec = processDispatchCommand(
    { type: "approve_advisory", vehicle_id: "4109", option_id: "gear3", idempotency_key: "cl_1", trace_id: "tr_cl" },
    ledger,
    t + 30
  );
  assert.equal(rec.status, "dispatched");
  assert.equal(applyLedgerReceipt(sim, rec), true);
  const tempBeforeGear3 = sim.trucks["4109"].coolant_c;
  for (let i = 0; i < 40; i++) {
    t += 1000;
    buildTickRecords(sim, t);
  }
  assert.equal(sim.trucks["4109"].gear_num, 2);
  assert.ok(sim.trucks["4109"].coolant_c < tempBeforeGear3, "4109 should actively cool after downshifting to Gear 2!");
});
