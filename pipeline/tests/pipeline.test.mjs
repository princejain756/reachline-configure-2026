import test from "node:test";
import assert from "node:assert/strict";

import { createSimState, applySimCommand, buildTickRecords, encodePgn65262 } from "../apps/reachline-sim/logic.js";
import { createGateState, decodePgn65262, processRawMessage } from "../apps/reachline-gate/logic.js";
import { createReachStore, evaluateThermalReach } from "../apps/reachline-reach/logic.js";
import { createLedgerStore, updateLatestAdvisory, processDispatchCommand } from "../apps/reachline-ledger/logic.js";

test("J1939 PGN 65262 round-trip and SPN 110 0xFE masking preserves live oil/fuel", () => {
  const bytes4109 = encodePgn65262({ coolantC: 104, fuelC: 68, oilC: 115.0, turboC: 63 });
  assert.deepEqual(bytes4109, ["90", "6C", "80", "30", "FF", "FF", "67", "FF"]);
  const dec4109 = decodePgn65262(bytes4109);
  assert.equal(dec4109.spn110Masked, false);
  assert.equal(dec4109.coolantC, 104);
  assert.equal(dec4109.fuelC, 68);
  assert.equal(dec4109.oilC, 115.0);

  const bytes4088 = encodePgn65262({ coolantC: 101, fuelC: 65, oilC: 112.0, turboC: 60, spn110FaultHex: "FE" });
  assert.deepEqual(bytes4088, ["FE", "69", "20", "30", "FF", "FF", "64", "FF"]);
  const dec4088 = decodePgn65262(bytes4088);
  assert.equal(dec4088.spn110Masked, true);
  assert.equal(dec4088.spn110FaultKind, "ERROR_0xFE");
  assert.equal(dec4088.coolantC, null);
  assert.equal(dec4088.oilC, 112.0);
  assert.equal(dec4088.fuelC, 65);
});

test("End-to-end 4-stage pipeline handles 4109 advisory, 4088 SPN masking + SLA lock, dedupe, poison DLQ, and idempotent ledger", () => {
  const sim = createSimState();
  const gate = createGateState();
  const reach = createReachStore();
  const ledger = createLedgerStore();
  const now = 1795800000000;

  // Inject poison record alongside normal 3-truck tick
  applySimCommand(sim, { type: "inject_poison_frame", trace_id: "tr_poison_1", t_click_ms: now - 5 });
  const records = buildTickRecords(sim, now);
  assert.equal(records.length, 4);

  const advisories = {};
  const dlqEvents = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const g = processRawMessage(r.value, { partition: 0, offset: String(100 + i) }, gate, now + 4);
    if (g.dlq) dlqEvents.push(g.dlq);
    if (g.norm) {
      const adv = evaluateThermalReach(g.norm, { partition: 0, offset: String(200 + i) }, reach, now + 9);
      advisories[adv.vehicle_id] = adv;
      updateLatestAdvisory(ledger, adv);
    }
  }

  // 4109 critical with 2 reconciled options (30m turnout vs 15m Gear 3)
  assert.equal(advisories["4109"].status_kind, "critical");
  assert.equal(advisories["4109"].advisory_locked, false);
  assert.equal(advisories["4109"].forecast.breachKm, 1.0);
  assert.equal(advisories["4109"].forecast.breachEtaSec, 200);
  assert.equal(advisories["4109"].forecast.options[0].total_min, 30);
  assert.equal(advisories["4109"].forecast.options[1].total_min, 15);

  // 4088 masked SPN 110 -> DLQ emitted + live oil preserved + locked (>=15s SLA)
  assert.equal(advisories["4088"].status_kind, "locked");
  assert.equal(advisories["4088"].advisory_locked, true);
  assert.equal(advisories["4088"].oil_c, 112.0);
  assert.equal(dlqEvents.some((d) => d.error_class === "spn_110_error_0xfe"), true);
  assert.equal(dlqEvents.some((d) => d.error_class === "schema_invalid"), true);

  // 4012 parked soak suppressed
  assert.equal(advisories["4012"].advisory_suppressed, true);

  // Dedupe: replay exact 4109 frame -> dropped
  const dup = processRawMessage(records[0].value, { partition: 0, offset: "199" }, gate, now + 10);
  assert.equal(dup.droppedDuplicate, true);
  assert.equal(gate.duplicatesDropped, 1);

  // Ledger interlock: refuses 4088 while locked
  const rejected = processDispatchCommand(
    { type: "approve_advisory", vehicle_id: "4088", option_id: "layby1", idempotency_key: "k4088_1", trace_id: "t1" },
    ledger,
    now + 15
  );
  assert.equal(rejected.status, "rejected_locked");

  // Ledger idempotency: first 4109 succeeds, second with same key deduplicates (0 extra work orders)
  const first = processDispatchCommand(
    { type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", idempotency_key: "k4109_1", trace_id: "t2", t_click_ms: now },
    ledger,
    now + 20
  );
  assert.equal(first.status, "dispatched");
  assert.equal(first.work_order_id, "WO-RL-4109-0001");

  const second = processDispatchCommand(
    { type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", idempotency_key: "k4109_1", trace_id: "t2", t_click_ms: now },
    ledger,
    now + 25
  );
  assert.equal(second.status, "deduplicated");
  assert.equal(second.work_order_id, "WO-RL-4109-0001");
  assert.equal(ledger.totalDispatched, 1);
  assert.equal(ledger.totalDeduplicated, 1);

  // Restore 4088 -> unlocks advisory cleanly
  applySimCommand(sim, { type: "restore_4088", trace_id: "tr_restore" });
  const restoredTick = buildTickRecords(sim, now + 1000);
  const g4088 = processRawMessage(restoredTick[1].value, { partition: 0, offset: "120" }, gate, now + 1005);
  assert.equal(g4088.dlq, null);
  assert.equal(g4088.norm.j1939.coolant_c, 99);
  const a4088 = evaluateThermalReach(g4088.norm, { partition: 0, offset: "220" }, reach, now + 1010);
  assert.equal(a4088.advisory_locked, false);
  assert.equal(a4088.stale_seconds, 0);
});
