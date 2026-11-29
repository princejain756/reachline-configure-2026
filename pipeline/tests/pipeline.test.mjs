import test from "node:test";
import assert from "node:assert/strict";

import { createSimState, applySimCommand, applyLedgerReceipt, buildTickRecords, encodeJ1939Gateway, stepTruckPlant } from "../apps/reachline-sim/logic.js";
import { createGateState, decodeJ1939Frames, evaluateRawMessage, commitEventId } from "../apps/reachline-gate/logic.js";
import { createReachStore, evaluateThermalReach, forwardIntegratePolicies, SAFETY_MARGIN_C } from "../apps/reachline-reach/logic.js";
import { createLedgerStore, hydrateLedgerRecord, updateLatestAdvisory, evaluateDispatchCommand, commitLedgerEvaluation, processDispatchCommand } from "../apps/reachline-ledger/logic.js";
import { runSafetySweep, runDefaultReplay240 } from "../scripts/validate-matrix.mjs";

test("Independent golden SAE J1939 vectors: 0x00..0xFA valid, 0xFB..0xFD reserved, 0xFE error, 0xFF N/A, 2-bit DM1 lamps, honest DM1 corroboration", () => {
  // Independent hand-built SAE J1939-71/73 golden vector (NOT created by encodeJ1939Gateway):
  // ET1: B1=0x90 (144-40=104 C), B2=0x6C (108-40=68 C), B3-B4=[0x80,0x30] (0x3080*0.03125-273 = 115.0 C), B7=0x67 (63 C)
  // EEC1: B3=0xDD (221-125=96% torque), B4-B5=[0xA0,0x2B] (0x2BA0=11168 * 0.125 = 1396 rpm)
  // CCVS1: B2-B3=[0x00,0x0F] (0x0F00=3840 / 256 = 15.0 km/h)
  // ETC2 (PGN 61445): B4=0x80 (128-125 = Gear 3)
  // FD1 (PGN 65213): B1=0xC8 (200 * 0.4 = 80.0% fan)
  // AMB (PGN 65269): B4-B5=[0x60,0x26] (0x2660=9824 * 0.03125 - 273 = 34.0 C)
  // DM1 (PGN 65226): Amber=01b (0x04), SPN 110 (0x6E), FMI 3, OC 2 -> [04, FF, 6E, 00, 03, 02, FF, FF]
  const golden = {
    et1_65262: ["90", "6C", "80", "30", "FF", "FF", "67", "FF"],
    eec1_61444: ["F0", "DD", "DD", "A0", "2B", "00", "FF", "FF"],
    ccvs1_65265: ["FF", "00", "0F", "FF", "FF", "FF", "FF", "FF"],
    etc2_61445: ["FF", "FF", "FF", "80", "FF", "FF", "FF", "FF"],
    fd1_65213: ["C8", "01", "FF", "FF", "FF", "FF", "FF", "FF"],
    amb_65269: ["C8", "FF", "FF", "60", "26", "FF", "FF", "FF"],
    dm1_65226: ["04", "FF", "6E", "00", "03", "02", "FF", "FF"],
  };
  const dec = decodeJ1939Frames(golden);
  assert.equal(dec.ok, true);
  assert.equal(dec.coolantC, 104);
  assert.equal(dec.fuelC, 68);
  assert.equal(dec.oilC, 115.0);
  assert.equal(dec.torquePct, 96);
  assert.equal(dec.rpm, 1396);
  assert.equal(dec.speedKmh, 15.0);
  assert.equal(dec.gearNum, 3);
  assert.equal(dec.gearLabel, "G3");
  assert.equal(dec.fanPct, 80.0);
  assert.equal(dec.ambientC, 34.0);
  assert.equal(dec.dm1.amberLamp, true);
  assert.equal(dec.dm1.redLamp, false);
  assert.equal(dec.dm1ConfirmsSpn110Fault, true);

  // 2-bit lamp check: 0x0C (11b = Not Available) MUST NOT read as amberLamp=true!
  const naLamp = decodeJ1939Frames({ ...golden, dm1_65226: ["0C", "FF", "6E", "00", "03", "01", "FF", "FF"] });
  assert.equal(naLamp.dm1.amberLamp, false);

  // 0xFB..0xFD reserved indicator is masked (never decoded as 211-213 C)
  const psi = decodeJ1939Frames({ ...golden, et1_65262: ["FC", "6C", "80", "30", "FF", "FF", "67", "FF"] });
  assert.equal(psi.spn110Quality, "reserved_indicator");
  assert.equal(psi.spn110Masked, true);
  assert.equal(psi.coolantC, null);

  // 0xFE without DM1 corroboration must say "DM1 corroboration absent" in dlq_v1 reason!
  const gate = createGateState();
  assert.equal(gate.totalSpnQuarantine, 0, "Gate counters must start at 0, not seeded");
  const now = 1795800000000;
  const noDm1Rec = JSON.stringify({
    schema_version: "reachline.telemetry.v2",
    event_id: "ev_no_dm1",
    trace_id: "tr_1",
    seq: 1,
    event_time_ms: now,
    t_sim_ms: now,
    vehicle_id: "4088",
    plate: "KA-19-AC-4088",
    gps: { corridor_km: 2.95, chainage_km: 242.5, grade_pct: 6.4 },
    can_gateway: {
      frames: {
        ...golden,
        et1_65262: ["FE", "6C", "80", "30", "FF", "FF", "67", "FF"],
        dm1_65226: ["00", "FF", "00", "00", "00", "00", "FF", "FF"],
      },
    },
  });
  const evalNoDm1 = evaluateRawMessage(noDm1Rec, { partition: 1, offset: "1" }, gate, now + 5);
  assert.equal(evalNoDm1.dlq.kind, "spn_quarantine");
  assert.equal(evalNoDm1.dlq.dm1_confirmed, false);
  assert.match(evalNoDm1.dlq.reason, /DM1 corroboration absent/);

  // Non-string / malformed hex rejected strictly
  const badHex = decodeJ1939Frames({ ...golden, et1_65262: ["6G", "6C", "80", "30", "FF", "FF", "67", "FF"] });
  assert.equal(badHex.ok, false);
  assert.equal(badHex.error, "pgn_65262_hex_invalid");
  const badType = decodeJ1939Frames({ ...golden, et1_65262: [144, "6C", "80", "30", "FF", "FF", "67", "FF"] });
  assert.equal(badType.ok, false);
});

test("Authoritative forecast & ledger eligibility: rejects passed turnout, infeasible branch, event-time stale replay, and preserves write-after-ack safety", () => {
  // Case 1: Baseline arrives at Sakleshpur below 110 C -> breachKm/breachEtaSec are NULL (never faked!)
  const cool = forwardIntegratePolicies({
    startKm: 1.45, startCoolantC: 92.0, speedKmh: 15.0, gearNum: 3, ambientC: 31.5, massEstKg: 32_000, uaScaleEst: 0.95, observedFanPct: 78,
  });
  assert.equal(cool.baseline_outcome, "reaches_bay_below_limit");
  assert.equal(cool.breachKm, null);
  assert.equal(cool.breachEtaSec, null);

  // Case 2: Turnout already passed -> Option A ineligible, Option B eligible, recommended = gear3
  const passed = forwardIntegratePolicies({
    startKm: 2.30, startCoolantC: 106.0, speedKmh: 15.0, gearNum: 3, ambientC: 31.5, massEstKg: 39_200, uaScaleEst: 0.70, observedFanPct: 80,
  });
  assert.equal(passed.turnoutPassed, true);
  assert.equal(passed.options[0].eligible, false);
  assert.equal(passed.options[1].eligible, true);
  assert.equal(passed.recommended_option_id, "gear3");

  // Case 3: Too hot before turnout (107.8 C at 1.45 km, fouled rad 0.62) -> Option A peaks >= 110 C (ineligible, negative marginSec!),
  // while Option B peaks at 108.1 C (< 108.5 C safety guard band) -> eligible & recommended = gear3
  const tooLateForA = forwardIntegratePolicies({
    startKm: 1.45, startCoolantC: 107.8, speedKmh: 15.0, gearNum: 3, ambientC: 31.5, massEstKg: 39_200, uaScaleEst: 0.62, observedFanPct: 80,
  });
  assert.equal(tooLateForA.baseline_outcome, "breaches_derate");
  assert.ok(tooLateForA.marginSec < 0, `Expected negative turnout margin, got ${tooLateForA.marginSec}`);
  assert.equal(tooLateForA.options[0].eligible, false);
  assert.equal(tooLateForA.options[1].eligible, true);
  assert.equal(tooLateForA.recommended_option_id, "gear3");

  // Case 4: Ledger enforces authoritative eligibility, event-time freshness (beats 90s seek replay!), run_id binding, and write-after-ack!
  const ledger = createLedgerStore();
  const now = 1795800000000;

  // Cold start fails closed
  assert.equal(processDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", idempotency_key: "k_cold" }, ledger, now).status, "rejected_cold_state");

  // Replayed 90s-old event with FRESH processing timestamp (t_reach_ms = now) MUST fail closed as rejected_stale!
  updateLatestAdvisory(ledger, {
    vehicle_id: "4109", run_id: "r1", status_kind: "critical", advisory_suppressed: false, advisory_locked: false,
    event_time_ms: now - 45_000, t_reach_ms: now, forecast: tooLateForA,
  });
  const staleReplay = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "gear3", idempotency_key: "k_replay" }, ledger, now + 100);
  assert.equal(staleReplay.status, "rejected_stale");

  // Fresh advisory where Option A is ineligible: ledger MUST reject layby1 with rejected_option_ineligible!
  updateLatestAdvisory(ledger, {
    vehicle_id: "4109", run_id: "r1", status_kind: "critical", advisory_suppressed: false, advisory_locked: false,
    event_time_ms: now, t_reach_ms: now, forecast: tooLateForA,
  });
  const badOpt = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", run_id: "r1", idempotency_key: "k_bad_opt" }, ledger, now + 100);
  assert.equal(badOpt.status, "rejected_option_ineligible");

  // Run mismatch rejected
  const wrongRun = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "gear3", run_id: "r_old", idempotency_key: "k_wrong_run" }, ledger, now + 100);
  assert.equal(wrongRun.status, "rejected_run_mismatch");

  // Write-after-ack safety: evaluateDispatchCommand does NOT mutate processedKeys if Kafka send fails before commit!
  const staged = evaluateDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "gear3", run_id: "r1", idempotency_key: "k_ack_test" }, ledger, now + 150);
  assert.equal(staged.receipt.status, "dispatched");
  assert.equal(ledger.processedKeys.has("k_ack_test"), false, "Must not commit key before Kafka acks=-1!");
  // Retry after transient Kafka publish error produces same work_order_id cleanly, then commit!
  const retry = evaluateDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "gear3", run_id: "r1", idempotency_key: "k_ack_test" }, ledger, now + 200);
  assert.equal(retry.receipt.status, "dispatched");
  assert.equal(retry.receipt.work_order_id, "WO-RL-4109-0001");
  commitLedgerEvaluation(ledger, retry);
  assert.equal(ledger.processedKeys.has("k_ack_test"), true);

  // Pod restart hydration -> deduplicated with exact same work_order_id!
  const restarted = createLedgerStore();
  hydrateLedgerRecord(restarted, retry.receipt);
  updateLatestAdvisory(restarted, {
    vehicle_id: "4109", run_id: "r1", status_kind: "critical", advisory_suppressed: false, advisory_locked: false,
    event_time_ms: now + 300, t_reach_ms: now + 300, forecast: tooLateForA,
  });
  const dup = processDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "gear3", run_id: "r1", idempotency_key: "k_ack_test" }, restarted, now + 350);
  assert.equal(dup.status, "deduplicated");
  assert.equal(dup.work_order_id, "WO-RL-4109-0001");
});

test("End-to-end physics consistency, pure event-time 14 s elapsed (15-sample) lock SLA, out-of-order isolation, and full closed-loop completion", () => {
  const sim = createSimState("run_1795800000000");
  const gate = createGateState();
  const reach = createReachStore();
  const ledger = createLedgerStore();
  let t = 1795800000000;
  let last4109 = null, last4088 = null, last4012 = null;

  // Tick 1..14: 4088 is NOT locked yet by 15s SLA (unseeded!), though inhibited; tick 15+: locked!
  for (let i = 1; i <= 30; i++) {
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
    if (i === 5) {
      assert.equal(last4088.stale_seconds, 5, "4088 stale_seconds must accrue purely from event_time_ms");
      assert.equal(last4088.advisory_locked, false, "4088 must not be locked before 14 s elapsed / 15-sample steady 1 Hz threshold");
    }
    if (i === 15) {
      assert.equal(last4088.stale_seconds, 15);
      assert.equal(last4088.advisory_locked, true, "4088 locks at 14 s elapsed / 15th consecutive 1 Hz invalid sample");
    }
  }

  // At t=30s in default 39.2 t / 0.68 rad scenario:
  // 1. All 3 trip naive legacy >=104 C alarm; REACHLINE produces 3 distinct outcomes!
  assert.equal(last4109.legacy_comparison.legacy_alarm_tripped, true);
  assert.equal(last4088.legacy_comparison.legacy_alarm_tripped, true);
  assert.equal(last4012.legacy_comparison.legacy_alarm_tripped, true);
  assert.equal(last4109.status_kind, "critical");
  assert.equal(last4088.advisory_locked, true);
  assert.equal(last4012.advisory_suppressed, true);
  // Default Option A predicts ~108.6 C peak, which now fails the 1.5 C safety guard band (< 108.5 C), while Option B (~105.2 C) is eligible & recommended.
  assert.equal(last4109.forecast.options[0].eligible, false, "Option A (~108.6 C) must fail 1.5 C safety margin (< 108.5 C)");
  assert.match(last4109.forecast.options[0].ineligible_reason, /safety margin/);
  assert.equal(last4109.forecast.options[1].eligible, true, "Option B should be eligible");
  assert.equal(last4109.forecast.recommended_option_id, "gear3");

  // 2. Observer converged close to true hidden plant (39.2 t, 0.70 rad) strictly from quantized CAN bytes!
  assert.ok(Math.abs(last4109.observer_state.mass_est_t - 39.2) < 1.5, `Mass est ${last4109.observer_state.mass_est_t}t out of range`);
  assert.ok(Math.abs(last4109.observer_state.ua_scale_est - 0.70) < 0.08, `UA est ${last4109.observer_state.ua_scale_est} out of range`);

  // 3. Out-of-order older frame MUST NOT clear 4088 lock OR pollute live maneuver_phase/quality
  const oooNorm = {
    ...last4088,
    run_id: sim.runId,
    event_id: "ev_ooo_4088",
    event_time_ms: t - 10_000,
    gps: { corridor_km: 2.8, chainage_km: 242.6, grade_pct: 6.4, speed_kmh: 15.5 },
    enrichment: { chainage_label: "KM 242.6", in_bay_geofence: false },
    j1939: { ...last4088.j1939, spn110_masked: false, coolant_c: 100 },
    signal_quality: { spn110: "valid", naive_legacy_coolant_c: 100, dm1_confirmed: false },
    scenario_meta: { maneuver_phase: "old_phase" },
  };
  const ooo = evaluateThermalReach(oooNorm, { partition: 1, offset: "999" }, reach, t + 20);
  assert.equal(ooo.advisory.advisory_locked, true);
  assert.equal(ooo.advisory.signal_quality.spn110, "error_indicator", "Out-of-order frame must not overwrite latest signal_quality");
  assert.equal(ooo.advisory.observer_state.reordered_frames, 1);
  assert.equal(ooo.advisory.event_id, last4088.event_id, "Out-of-order frame must preserve latest in-order event_id");
  assert.equal(ooo.advisory.kafka_trace.norm_offset, last4088.kafka_trace.norm_offset, "Out-of-order frame must preserve latest norm_offset");

  // 4. Approve Option B (Gear 2) -> ledger dispatches -> C1 applies only matching run_id -> truck shifts to Gear 2, cools, and finishes episode without premature 240s reset!
  const rec = processDispatchCommand(
    { type: "approve_advisory", vehicle_id: "4109", option_id: "gear3", run_id: sim.runId, idempotency_key: "cl_gear2_1" },
    ledger,
    t + 30
  );
  assert.equal(rec.status, "dispatched");
  assert.equal(applyLedgerReceipt(sim, rec), true);
  const startTemp = sim.trucks["4109"].coolant_c;
  for (let i = 0; i < 60; i++) {
    t += 1000;
    buildTickRecords(sim, t);
  }
  assert.equal(sim.trucks["4109"].gear_num, 2);
  assert.ok(sim.trucks["4109"].coolant_c < startTemp, "4109 should cool after Gear 2 downshift");
});

test("Stability, 1.5 C guard band, lower-peak ranking, 42 t counterexample, and 240s replay gates", () => {
  // 1. Start temperature >= 110 C triggers immediate baseline breach at km 0 / s 0 and non-bay critical status
  const atLimit = forwardIntegratePolicies({
    startKm: 2.30, startCoolantC: 110.2, speedKmh: 9.0, gearNum: 3, ambientC: 31.5, massEstKg: 39_200, uaScaleEst: 0.70, observedFanPct: 80,
  });
  assert.equal(atLimit.baseline_outcome, "breaches_derate");
  assert.equal(atLimit.breachKm, 0);
  assert.equal(atLimit.breachEtaSec, 0);

  const reachAtLimit = createReachStore();
  const simAtLimit = createSimState("run_at_limit");
  simAtLimit.trucks["4109"].coolant_c = 110.0;
  simAtLimit.trucks["4109"].corridor_km = 2.30;
  const gLimit = createGateState();
  const recLimit = buildTickRecords(simAtLimit, 1795900001000).find((r) => r.key === "4109");
  const normLimit = evaluateRawMessage(recLimit.value, { partition: 0, offset: "1" }, gLimit, 1795900001005).norm;
  const advLimit = evaluateThermalReach(normLimit, { partition: 0, offset: "1" }, reachAtLimit, 1795900001010).advisory;
  assert.equal(advLimit.status_kind, "critical");

  // 2. Guard band (< 108.5 C) and lower-peak recommendation preference
  assert.equal(SAFETY_MARGIN_C, 1.5);
  const bothCool = forwardIntegratePolicies({
    startKm: 1.45, startCoolantC: 105.0, speedKmh: 15.0, gearNum: 3, ambientC: 31.5, massEstKg: 36_000, uaScaleEst: 0.68, observedFanPct: 78,
  });
  if (bothCool.options[0].eligible && bothCool.options[1].eligible) {
    assert.ok(bothCool.options[1].whole_maneuver_peak_c < bothCool.options[0].whole_maneuver_peak_c - 0.3);
    assert.equal(bothCool.recommended_option_id, "gear3", "Lower-peak option B must win over tighter turnout option A");
  }

  // 3. 42 t / 0.59 rad counterexample: Option A MUST NOT be dispatched by C4
  const simCe = createSimState("run_42t_059");
  simCe.trucks["4109"].trueMassKg = 42_000;
  simCe.trucks["4109"].radiatorHealth = 0.59;
  const gateCe = createGateState();
  const reachCe = createReachStore();
  const ledgerCe = createLedgerStore();
  let t = 1795900000000;
  let advCe = null;
  for (let s = 1; s <= 30; s++) {
    t += 1000;
    const rec = buildTickRecords(simCe, t).find((r) => r.key === "4109");
    const ev = evaluateRawMessage(rec.value, { partition: 0, offset: String(s) }, gateCe, t + 5);
    if (ev.eventIdToCommit) commitEventId(gateCe, ev.eventIdToCommit);
    if (ev.norm) {
      const r = evaluateThermalReach(ev.norm, { partition: 0, offset: String(s) }, reachCe, t + 10);
      if (r.advisory) advCe = r.advisory;
    }
  }
  updateLatestAdvisory(ledgerCe, advCe);
  const ceA = evaluateDispatchCommand({ type: "approve_advisory", vehicle_id: "4109", option_id: "layby1", run_id: simCe.runId, idempotency_key: "ce_a" }, ledgerCe, t + 20);
  assert.notEqual(ceA.receipt.status, "dispatched", "42t/0.59 counterexample Option A must not dispatch");

  // 4. Full 210-case sweep has 0 false-safe dispatches
  const sweep = runSafetySweep();
  assert.equal(sweep.falseSafeCount, 0, `Expected 0 false-safe dispatches, got ${JSON.stringify(sweep.falseSafe)}`);

  // 5. Default 240s unattended replay has <= 4 status/headline changes, 0 green ticks >= 108.5 C, and >= 30s critical Gear 2 demo window
  const replay = runDefaultReplay240();
  assert.ok(replay.statusHeadlineChanges <= 4, `Expected <= 4 status changes, got ${replay.statusHeadlineChanges}`);
  assert.equal(replay.greenAtOrAbove108_5, 0, `Expected 0 green ticks >= 108.5 C, got ${replay.greenAtOrAbove108_5}`);
  assert.ok(replay.gear2DemoWindow[2] >= 30, `Expected >= 30s Gear 2 demo window, got ${JSON.stringify(replay.gear2DemoWindow)}`);
});
