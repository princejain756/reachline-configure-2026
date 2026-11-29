// Condense C3 (reachline-reach): Integral-form online RLS effective cooling observer + CAN-power GVW estimator,
// authoritative 3-policy forward ODE with explicit branch eligibility & signed margin,
// 61s event-time watermark reorder buffer, pure event-time 15s lock SLA, and strict out-of-order isolation.

export const DERATE_LIMIT_C = 110.0;
export const SAFETY_MARGIN_C = 1.5;
export const COOLDOWN_TARGET_C = 90.0;
export const LOCK_SLA_SECONDS = 15;
export const WINDOW_MS = 61_000;
export const STATE_TTL_MS = 15 * 60 * 1000;
const TURNOUT_KM = 2.05;
const BAY2_KM = 4.45;
const ACK_DELAY_SEC = 5;

const GEAR_RATIOS = { 0: 0, 1: 9.0, 2: 6.2, 3: 4.15, 4: 2.72, 5: 1.85 };
const AXLE_RATIO = 4.30;
const WHEEL_RADIUS_M = 0.51;
const REF_TORQUE_NM = 1100;
const GRAVITY = 9.81;
const CRR = 0.0065;
const AIR_RHO = 1.13;
const CDA = 7.2;
const ETA_DL = 0.90;
const C_TH = 420.0;
const K_REJ = 0.62;

// Shared NH-75 corridor grade profile (map-matched SRTM/OSM chainage spline; zero shared hidden plant constants)
const CORRIDOR_PROFILE = [
  { km: 0.50, gradePct: 0.0 },
  { km: 1.00, gradePct: 4.5 },
  { km: 1.45, gradePct: 7.8 },
  { km: 2.05, gradePct: 7.8 }, // Ghat Turnout
  { km: 2.45, gradePct: 7.0 },
  { km: 2.95, gradePct: 6.4 },
  { km: 3.50, gradePct: 5.5 },
  { km: 4.00, gradePct: 5.2 },
  { km: 4.45, gradePct: 4.2 }, // Sakleshpur Bay
];

function gradeAtKm(km) {
  const c = Math.max(0.5, Math.min(BAY2_KM, km));
  let i = 0;
  while (i < CORRIDOR_PROFILE.length - 2 && CORRIDOR_PROFILE[i + 1].km < c) i++;
  const a = CORRIDOR_PROFILE[i];
  const b = CORRIDOR_PROFILE[i + 1];
  const t = Math.max(0, Math.min(1, (c - a.km) / Math.max(1e-6, b.km - a.km)));
  return a.gradePct + (b.gradePct - a.gradePct) * t;
}

function solvePolicyStep(km, tempC, targetSpeedKmh, gearNum, massEstKg, uaScaleEst, ambientC, isCoolingIdle = false) {
  const gr = gradeAtKm(km);
  const thermo = Math.max(0, Math.min(1, (tempC - 84.0) / 11.0));
  const rawFanDemand = isCoolingIdle ? 88 : Math.min(96, 35 + thermo * 60);

  let speedKmh = 0;
  let rpm = 1150;
  let pEng = 18.0;
  let fanPct = 60.0;

  if (isCoolingIdle || gearNum === 0 || targetSpeedKmh <= 0.1) {
    speedKmh = 0;
    rpm = 1150;
    fanPct = Math.min(100, rawFanDemand * (rpm / 1650));
    pEng = 18.0;
  } else {
    const ratio = GEAR_RATIOS[gearNum] || 4.15;
    const theta = Math.atan(gr / 100);
    let spd = targetSpeedKmh;
    let estFan = 75;
    for (let pass = 0; pass < 2; pass++) {
      const pFan = 14.0 * Math.pow(estFan / 100, 3);
      for (let it = 0; it < 5; it++) {
        const v = spd / 3.6;
        const fRes = massEstKg * GRAVITY * (Math.sin(theta) + CRR * Math.cos(theta)) + 0.5 * AIR_RHO * CDA * v * v;
        const pReq = (fRes * v) / 1000 / ETA_DL + pFan;
        const r = Math.max(850, Math.min(2200, (v * ratio * AXLE_RATIO * 60) / (2 * Math.PI * WHEEL_RADIUS_M)));
        const omega = (r * 2 * Math.PI) / 60;
        const tq = (pReq * 1000) / omega;
        if (tq <= REF_TORQUE_NM * 0.995) {
          rpm = r;
          pEng = pReq;
          break;
        }
        const maxPEng = (REF_TORQUE_NM * 0.99 * omega) / 1000;
        const availWheel = Math.max(8, (maxPEng - pFan) * ETA_DL);
        spd = Math.max(5.5, ((availWheel * 1000) / Math.max(1, fRes)) * 3.6);
        rpm = r;
        pEng = (REF_TORQUE_NM * omega) / 1000;
      }
      estFan = Math.min(100, rawFanDemand * (rpm / 1650));
    }
    speedKmh = spd;
    fanPct = estFan;
  }

  const qIn = K_REJ * pEng;
  const ua = uaScaleEst * (0.42 + 1.15 * (fanPct / 100) + 0.018 * speedKmh);
  const qRad = ua * (0.25 + 0.75 * thermo) * Math.max(0, tempC - ambientC);
  return {
    nextTemp: Math.max(72, Math.min(118, tempC + (qIn - qRad) / C_TH)),
    nextKm: km + (speedKmh / 3.6) / 1000,
    speedKmh,
    rpm,
    fanPct,
  };
}

export function createReachStore() {
  return {
    vehicles: new Map(),
  };
}

// Authoritative 1-second Euler forward ODE rollout with explicit outcome & branch eligibility
export function forwardIntegratePolicies({
  startKm,
  startCoolantC,
  speedKmh,
  gearNum = 3,
  ambientC = 31.5,
  massEstKg = 39_000,
  uaScaleEst = 0.85,
  observedFanPct = 78,
}) {
  const curGear = gearNum >= 1 && gearNum <= 5 ? gearNum : 3;
  const curSpeed = Math.max(8, Number(speedKmh) || 15.0);
  const remToBay2 = Math.max(0.0, BAY2_KM - startKm);
  const turnoutPassed = startKm >= TURNOUT_KM - 0.015;
  const remToTurnout = turnoutPassed ? 0.0 : Math.max(0.0, TURNOUT_KM - startKm);

  // Branch 1: Hold current climbing gear/speed until 110 C breach or Sakleshpur Bay
  const currentPts = [{ km: 0.0, tempC: Number(startCoolantC.toFixed(1)) }];
  let k1 = startKm;
  let t1 = startCoolantC;
  let breachKm = null;
  let breachSec = null;
  let holdPeak = startCoolantC;
  if (startCoolantC >= DERATE_LIMIT_C) {
    breachKm = 0;
    breachSec = 0;
  } else {
    for (let s = 1; s <= 1500 && k1 < BAY2_KM; s++) {
      const r = solvePolicyStep(k1, t1, curSpeed, curGear, massEstKg, uaScaleEst, ambientC, false);
      k1 = r.nextKm;
      t1 = r.nextTemp;
      holdPeak = Math.max(holdPeak, t1);
      const relKm = Number((k1 - startKm).toFixed(2));
      if (s % 25 === 0) currentPts.push({ km: relKm, tempC: Number(t1.toFixed(1)) });
      if (breachKm === null && t1 >= DERATE_LIMIT_C) {
        breachKm = relKm;
        breachSec = s;
        currentPts.push({ km: relKm, tempC: Number(t1.toFixed(1)) });
        break;
      }
    }
  }
  const baselineOutcome =
    breachKm !== null
      ? "breaches_derate"
      : k1 >= BAY2_KM
        ? "reaches_bay_below_limit"
        : "horizon_exhausted";

  if (breachKm === null) {
    currentPts.push({ km: Number(Math.max(0, k1 - startKm).toFixed(2)), tempC: Number(t1.toFixed(1)) });
  }

  // Branch 2: Option A (Pull off at Ghat Turnout -> fast-idle cool to 90 C -> resume climb in Gear 2 to Sakleshpur Bay)
  const laybyApproach = [{ km: 0.0, tempC: Number(startCoolantC.toFixed(1)) }];
  const laybyPostCool = [];
  let approachSec = 0;
  let coolSec = 0;
  let postSec = 0;
  let wholePeakA = startCoolantC;
  let arrivalTempA = startCoolantC;
  let optAEligible = false;
  let optAIneligibleReason = null;

  if (turnoutPassed) {
    optAEligible = false;
    optAIneligibleReason = "Ghat Turnout (KM 243.4) already passed";
  } else {
    let k2 = startKm;
    let t2 = startCoolantC;
    while (k2 < TURNOUT_KM && approachSec < 900) {
      approachSec += 1;
      const r = solvePolicyStep(k2, t2, curSpeed, curGear, massEstKg, uaScaleEst, ambientC, false);
      k2 = r.nextKm;
      t2 = r.nextTemp;
      wholePeakA = Math.max(wholePeakA, t2);
      if (approachSec % 25 === 0) {
        laybyApproach.push({ km: Number((k2 - startKm).toFixed(2)), tempC: Number(t2.toFixed(1)) });
      }
    }
    const reachedTurnoutA = k2 >= TURNOUT_KM - 0.01;
    laybyApproach.push({ km: Number(remToTurnout.toFixed(2)), tempC: Number(t2.toFixed(1)) });

    // Fast-idle cooldown at Ghat Turnout down to 90.0 C (matches C1 COOLDOWN_TARGET_C!)
    let tCool = t2;
    while (tCool > COOLDOWN_TARGET_C && coolSec < 1800) {
      coolSec += 1;
      const r = solvePolicyStep(TURNOUT_KM, tCool, 0, 0, massEstKg, uaScaleEst, ambientC, true);
      tCool = r.nextTemp;
    }
    const cooledAtTurnoutA = tCool <= COOLDOWN_TARGET_C + 0.05;

    // Resume climb from Ghat Turnout to Sakleshpur Bay in Gear 2 @ 11.5 km/h
    laybyPostCool.push({ km: Number(remToTurnout.toFixed(2)), tempC: Number(tCool.toFixed(1)) });
    let k2b = TURNOUT_KM;
    let t2b = tCool;
    while (k2b < BAY2_KM && postSec < 1800) {
      postSec += 1;
      const r = solvePolicyStep(k2b, t2b, 11.5, 2, massEstKg, uaScaleEst, ambientC, false);
      k2b = r.nextKm;
      t2b = r.nextTemp;
      wholePeakA = Math.max(wholePeakA, t2b);
      if (postSec % 90 === 0) {
        laybyPostCool.push({ km: Number((k2b - startKm).toFixed(2)), tempC: Number(t2b.toFixed(1)) });
      }
    }
    laybyPostCool.push({ km: Number(remToBay2.toFixed(2)), tempC: Number(t2b.toFixed(1)) });
    arrivalTempA = t2b;

    const reachesBayA = k2b >= BAY2_KM - 0.01;
    const reachesTurnoutBeforeAckPassed = approachSec > ACK_DELAY_SEC;
    if (!reachesTurnoutBeforeAckPassed) {
      optAEligible = false;
      optAIneligibleReason = `Too close to turnout (${approachSec}s < ${ACK_DELAY_SEC}s cab ACK delay)`;
    } else if (!reachedTurnoutA) {
      optAEligible = false;
      optAIneligibleReason = "Rollout did not reach Ghat Turnout within horizon";
    } else if (!cooledAtTurnoutA) {
      optAEligible = false;
      optAIneligibleReason = "Cooldown to 90 C not reached within 30 min";
    } else if (wholePeakA >= DERATE_LIMIT_C) {
      optAEligible = false;
      optAIneligibleReason = `Approach peaks at ${wholePeakA.toFixed(1)} C (>= 110 C derate limit)`;
    } else if (wholePeakA >= DERATE_LIMIT_C - SAFETY_MARGIN_C) {
      optAEligible = false;
      optAIneligibleReason = `Peak ${wholePeakA.toFixed(1)} C is within ${SAFETY_MARGIN_C.toFixed(1)} C safety margin of 110 C`;
    } else if (!reachesBayA) {
      optAEligible = false;
      optAIneligibleReason = "Rollout did not reach Sakleshpur Bay within horizon";
    } else {
      optAEligible = true;
    }
  }
  const totalMinA = turnoutPassed ? null : Math.max(1, Math.round((approachSec + coolSec + postSec) / 60));

  // Branch 3: Option B (5s cab ACK in current gear, then shift to Gear 2 @ 11.0 km/h to Sakleshpur Bay)
  const gear3Pts = [{ km: 0.0, tempC: Number(startCoolantC.toFixed(1)) }];
  let k3 = startKm;
  let t3 = startCoolantC;
  let sec3 = 0;
  let wholePeakB = startCoolantC;
  let gear2SampleRpm = 1526;
  let gear2SampleFan = 87.9;
  while (k3 < BAY2_KM && sec3 < 1800) {
    sec3 += 1;
    const inAck = sec3 <= ACK_DELAY_SEC;
    const r = solvePolicyStep(
      k3,
      t3,
      inAck ? curSpeed : 11.0,
      inAck ? curGear : 2,
      massEstKg,
      uaScaleEst,
      ambientC,
      false
    );
    if (sec3 === ACK_DELAY_SEC + 1) {
      gear2SampleRpm = Math.round(r.rpm);
      gear2SampleFan = Number(r.fanPct.toFixed(1));
    }
    k3 = r.nextKm;
    t3 = r.nextTemp;
    wholePeakB = Math.max(wholePeakB, t3);
    if (sec3 % 90 === 0) gear3Pts.push({ km: Number((k3 - startKm).toFixed(2)), tempC: Number(t3.toFixed(1)) });
  }
  gear3Pts.push({ km: Number(Math.max(0, k3 - startKm).toFixed(2)), tempC: Number(t3.toFixed(1)) });
  const totalMinB = Math.max(1, Math.round(sec3 / 60));
  const reachesBayB = k3 >= BAY2_KM - 0.01;
  let optBEligible = true;
  let optBIneligibleReason = null;
  if (wholePeakB >= DERATE_LIMIT_C) {
    optBEligible = false;
    optBIneligibleReason = `Gear 2 climb peaks at ${wholePeakB.toFixed(1)} C (>= 110 C derate limit)`;
  } else if (wholePeakB >= DERATE_LIMIT_C - SAFETY_MARGIN_C) {
    optBEligible = false;
    optBIneligibleReason = `Peak ${wholePeakB.toFixed(1)} C is within ${SAFETY_MARGIN_C.toFixed(1)} C safety margin of 110 C`;
  } else if (!reachesBayB) {
    optBEligible = false;
    optBIneligibleReason = "Gear 2 rollout did not reach Sakleshpur Bay within horizon";
  }

  const fanDeltaPct = observedFanPct > 0
    ? Math.round(((gear2SampleFan - observedFanPct) / observedFanPct) * 100)
    : 10;

  // Signed turnout margin: positive = reaches turnout before derate; negative = derates before turnout!
  const turnoutEtaSec = turnoutPassed ? null : approachSec;
  const marginSec =
    breachSec !== null && turnoutEtaSec !== null
      ? breachSec - turnoutEtaSec
      : null;

  let recommendedOptionId = null;
  if (optAEligible && optBEligible) {
    if (Math.abs(wholePeakA - wholePeakB) <= 0.3) {
      const durA = approachSec + coolSec + postSec;
      recommendedOptionId = sec3 <= durA ? "gear3" : "layby1";
    } else {
      recommendedOptionId = wholePeakA < wholePeakB ? "layby1" : "gear3";
    }
  } else if (optAEligible) {
    recommendedOptionId = "layby1";
  } else if (optBEligible) {
    recommendedOptionId = "gear3";
  }

  return {
    baseline_outcome: baselineOutcome,
    baseline_peak_c: Number(holdPeak.toFixed(1)),
    breachKm: breachKm !== null ? Number(breachKm.toFixed(2)) : null,
    breachEtaSec: breachSec,
    turnoutPassed,
    turnoutDistKm: Number(remToTurnout.toFixed(2)),
    destDistKm: Number(remToBay2.toFixed(2)),
    turnoutEtaSec,
    cooldownSec: turnoutPassed ? null : coolSec,
    marginSec,
    recommended_option_id: recommendedOptionId,
    current18Kmh: currentPts,
    layby1Approach: laybyApproach,
    layby1PostCool: laybyPostCool,
    gear3Alt: gear3Pts,
    options: [
      {
        id: "layby1",
        title: "Pull off at Ghat Turnout",
        eligible: optAEligible,
        ineligible_reason: optAIneligibleReason,
        total_min: totalMinA,
        cooldown_min: turnoutPassed ? null : Number((coolSec / 60).toFixed(1)),
        whole_maneuver_peak_c: Number(wholePeakA.toFixed(1)),
        arrival_temp_c: Number(arrivalTempA.toFixed(1)),
        summary: optAEligible
          ? `Approach ${Math.round(approachSec / 60)}m + fast-idle cool ${(coolSec / 60).toFixed(1)}m to 90 C + resume`
          : optAIneligibleReason,
        cab_preview: "PULL OFF GHAT TURNOUT (KM 243.4) - FAST IDLE COOL TO <=90 C",
      },
      {
        id: "gear3",
        title: `Downshift Gear 2 (${gear2SampleRpm.toLocaleString("en-US")} rpm, <=11 km/h)`,
        eligible: optBEligible,
        ineligible_reason: optBIneligibleReason,
        total_min: totalMinB,
        target_rpm: gear2SampleRpm,
        target_speed_kmh: 11.0,
        fan_speed_pct: gear2SampleFan,
        fan_delta_pct: fanDeltaPct,
        whole_maneuver_peak_c: Number(wholePeakB.toFixed(1)),
        arrival_temp_c: Number(t3.toFixed(1)),
        summary: optBEligible
          ? `SPN 975 fan ${gear2SampleFan}% (${fanDeltaPct >= 0 ? "+" : ""}${fanDeltaPct}%); ${Math.max(0, DERATE_LIMIT_C - wholePeakB).toFixed(1)} C margin below 110 C`
          : optBIneligibleReason,
        cab_preview: `SHIFT GEAR 2 (${gear2SampleRpm} RPM, <=11 KM/H) TO SAKLESHPUR - MONITOR SPN 110`,
      },
    ],
  };
}

function parseRunOrder(runId) {
  const m = String(runId || "").match(/(\d{10,})/);
  return m ? Number(m[1]) : 0;
}

export function evaluateThermalReach(norm, kafkaMeta, store, nowMs = Date.now()) {
  for (const [key, entry] of store.vehicles.entries()) {
    if (nowMs - entry.lastSeenWallMs > STATE_TTL_MS) store.vehicles.delete(key);
  }

  const vid = norm.vehicle_id;
  const evTime = Number(norm.event_time_ms);
  const incomingRunOrder = parseRunOrder(norm.run_id);
  let vState = store.vehicles.get(vid);

  // Never allow an older run_id (from replay/out-of-order) to overwrite a newer run!
  if (vState && vState.runId !== norm.run_id) {
    if (incomingRunOrder > 0 && vState.runOrder > 0 && incomingRunOrder < vState.runOrder) {
      return {
        advisory: null,
        lateDlq: {
          schema_version: "reachline.dlq.v2",
          kind: "rejected_frame",
          stage: "reachline-reach",
          error_class: "stale_run_id",
          reason: `Incoming run_id ${norm.run_id} older than active ${vState.runId}`,
          event_id: norm.event_id,
          trace_id: norm.trace_id,
          vehicle_id: vid,
          t_reach_ms: nowMs,
        },
      };
    }
    vState = null;
  }

  if (!vState) {
    vState = {
      runId: norm.run_id,
      runOrder: incomingRunOrder,
      lastSeenWallMs: nowMs,
      maxEventTimeMs: evTime,
      lastValidCoolantC: norm.j1939.spn110_masked ? null : norm.j1939.coolant_c,
      lastValidCoolantMs: norm.j1939.spn110_masked ? null : evTime,
      maskedSinceEventMs: norm.j1939.spn110_masked ? evTime : null,
      maskedStreakSec: norm.j1939.spn110_masked ? 1 : 0,
      // Online integral-form RLS effective cooling coefficient + CAN-power GVW estimator
      uaScaleEst: 0.90,
      rlsP: 0.25,
      massEstKg: 39_000,
      massUpdateCount: 0,
      residualCount: 0,
      residualSqSum: 0,
      reorderedCount: 0,
      recoveredBurstCount: 0,
      historyWindow: [], // Strictly sorted by event_time_ms
      rlsWindow: [],     // Energy-integral samples to defeat 1 C/bit SPN 110 quantization noise
      criticalLatched: false,
      latestLivePos: norm.gps,
      latestLiveJ1939: norm.j1939,
      latestLiveEnrichment: norm.enrichment,
      latestLiveQuality: norm.signal_quality,
      latestLiveMeta: norm.scenario_meta || {},
      latestGateMetrics: norm.gate_metrics || {},
      latestLiveIds: {
        event_id: norm.event_id,
        trace_id: norm.trace_id,
        seq: norm.seq,
        t_sim_ms: norm.t_sim_ms,
        t_click_ms: norm.t_click_ms || null,
        t_gate_ms: norm.t_gate_ms,
        raw_partition: norm.raw_partition,
        raw_offset: norm.raw_offset,
        norm_partition: kafkaMeta.partition,
        norm_offset: kafkaMeta.offset,
      },
      lastReachLatencyMs: Math.max(0, nowMs - Number(norm.t_gate_ms || nowMs)),
      lastPipelineE2eMs: Math.max(0, nowMs - Number(norm.t_sim_ms || nowMs)),
    };
    store.vehicles.set(vid, vState);
  }

  vState.lastSeenWallMs = nowMs;

  // Reject late frames older than the 61-second event-time watermark
  const watermarkMs = vState.maxEventTimeMs - WINDOW_MS;
  if (evTime < watermarkMs) {
    return {
      advisory: null,
      lateDlq: {
        schema_version: "reachline.dlq.v2",
        kind: "rejected_frame",
        stage: "reachline-reach",
        error_class: "late_beyond_watermark",
        reason: `event_time_ms ${evTime} < watermark ${watermarkMs}`,
        event_id: norm.event_id,
        trace_id: norm.trace_id,
        vehicle_id: vid,
        t_reach_ms: nowMs,
      },
    };
  }

  const isOutOfOrder = evTime < vState.maxEventTimeMs;
  if (isOutOfOrder) {
    vState.reorderedCount += 1;
  } else {
    vState.maxEventTimeMs = evTime;
    vState.latestLivePos = norm.gps;
    vState.latestLiveJ1939 = norm.j1939;
    vState.latestLiveEnrichment = norm.enrichment;
    vState.latestLiveQuality = norm.signal_quality;
    vState.latestLiveMeta = norm.scenario_meta || {};
    vState.latestGateMetrics = norm.gate_metrics || {};
    vState.latestLiveIds = {
      event_id: norm.event_id,
      trace_id: norm.trace_id,
      seq: norm.seq,
      t_sim_ms: norm.t_sim_ms,
      t_click_ms: norm.t_click_ms || null,
      t_gate_ms: norm.t_gate_ms,
      raw_partition: norm.raw_partition,
      raw_offset: norm.raw_offset,
      norm_partition: kafkaMeta.partition,
      norm_offset: kafkaMeta.offset,
    };
    vState.lastReachLatencyMs = Math.max(0, nowMs - Number(norm.t_gate_ms || nowMs));
    vState.lastPipelineE2eMs = Math.max(0, nowMs - Number(norm.t_sim_ms || nowMs));
  }
  if (norm.replayed) {
    vState.recoveredBurstCount += 1;
  }

  // Insert into strictly event-time ordered 61s ring buffer
  vState.historyWindow.push({
    t_ms: evTime,
    coolant_c: norm.j1939.coolant_c,
    oil_c: norm.j1939.oil_c,
    masked: norm.j1939.spn110_masked,
    replayed: Boolean(norm.replayed),
  });
  vState.historyWindow.sort((a, b) => a.t_ms - b.t_ms);
  const cutoff = vState.maxEventTimeMs - WINDOW_MS;
  while (vState.historyWindow.length > 0 && vState.historyWindow[0].t_ms < cutoff) {
    vState.historyWindow.shift();
  }

  // Pure event-time lock tracking & online estimator updates ONLY on in-order live frames
  if (!isOutOfOrder) {
    if (norm.j1939.spn110_masked) {
      if (vState.maskedSinceEventMs === null) {
        vState.maskedSinceEventMs = evTime;
      }
      vState.maskedStreakSec = Math.max(1, Math.round((evTime - vState.maskedSinceEventMs) / 1000) + 1);
    } else {
      vState.maskedSinceEventMs = null;
      vState.maskedStreakSec = 0;
      vState.lastValidCoolantC = norm.j1939.coolant_c;
      vState.lastValidCoolantMs = evTime;

      const spd = Number(norm.gps.speed_kmh || 0);
      if (norm.j1939.coolant_c !== null && spd > 4 && norm.j1939.rpm && norm.j1939.torque_pct !== null) {
        const refTq = Number(norm.j1939.ref_torque_nm || REF_TORQUE_NM);
        const tqPct = Number(norm.j1939.torque_pct);
        const torqueNm = (tqPct / 100) * refTq;
        const pEngKw = (torqueNm * norm.j1939.rpm * 2 * Math.PI) / 60000;
        const qInEst = K_REJ * pEngKw;
        const fanPct = Number(norm.j1939.fan_pct ?? 60);
        const ambC = Number(norm.j1939.ambient_c ?? 31.5);
        const thermo = Math.max(0, Math.min(1, (norm.j1939.coolant_c - 84.0) / 11.0));
        const phi = (0.42 + 1.15 * (fanPct / 100) + 0.018 * spd) * (0.25 + 0.75 * thermo) * Math.max(1, norm.j1939.coolant_c - ambC);

        vState.rlsWindow.push({ t_ms: evTime, coolant_c: norm.j1939.coolant_c, qIn: qInEst, phi });
        while (vState.rlsWindow.length > 30) vState.rlsWindow.shift();

        // Integral-form RLS across the sliding window (eliminates 1 C/bit J1939 quantization chatter!)
        if (vState.rlsWindow.length >= 6) {
          const first = vState.rlsWindow[0];
          const last = vState.rlsWindow[vState.rlsWindow.length - 1];
          const dtWin = Math.max(1, (last.t_ms - first.t_ms) / 1000);
          let sumQIn = 0;
          let sumPhi = 0;
          for (let i = 1; i < vState.rlsWindow.length; i++) {
            const dti = Math.max(0.5, (vState.rlsWindow[i].t_ms - vState.rlsWindow[i - 1].t_ms) / 1000);
            sumQIn += vState.rlsWindow[i].qIn * dti;
            sumPhi += vState.rlsWindow[i].phi * dti;
          }
          const avgQIn = sumQIn / dtWin;
          const avgPhi = sumPhi / dtWin;
          const avgDt = (last.coolant_c - first.coolant_c) / dtWin;
          const y = avgQIn - C_TH * avgDt;
          if (avgPhi > 15 && Number.isFinite(y)) {
            const predY = vState.uaScaleEst * avgPhi;
            const errKw = y - predY;
            const K = (vState.rlsP * avgPhi) / (250 + vState.rlsP * avgPhi * avgPhi);
            vState.uaScaleEst = Math.max(0.45, Math.min(1.25, vState.uaScaleEst + K * errKw));
            vState.rlsP = Math.max(0.008, (1 - K * avgPhi) * vState.rlsP);
            const residualC = (errKw * dtWin) / C_TH;
            vState.residualCount += 1;
            vState.residualSqSum += residualC * residualC;
          }
        }

        // CAN-power GVW estimator (using delivered wheel power / v on >= 2% grade)
        const gr = Number(norm.gps.grade_pct || 0);
        if (gr >= 2.0 && tqPct >= 15 && tqPct <= 100) {
          const pFan = 14.0 * Math.pow(fanPct / 100, 3);
          const pWheelEst = Math.max(1, (pEngKw - pFan) * ETA_DL);
          const vEst = spd / 3.6;
          const fAero = 0.5 * AIR_RHO * CDA * vEst * vEst;
          const fGravRoll = (pWheelEst * 1000) / Math.max(0.5, vEst) - fAero;
          const th = Math.atan(gr / 100);
          const mInst = Math.max(22_000, Math.min(52_000, fGravRoll / (GRAVITY * (Math.sin(th) + CRR * Math.cos(th)))));
          vState.massEstKg = vState.massEstKg * 0.78 + mInst * 0.22;
          vState.massUpdateCount += 1;
        }
      }
    }
  }

  // Strictly use in-order latest live snapshot (never mix out-of-order incoming metadata with latest position!)
  const livePos = vState.latestLivePos;
  const liveJ1939 = vState.latestLiveJ1939;
  const liveEnrich = vState.latestLiveEnrichment;
  const liveQuality = vState.latestLiveQuality;
  const liveMeta = vState.latestLiveMeta;
  const liveGateMetrics = vState.latestGateMetrics;

  const isParked = Number(livePos.speed_kmh) === 0 && liveJ1939.gear_num === 0 && Boolean(liveEnrich?.in_bay_geofence);
  const advisoryLocked = Boolean(liveJ1939.spn110_masked && vState.maskedStreakSec >= LOCK_SLA_SECONDS);
  const maneuverPhase = liveMeta.maneuver_phase || "climbing_g3";
  const dm1RedLampOn = Boolean(liveJ1939.dm1?.redLamp);
  if (maneuverPhase !== "climbing_g3" || (liveJ1939.coolant_c !== null && liveJ1939.coolant_c < 104)) {
    vState.criticalLatched = false;
  }

  const naiveCoolantC = liveQuality?.naive_legacy_coolant_c ?? (liveJ1939.coolant_c ?? 0);
  const legacyAlarmTripped = naiveCoolantC >= 104;

  let statusKind = "bay";
  let headline = "Stationary in Neutral (Gundya Bay)";
  let forecast = null;

  if (advisoryLocked) {
    statusKind = "locked";
    headline = "Advisory locked - SPN 110 masked";
  } else if (liveJ1939.spn110_masked) {
    statusKind = "locked";
    headline = `SPN 110 invalid (${vState.maskedStreakSec}s/${LOCK_SLA_SECONDS}s SLA) - inhibited`;
  } else if (isParked && vid === "4012") {
    statusKind = "bay";
    headline = `Hot-soak suppressed (${Math.round(liveJ1939.coolant_c ?? 105)} C, Neutral)`;
  } else if (maneuverPhase === "cooling_at_turnout") {
    statusKind = "bay";
    headline = `Cooling at Ghat Turnout (${Number(liveJ1939.coolant_c).toFixed(1)} C)`;
  } else if (maneuverPhase === "climbing_gear2" || maneuverPhase === "resumed_climb" || maneuverPhase === "approaching_turnout" || maneuverPhase === "driver_ack_pending") {
    statusKind = "bay";
    headline =
      maneuverPhase === "climbing_gear2"
        ? "Advisory active (Gear 2 <=11 km/h)"
        : maneuverPhase === "approaching_turnout"
          ? "Advisory active (Approaching Turnout)"
          : maneuverPhase === "driver_ack_pending"
            ? "Advisory sent (Sim cab ACK pending)"
            : "Resumed climb to Sakleshpur Bay";
    forecast = forwardIntegratePolicies({
      startKm: livePos.corridor_km,
      startCoolantC: liveJ1939.coolant_c ?? vState.lastValidCoolantC ?? 100,
      speedKmh: livePos.speed_kmh,
      gearNum: liveJ1939.gear_num ?? 3,
      ambientC: liveJ1939.ambient_c ?? 31.5,
      massEstKg: vState.massEstKg,
      uaScaleEst: vState.uaScaleEst,
      observedFanPct: liveJ1939.fan_pct ?? 78,
    });
  } else if ((liveJ1939.coolant_c ?? 0) >= 101 && Number(livePos.grade_pct) >= 4) {
    forecast = forwardIntegratePolicies({
      startKm: livePos.corridor_km,
      startCoolantC: liveJ1939.coolant_c,
      speedKmh: livePos.speed_kmh,
      gearNum: liveJ1939.gear_num ?? 3,
      ambientC: liveJ1939.ambient_c ?? 31.5,
      massEstKg: vState.massEstKg,
      uaScaleEst: vState.uaScaleEst,
      observedFanPct: liveJ1939.fan_pct ?? 78,
    });
    if (forecast.baseline_outcome !== "reaches_bay_below_limit") {
      vState.criticalLatched = true;
    }
    const mustStayCritical =
      vState.criticalLatched ||
      Number(liveJ1939.coolant_c) >= DERATE_LIMIT_C - SAFETY_MARGIN_C ||
      dm1RedLampOn;
    if (!mustStayCritical && forecast.baseline_outcome === "reaches_bay_below_limit") {
      statusKind = "bay";
      headline = "Reaches Sakleshpur below 110 C limit";
    } else {
      statusKind = "critical";
      vState.criticalLatched = true;
      if (forecast.recommended_option_id === "layby1") {
        headline = "Pull off at Ghat Turnout";
      } else if (forecast.recommended_option_id === "gear3") {
        headline = "Downshift Gear 2 to Sakleshpur";
      } else if (Number(liveJ1939.coolant_c) >= DERATE_LIMIT_C) {
        headline = "Derating now - no safe reach option, withhold dispatch";
      } else {
        headline = "No safe reach option - withhold dispatch";
      }
    }
  } else {
    statusKind = "bay";
    headline = "Climbing nominal";
  }

  const residualC = vState.residualCount > 0 ? Number(Math.sqrt(vState.residualSqSum / vState.residualCount).toFixed(2)) : null;
  const liveIds = isOutOfOrder ? vState.latestLiveIds : {
    event_id: norm.event_id,
    trace_id: norm.trace_id,
    seq: norm.seq,
    t_sim_ms: norm.t_sim_ms,
    t_click_ms: norm.t_click_ms || null,
    t_gate_ms: norm.t_gate_ms,
    raw_partition: norm.raw_partition,
    raw_offset: norm.raw_offset,
    norm_partition: kafkaMeta.partition,
    norm_offset: kafkaMeta.offset,
  };

  return {
    lateDlq: null,
    advisory: {
      schema_version: "reachline.advisory.v2",
      synthetic: true,
      run_id: vState.runId,
      event_id: liveIds.event_id,
      trace_id: liveIds.trace_id,
      seq: liveIds.seq,
      event_time_ms: vState.maxEventTimeMs,
      t_sim_ms: liveIds.t_sim_ms,
      t_click_ms: liveIds.t_click_ms || null,
      t_gate_ms: liveIds.t_gate_ms,
      t_reach_ms: nowMs,
      reach_latency_ms: vState.lastReachLatencyMs,
      pipeline_e2e_ms: vState.lastPipelineE2eMs,
      kafka_trace: {
        raw_partition: liveIds.raw_partition,
        raw_offset: liveIds.raw_offset,
        norm_partition: liveIds.norm_partition,
        norm_offset: liveIds.norm_offset,
      },
      vehicle_id: vid,
      plate: norm.plate,
      model: norm.model,
      driver_name: norm.driver_name,
      driver_phone: norm.driver_phone,
      corridor_km: livePos.corridor_km,
      chainage_label: liveEnrich?.chainage_label || `KM ${(245.4 - livePos.corridor_km).toFixed(1)}`,
      lateral_offset_m: livePos.lateral_offset_m || 0,
      speed_kmh: livePos.speed_kmh,
      gear_label: `${liveJ1939.gear} (${Number(liveJ1939.rpm || 0).toLocaleString("en-US")} rpm)`,
      grade_label: `+${Number(livePos.grade_pct).toFixed(1)}%`,
      coolant_c: liveJ1939.spn110_masked
        ? (vState.lastValidCoolantC !== null ? Number(vState.lastValidCoolantC.toFixed(1)) : null)
        : Number((liveJ1939.coolant_c ?? 0).toFixed(1)),
      last_valid_coolant_ms: vState.lastValidCoolantMs,
      oil_c: liveJ1939.oil_c,
      fuel_c: liveJ1939.fuel_c,
      fan_pct: liveJ1939.fan_pct,
      ambient_c: liveJ1939.ambient_c,
      spn110_masked: liveJ1939.spn110_masked,
      stale_seconds: vState.maskedStreakSec,
      status_kind: statusKind,
      advisory_locked: advisoryLocked,
      advisory_suppressed: isParked && vid === "4012",
      legacy_comparison: {
        legacy_alarm_tripped: legacyAlarmTripped,
        legacy_reported_c: naiveCoolantC,
      },
      observer_state: {
        ua_scale_est: Number(vState.uaScaleEst.toFixed(3)),
        mass_est_t: Number((vState.massEstKg / 1000).toFixed(1)),
        mass_is_prior: vState.massUpdateCount < 5,
        residual_c: residualC,
        rmse_c: residualC ?? 0,
        reordered_frames: vState.reorderedCount,
        recovered_burst_frames: vState.recoveredBurstCount,
      },
      maneuver_phase: maneuverPhase,
      approved_work_order_id: liveMeta.approved_work_order_id || null,
      approved_option: liveMeta.approved_option || null,
      lock_reason: advisoryLocked
        ? `SPN 110 = 0xFE masked for ${vState.maskedStreakSec}s (>= ${LOCK_SLA_SECONDS}s SLA)`
        : liveJ1939.spn110_masked
          ? `SPN 110 invalid (${vState.maskedStreakSec}s); dispatch inhibited fail-closed`
          : null,
      headline,
      forecast,
      history_samples: vState.historyWindow.slice(-61),
      j1939: liveJ1939,
      signal_quality: liveQuality,
      gate_metrics: liveGateMetrics,
    },
  };
}
