import { fileURLToPath } from "node:url";
import { createSimState, buildTickRecords, applyLedgerReceipt, stepTruckPlant } from "../apps/reachline-sim/logic.js";
import { createGateState, evaluateRawMessage, commitEventId } from "../apps/reachline-gate/logic.js";
import { createReachStore, evaluateThermalReach } from "../apps/reachline-reach/logic.js";
import { createLedgerStore, updateLatestAdvisory, evaluateDispatchCommand } from "../apps/reachline-ledger/logic.js";

function rollTruePeak(simSnap, optId) {
  const s = structuredClone(simSnap);
  applyLedgerReceipt(s, {
    status: "dispatched",
    run_id: s.runId,
    vehicle_id: "4109",
    option_id: optId,
    work_order_id: `WO-VAL-${optId}`,
  });
  const tr = s.trucks["4109"];
  let peak = tr.coolant_c;
  for (let sec = 0; sec < 1800; sec++) {
    stepTruckPlant(tr, 1.0);
    if (tr.coolant_c > peak) peak = tr.coolant_c;
    if (tr.corridor_km >= 4.45) break;
  }
  return peak;
}

function run30TickCase(massTonnes, radHealth) {
  const sim = createSimState(`run_val_${massTonnes}_${radHealth}`);
  sim.trucks["4109"].trueMassKg = massTonnes * 1000;
  sim.trucks["4109"].radiatorHealth = radHealth;
  const gate = createGateState();
  const reach = createReachStore();
  const ledger = createLedgerStore();
  let t = 1795900000000;
  let adv = null;

  for (let s = 1; s <= 30; s++) {
    t += 1000;
    const recs = buildTickRecords(sim, t);
    for (const r of recs) {
      if (r.key !== "4109") continue;
      const meta = { partition: 0, offset: String(s) };
      const g = evaluateRawMessage(r.value, meta, gate, t + 5);
      if (g.eventIdToCommit) commitEventId(gate, g.eventIdToCommit);
      if (g.norm) {
        const res = evaluateThermalReach(g.norm, meta, reach, t + 10);
        if (res.advisory) adv = res.advisory;
      }
    }
  }
  updateLatestAdvisory(ledger, adv);
  return { sim, adv, ledger, t };
}

export function runMatrix9() {
  const masses = [32.0, 39.2, 45.0];
  const rads = [0.60, 0.68, 0.95];
  const rows = [];

  for (const mass of masses) {
    for (const rad of rads) {
      const { sim, adv } = run30TickCase(mass, rad);
      const trueA = rollTruePeak(sim, "layby1");
      const trueB = rollTruePeak(sim, "gear3");
      const optA = adv.forecast.options.find((o) => o.id === "layby1");
      const optB = adv.forecast.options.find((o) => o.id === "gear3");
      const errA = Math.abs(optA.whole_maneuver_peak_c - trueA);
      const errB = Math.abs(optB.whole_maneuver_peak_c - trueB);
      rows.push({
        mass_t: mass,
        rad,
        est_mass_t: adv.observer_state.mass_est_t,
        est_ua: adv.observer_state.ua_scale_est,
        optA_eligible: optA.eligible,
        predA: optA.whole_maneuver_peak_c,
        trueA: Number(trueA.toFixed(2)),
        errA: Number(errA.toFixed(2)),
        optB_eligible: optB.eligible,
        predB: optB.whole_maneuver_peak_c,
        trueB: Number(trueB.toFixed(2)),
        errB: Number(errB.toFixed(2)),
      });
    }
  }

  const maeA = rows.reduce((acc, r) => acc + r.errA, 0) / rows.length;
  const maeB = rows.reduce((acc, r) => acc + r.errB, 0) / rows.length;
  const maxErrA = Math.max(...rows.map((r) => r.errA));
  const maxErrB = Math.max(...rows.map((r) => r.errB));
  const maxMassErrT = Math.max(...rows.map((r) => Math.abs(r.est_mass_t - r.mass_t)));
  return {
    rows,
    maeA: Number(maeA.toFixed(2)),
    maeB: Number(maeB.toFixed(2)),
    maxErrA: Number(maxErrA.toFixed(2)),
    maxErrB: Number(maxErrB.toFixed(2)),
    maxMassErrT: Number(maxMassErrT.toFixed(2)),
  };
}

export function runSafetySweep() {
  let totalCases = 0;
  let criticalCases = 0;
  let dispatchedA = 0;
  let dispatchedB = 0;
  const falseSafe = [];

  for (let mass = 32; mass <= 46; mass += 1) {
    for (let radInt = 59; radInt <= 72; radInt += 1) {
      totalCases += 1;
      const rad = Number((radInt / 100).toFixed(2));
      const { sim, adv, ledger, t } = run30TickCase(mass, rad);
      if (adv.status_kind !== "critical") continue;
      criticalCases += 1;

      for (const optionId of ["layby1", "gear3"]) {
        const evalRes = evaluateDispatchCommand(
          { type: "approve_advisory", vehicle_id: "4109", option_id: optionId, run_id: sim.runId, idempotency_key: `sw_${mass}_${radInt}_${optionId}` },
          ledger,
          t + 20
        );
        if (evalRes?.receipt?.status === "dispatched") {
          if (optionId === "layby1") dispatchedA += 1;
          else dispatchedB += 1;
          const truePeak = rollTruePeak(sim, optionId);
          if (truePeak >= 110.0) {
            falseSafe.push({ mass, rad, optionId, truePeak: Number(truePeak.toFixed(2)) });
          }
        }
      }
    }
  }

  return { totalCases, criticalCases, dispatchedA, dispatchedB, falseSafeCount: falseSafe.length, falseSafe };
}

export function runDefaultReplay240() {
  const sim = createSimState("run_replay_240");
  const gate = createGateState();
  const reach = createReachStore();
  let t = 1795900000000;
  let prevSig = null;
  let statusHeadlineChanges = 0;
  let greenAtOrAbove108_5 = 0;
  const criticalTicks = [];
  const optAEligibleTicks = [];
  const optBEligibleCriticalTicks = [];

  for (let i = 1; i <= 240; i++) {
    t += 1000;
    for (const r of buildTickRecords(sim, t)) {
      if (r.key !== "4109") continue;
      const meta = { partition: 0, offset: String(i) };
      const g = evaluateRawMessage(r.value, meta, gate, t + 5);
      if (g.eventIdToCommit) commitEventId(gate, g.eventIdToCommit);
      if (g.norm) {
        const res = evaluateThermalReach(g.norm, meta, reach, t + 10);
        if (res.advisory) {
          const a = res.advisory;
          const sig = `${a.status_kind}|${a.headline}`;
          if (prevSig !== null && sig !== prevSig) statusHeadlineChanges += 1;
          prevSig = sig;
          if (a.coolant_c >= 108.5 && a.status_kind === "bay") greenAtOrAbove108_5 += 1;
          if (a.status_kind === "critical") criticalTicks.push(i);
          const optA = a.forecast?.options?.find((o) => o.id === "layby1");
          const optB = a.forecast?.options?.find((o) => o.id === "gear3");
          if (optA?.eligible) optAEligibleTicks.push(i);
          if (a.status_kind === "critical" && optB?.eligible) optBEligibleCriticalTicks.push(i);
        }
      }
    }
  }

  // Compute longest consecutive Gear 2 critical+eligible demo window
  let bestStart = null;
  let bestLen = 0;
  let curStart = null;
  let curLen = 0;
  for (let idx = 0; idx < optBEligibleCriticalTicks.length; idx++) {
    const tick = optBEligibleCriticalTicks[idx];
    if (idx === 0 || tick !== optBEligibleCriticalTicks[idx - 1] + 1) {
      curStart = tick;
      curLen = 1;
    } else {
      curLen += 1;
    }
    if (curLen > bestLen) {
      bestLen = curLen;
      bestStart = curStart;
    }
  }

  return {
    statusHeadlineChanges,
    greenAtOrAbove108_5,
    criticalWindow: [criticalTicks[0] ?? null, criticalTicks[criticalTicks.length - 1] ?? null],
    optAEligibleWindow: [optAEligibleTicks[0] ?? null, optAEligibleTicks[optAEligibleTicks.length - 1] ?? null],
    gear2DemoWindow: bestStart !== null ? [bestStart, bestStart + bestLen - 1, bestLen] : [null, null, 0],
  };
}

export function runExtendedBoundaryDiagnostic() {
  // 1. Exhaustive all-tick (t = 1..240s) check on the default Shiradi Ghat scenario
  const sim = createSimState("run_default_alltick");
  const gate = createGateState();
  const reach = createReachStore();
  const ledger = createLedgerStore();
  let t = 1795900000000;
  let defaultApprovedPairs = 0;
  let defaultFalseSafe = 0;

  for (let s = 1; s <= 240; s++) {
    t += 1000;
    for (const r of buildTickRecords(sim, t)) {
      if (r.key !== "4109") continue;
      const meta = { partition: 0, offset: String(s) };
      const g = evaluateRawMessage(r.value, meta, gate, t + 5);
      if (g.eventIdToCommit) commitEventId(gate, g.eventIdToCommit);
      if (g.norm) {
        const res = evaluateThermalReach(g.norm, meta, reach, t + 10);
        if (res.advisory) {
          updateLatestAdvisory(ledger, res.advisory);
          if (res.advisory.status_kind === "critical") {
            for (const optId of ["layby1", "gear3"]) {
              const evalRes = evaluateDispatchCommand(
                { type: "approve_advisory", vehicle_id: "4109", option_id: optId, run_id: sim.runId, idempotency_key: `def_${s}_${optId}` },
                ledger,
                t + 20
              );
              if (evalRes?.receipt?.status === "dispatched") {
                defaultApprovedPairs += 1;
                if (rollTruePeak(sim, optId) >= 110.0) defaultFalseSafe += 1;
              }
            }
          }
        }
      }
    }
  }

  // 2. Known off-nominal boundary counterexamples (documented honestly for recalibration scope)
  const probeBoundary = (mass, rad, tick, optId) => {
    const s2 = createSimState(`run_probe_${mass}_${rad}_${tick}`);
    s2.trucks["4109"].trueMassKg = mass * 1000;
    s2.trucks["4109"].radiatorHealth = rad;
    const g2 = createGateState();
    const r2 = createReachStore();
    const l2 = createLedgerStore();
    let t2 = 1795900000000;
    let adv = null;
    for (let k = 1; k <= tick; k++) {
      t2 += 1000;
      for (const r of buildTickRecords(s2, t2)) {
        if (r.key !== "4109") continue;
        const meta = { partition: 0, offset: String(k) };
        const gr = evaluateRawMessage(r.value, meta, g2, t2 + 5);
        if (gr.eventIdToCommit) commitEventId(g2, gr.eventIdToCommit);
        if (gr.norm) {
          const rr = evaluateThermalReach(gr.norm, meta, r2, t2 + 10);
          if (rr.advisory) adv = rr.advisory;
        }
      }
    }
    updateLatestAdvisory(l2, adv);
    const ev = evaluateDispatchCommand(
      { type: "approve_advisory", vehicle_id: "4109", option_id: optId, run_id: s2.runId, idempotency_key: `probe_${mass}_${rad}_${tick}_${optId}` },
      l2,
      t2 + 20
    );
    const opt = adv?.forecast?.options?.find((o) => o.id === optId);
    const truePeak = rollTruePeak(s2, optId);
    return {
      mass_t: mass,
      rad,
      tick_s: tick,
      option_id: optId,
      ledger_status: ev?.receipt?.status ?? "none",
      pred_peak_c: opt ? opt.whole_maneuver_peak_c : null,
      true_peak_c: Number(truePeak.toFixed(3)),
    };
  };

  return {
    defaultAllTickApprovedPairs: defaultApprovedPairs,
    defaultAllTickFalseSafe: defaultFalseSafe,
    offNominalCounterexamples: [
      probeBoundary(41, 0.63, 32, "layby1"),
      probeBoundary(42, 0.59, 34, "layby1"),
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const m = runMatrix9();
  console.log("=== 9-Case Physics Matrix (t = 30s, quantized 1 C/bit CAN) ===");
  for (const r of m.rows) {
    console.log(
      `mass=${r.mass_t.toFixed(1)}t rad=${r.rad.toFixed(2)} | estMass=${r.est_mass_t.toFixed(1)}t estUA=${r.est_ua.toFixed(3)} | ` +
      `OptA(ok=${r.optA_eligible}) pred=${r.predA.toFixed(1)} true=${r.trueA.toFixed(1)} err=${r.errA.toFixed(2)} | ` +
      `OptB(ok=${r.optB_eligible}) pred=${r.predB.toFixed(1)} true=${r.trueB.toFixed(1)} err=${r.errB.toFixed(2)}`
    );
  }
  console.log(`SUMMARY_9CASE: MAE_A=${m.maeA} C (max ${m.maxErrA} C), MAE_B=${m.maeB} C (max ${m.maxErrB} C), maxGVWErr=${m.maxMassErrT} t`);

  const sw = runSafetySweep();
  console.log("=== Safety Sweep at t = 30s (32..46 t x 0.59..0.72 rad = 210 cases) ===");
  console.log(JSON.stringify(sw));

  const rp = runDefaultReplay240();
  console.log("=== Default 240s Unattended Replay ===");
  console.log(JSON.stringify(rp));

  const diag = runExtendedBoundaryDiagnostic();
  console.log("=== All-Tick Default Check & Off-Nominal Boundary Diagnostics ===");
  console.log(JSON.stringify(diag));

  if (
    sw.falseSafeCount > 0 ||
    diag.defaultAllTickFalseSafe > 0 ||
    rp.statusHeadlineChanges > 4 ||
    rp.greenAtOrAbove108_5 > 0 ||
    rp.gear2DemoWindow[2] < 30
  ) {
    process.exitCode = 1;
  }
}
