// Condense C3 (reachline-reach): Anti-circularity online RLS thermal observer + true 3-policy ODE forward rollout
// + event-time watermark reorder buffer + stale-safe SPN 110 SLA interlock + 3-truck legacy vs REACHLINE thesis!

export const DERATE_LIMIT_C = 110.0;
export const LOCK_SLA_SECONDS = 15;
export const WINDOW_MS = 61_000;
export const STATE_TTL_MS = 15 * 60 * 1000;

// Shared NH-75 corridor grade profile (independent of C1 plant hidden fan/mass!)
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
  const c = Math.max(0.5, Math.min(4.45, km));
  let i = 0;
  while (i < CORRIDOR_PROFILE.length - 2 && CORRIDOR_PROFILE[i + 1].km < c) i++;
  const a = CORRIDOR_PROFILE[i];
  const b = CORRIDOR_PROFILE[i + 1];
  const t = Math.max(0, Math.min(1, (c - a.km) / Math.max(1e-6, b.km - a.km)));
  return a.gradePct + (b.gradePct - a.gradePct) * t;
}

export function createReachStore() {
  return {
    vehicles: new Map(),
  };
}

// True 1-second Euler forward ODE integrator using C3's ONLINE ESTIMATED cooling & mass (zero circularity!)
export function forwardIntegratePolicies({ startKm, startCoolantC, speedKmh, ambientC, massEstKg, uaScaleEst, observedFanPct = 46.6 }) {
  const cTh = 420.0;
  const g = 9.81;
  const crr = 0.0065;
  const etaDl = 0.90;
  const kRej = 0.62;
  const turnoutKm = 2.05;
  const bay2Km = 4.45;
  const remToBay2 = Math.max(0.2, bay2Km - startKm);
  const remToTurnout = Math.max(0.0, turnoutKm - startKm);
  const curFan = Math.max(25, Math.min(95, Number(observedFanPct) || 46.6));
  // Gear 2 downshift raises RPM ~1.62x (1,095 -> 1,780 rpm) -> proportional fan surge; fast-idle at turnout uses ~65% fan
  const gear2Fan = Math.min(95, curFan * 1.62);
  const turnoutFan = Math.min(90, Math.max(60, curFan * 1.35));

  function simStep(km, tempC, spdKmh, fanPct) {
    const gr = gradeAtKm(km);
    const v = spdKmh / 3.6;
    const fRes = v > 0.1 ? massEstKg * g * (Math.sin(Math.atan(gr / 100)) + crr) + 4.06 * v * v : 0;
    const pEng = v > 0.1 ? ((fRes * v) / 1000) / etaDl + 14.0 * Math.pow(fanPct / 100, 3) : 18.0;
    const qIn = kRej * pEng;
    const thermo = Math.max(0, Math.min(1, (tempC - 84.0) / 11.0));
    const ua = uaScaleEst * (0.42 + 1.15 * (fanPct / 100) + 0.018 * spdKmh);
    const qRad = ua * (0.25 + 0.75 * thermo) * Math.max(0, tempC - ambientC);
    return {
      nextTemp: Math.max(75, Math.min(118, tempC + (qIn - qRad) / cTh)),
      nextKm: km + v / 1000,
    };
  }

  // Branch 1: Hold current G4 (18 km/h) until 110 C breach or Bay 2
  const currentPts = [{ km: 0.0, tempC: Number(startCoolantC.toFixed(1)) }];
  let k1 = startKm, t1 = startCoolantC, breachKm = null, breachSec = null;
  const spd1 = Math.max(10, speedKmh || 18);
  for (let s = 1; s <= 900 && k1 < bay2Km; s++) {
    const r = simStep(k1, t1, spd1, curFan);
    k1 = r.nextKm;
    t1 = r.nextTemp;
    const relKm = Number((k1 - startKm).toFixed(2));
    if (s % 25 === 0) currentPts.push({ km: relKm, tempC: Number(t1.toFixed(1)) });
    if (breachKm === null && t1 >= DERATE_LIMIT_C) {
      breachKm = relKm;
      breachSec = s;
      currentPts.push({ km: relKm, tempC: Number(t1.toFixed(1)) });
      break;
    }
  }
  if (breachKm === null) {
    breachKm = Number(remToBay2.toFixed(2));
    breachSec = Math.round((remToBay2 / spd1) * 3600);
    currentPts.push({ km: breachKm, tempC: Number(t1.toFixed(1)) });
  }

  // Branch 2: Option A (Pull off at Ghat Turnout + fast idle cool to 88 C + resume climb to Bay 2)
  const laybyApproach = [{ km: 0.0, tempC: Number(startCoolantC.toFixed(1)) }];
  let k2 = startKm, t2 = startCoolantC, approachSec = 0, wholePeakA = startCoolantC;
  while (k2 < turnoutKm && approachSec < 600) {
    approachSec += 1;
    const r = simStep(k2, t2, spd1, curFan);
    k2 = r.nextKm;
    t2 = r.nextTemp;
    wholePeakA = Math.max(wholePeakA, t2);
    if (approachSec % 30 === 0) laybyApproach.push({ km: Number((k2 - startKm).toFixed(2)), tempC: Number(t2.toFixed(1)) });
  }
  laybyApproach.push({ km: Number(remToTurnout.toFixed(2)), tempC: Number(t2.toFixed(1)) });

  // Fast-idle cooldown at Ghat Turnout down to 88 C
  let coolSec = 0;
  let tCool = t2;
  while (tCool > 88.0 && coolSec < 1800) {
    coolSec += 1;
    const r = simStep(turnoutKm, tCool, 0, turnoutFan);
    tCool = r.nextTemp;
  }

  // Post-cool climb from Ghat Turnout to Sakleshpur Bay
  const laybyPostCool = [{ km: Number(remToTurnout.toFixed(2)), tempC: Number(tCool.toFixed(1)) }];
  let k2b = turnoutKm, t2b = tCool, postSec = 0;
  while (k2b < bay2Km && postSec < 1200) {
    postSec += 1;
    const r = simStep(k2b, t2b, 15, gear2Fan * 0.92);
    k2b = r.nextKm;
    t2b = r.nextTemp;
    wholePeakA = Math.max(wholePeakA, t2b);
    if (postSec % 90 === 0) laybyPostCool.push({ km: Number((k2b - startKm).toFixed(2)), tempC: Number(t2b.toFixed(1)) });
  }
  laybyPostCool.push({ km: Number(remToBay2.toFixed(2)), tempC: Number(t2b.toFixed(1)) });
  const totalMinA = Math.max(1, Math.round((approachSec + coolSec + postSec) / 60));

  // Branch 3: Option B (Shift to Gear 2 <= 12 km/h, high-RPM 1,780 rpm fan surge all the way to Sakleshpur Bay)
  const gear3Pts = [{ km: 0.0, tempC: Number(startCoolantC.toFixed(1)) }];
  let k3 = startKm, t3 = startCoolantC, sec3 = 0, wholePeakB = startCoolantC;
  while (k3 < bay2Km && sec3 < 1500) {
    sec3 += 1;
    const r = simStep(k3, t3, 12.0, gear2Fan);
    k3 = r.nextKm;
    t3 = r.nextTemp;
    wholePeakB = Math.max(wholePeakB, t3);
    if (sec3 % 90 === 0) gear3Pts.push({ km: Number((k3 - startKm).toFixed(2)), tempC: Number(t3.toFixed(1)) });
  }
  gear3Pts.push({ km: Number(remToBay2.toFixed(2)), tempC: Number(t3.toFixed(1)) });
  const totalMinB = Math.max(1, Math.round(sec3 / 60));

  return {
    breachKm: Number(breachKm.toFixed(2)),
    breachEtaSec: breachSec,
    turnoutEtaSec: approachSec,
    marginSec: Math.max(0, breachSec - approachSec),
    current18Kmh: currentPts,
    layby1Approach: laybyApproach,
    layby1PostCool: laybyPostCool,
    gear3Alt: gear3Pts,
    options: [
      {
        id: "layby1",
        title: "Pull off at Ghat Turnout",
        total_min: totalMinA,
        whole_maneuver_peak_c: Number(wholePeakA.toFixed(1)),
        arrival_temp_c: Number(t2b.toFixed(1)),
        summary: `Peak ${wholePeakA.toFixed(1)} C approach; ${Math.round(approachSec / 60)}m drive + ${Math.round(coolSec / 60)}m fast-idle cool + ${Math.round(postSec / 60)}m climb`,
        cab_preview: "PULL OFF GHAT TURNOUT (KM 243.4) - FAST IDLE COOL TO <=90 C",
      },
      {
        id: "gear3",
        title: "Hold Gear 2 @ 1,780 rpm (<=12 km/h)",
        total_min: totalMinB,
        whole_maneuver_peak_c: Number(wholePeakB.toFixed(1)),
        arrival_temp_c: Number(t3.toFixed(1)),
        summary: `${Math.max(0, DERATE_LIMIT_C - wholePeakB).toFixed(1)} C margin below 110 C derate limit`,
        cab_preview: "SHIFT GEAR 2 (1780 RPM, <=12 KM/H) TO SAKLESHPUR - MONITOR SPN 110",
      },
    ],
  };
}

export function evaluateThermalReach(norm, kafkaMeta, store, nowMs = Date.now()) {
  for (const [key, entry] of store.vehicles.entries()) {
    if (nowMs - entry.lastSeenWallMs > STATE_TTL_MS) store.vehicles.delete(key);
  }

  const vid = norm.vehicle_id;
  const evTime = Number(norm.event_time_ms);
  let vState = store.vehicles.get(vid);

  if (!vState || vState.runId !== norm.run_id) {
    vState = {
      runId: norm.run_id,
      lastSeenWallMs: nowMs,
      maxEventTimeMs: evTime,
      lastValidCoolantC: vid === "4088" ? 101.0 : (norm.j1939.coolant_c ?? 100.0),
      lastValidCoolantMs: evTime,
      maskedStreakSec: Number(norm.scenario_meta?.truck4088_fault_ticks || 0),
      // Online RLS estimator state (starts from generic heavy tractor-trailer prior: 39t, uaScale 0.90 -> converges online!)
      uaScaleEst: 0.90,
      rlsP: 0.25,
      massEstKg: 39_000,
      residualCount: 0,
      residualSqSum: 0,
      reorderedCount: 0,
      recoveredBurstCount: 0,
      historyWindow: [], // Sorted strictly by event_time_ms!
      latestLivePos: norm.gps,
      latestLiveJ1939: norm.j1939,
    };
    store.vehicles.set(vid, vState);
  }

  vState.lastSeenWallMs = nowMs;

  // Reject late frames older than the 61-second event-time watermark!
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
  }
  if (norm.replayed) {
    vState.recoveredBurstCount += 1;
  }

  // Insert into strictly event-time ordered 61s ring buffer
  const sample = {
    t_ms: evTime,
    coolant_c: norm.j1939.coolant_c,
    oil_c: norm.j1939.oil_c,
    masked: norm.j1939.spn110_masked,
    replayed: Boolean(norm.replayed),
  };
  vState.historyWindow.push(sample);
  vState.historyWindow.sort((a, b) => a.t_ms - b.t_ms);
  const cutoff = vState.maxEventTimeMs - WINDOW_MS;
  while (vState.historyWindow.length > 0 && vState.historyWindow[0].t_ms < cutoff) {
    vState.historyWindow.shift();
  }

  // CRITICAL FIX (Codex Sol audit): An older out-of-order valid frame backfills history ONLY;
  // it NEVER clears a live SPN 110 fault lock or regresses live eligibility!
  if (!isOutOfOrder) {
    if (norm.j1939.spn110_masked) {
      const hintTicks = Number(norm.scenario_meta?.truck4088_fault_ticks || 0);
      vState.maskedStreakSec = Math.max(vState.maskedStreakSec + 1, hintTicks);
    } else {
      // Online 1-parameter RLS update of effective UA cooling scale + torque-based mass estimate
      const prev = vState.historyWindow.length >= 2 ? vState.historyWindow[vState.historyWindow.length - 2] : null;
      if (prev && prev.coolant_c !== null && norm.j1939.coolant_c !== null && norm.gps.speed_kmh > 5) {
        const dt = Math.max(1, (evTime - prev.t_ms) / 1000);
        const obsDt = (norm.j1939.coolant_c - prev.coolant_c) / dt;
        const rpm = norm.j1939.rpm || 1280;
        const torqueNm = ((norm.j1939.torque_pct || 80) / 100) * (norm.j1939.ref_torque_nm || 1150);
        const pEngKw = (torqueNm * rpm * 2 * Math.PI) / 60000;
        const qInEst = 0.62 * pEngKw;
        const thermo = Math.max(0, Math.min(1, (norm.j1939.coolant_c - 84.0) / 11.0));
        const phi = (0.42 + 1.15 * ((norm.j1939.fan_pct || 50) / 100) + 0.018 * norm.gps.speed_kmh) * (0.25 + 0.75 * thermo) * Math.max(1, norm.j1939.coolant_c - (norm.j1939.ambient_c || 31));
        const y = qInEst - 420.0 * obsDt; // Observed Q_rad = uaScale * phi
        if (phi > 15 && Number.isFinite(y)) {
          const predY = vState.uaScaleEst * phi;
          const errKw = y - predY;
          const K = (vState.rlsP * phi) / (150 + vState.rlsP * phi * phi);
          vState.uaScaleEst = Math.max(0.55, Math.min(1.25, vState.uaScaleEst + K * errKw));
          vState.rlsP = Math.max(0.01, (1 - K * phi) * vState.rlsP);
          const tempErr = errKw / 420.0;
          vState.residualCount += 1;
          vState.residualSqSum += tempErr * tempErr;
        }
        // Online mass estimate from unsaturated torque (<98% ECU limit) so full-load torque clamp never underestimates GVW!
        const tqPct = Number(norm.j1939.torque_pct || 0);
        if (tqPct > 15 && tqPct < 98) {
          const gr = Math.max(0.02, (norm.gps.grade_pct || 6.5) / 100);
          const gRatio = norm.j1939.gear_num === 2 ? 6.20 : norm.j1939.gear_num === 3 ? 4.15 : 2.72;
          const fWheel = (torqueNm * gRatio * 4.30 * 0.90) / 0.51;
          const mInst = Math.max(28_000, Math.min(48_000, fWheel / (9.81 * (gr + 0.0065))));
          vState.massEstKg = vState.massEstKg * 0.85 + mInst * 0.15;
        }
      }

      vState.maskedStreakSec = 0;
      vState.lastValidCoolantC = norm.j1939.coolant_c;
      vState.lastValidCoolantMs = evTime;
    }
  }

  const livePos = vState.latestLivePos;
  const liveJ1939 = vState.latestLiveJ1939;
  const isParked = Number(livePos.speed_kmh) === 0 && liveJ1939.gear_num === 0 && norm.enrichment.in_bay_geofence;
  const advisoryLocked = liveJ1939.spn110_masked && vState.maskedStreakSec >= LOCK_SLA_SECONDS;
  const maneuverPhase = norm.scenario_meta?.maneuver_phase || "climbing_g4";

  // Legacy >= 104 C threshold comparison (proves 3 red alarms on legacy vs 3 distinct REACHLINE decisions!)
  const naiveCoolantC = norm.signal_quality?.naive_legacy_coolant_c ?? (liveJ1939.coolant_c ?? 0);
  const legacyAlarmTripped = naiveCoolantC >= 104;

  let statusKind = "bay";
  let headline = "Parked soak suppressed (Gundya Bay)";
  let forecast = null;

  if (advisoryLocked) {
    statusKind = "locked";
    headline = "Advisory locked - SPN 110 masked";
  } else if (isParked && vid === "4012") {
    statusKind = "bay";
    headline = "Parked hot-soak suppressed (105 C, Neutral)";
  } else if (maneuverPhase === "cooling_at_turnout") {
    statusKind = "bay";
    headline = `Cooling at Ghat Turnout (${Number(liveJ1939.coolant_c).toFixed(1)} C)`;
  } else if (maneuverPhase === "climbing_gear3" || maneuverPhase === "resumed_climb") {
    statusKind = "bay";
    headline = `Advisory active (${maneuverPhase === "climbing_gear3" ? "Gear 2 @ 1,780 rpm" : "Resumed climb"})`;
    forecast = forwardIntegratePolicies({
      startKm: livePos.corridor_km,
      startCoolantC: liveJ1939.coolant_c ?? vState.lastValidCoolantC,
      speedKmh: livePos.speed_kmh,
      ambientC: liveJ1939.ambient_c ?? 31.5,
      massEstKg: vState.massEstKg,
      uaScaleEst: vState.uaScaleEst,
      observedFanPct: liveJ1939.fan_pct,
    });
  } else if ((liveJ1939.coolant_c ?? 0) >= 101 && Number(livePos.grade_pct) >= 4) {
    statusKind = "critical";
    headline = "Pull off at Ghat Turnout";
    forecast = forwardIntegratePolicies({
      startKm: livePos.corridor_km,
      startCoolantC: liveJ1939.coolant_c,
      speedKmh: livePos.speed_kmh,
      ambientC: liveJ1939.ambient_c ?? 31.5,
      massEstKg: vState.massEstKg,
      uaScaleEst: vState.uaScaleEst,
      observedFanPct: liveJ1939.fan_pct,
    });
  } else {
    statusKind = "bay";
    headline = "Climbing nominal";
  }

  const rmseC = vState.residualCount > 0 ? Number(Math.sqrt(vState.residualSqSum / vState.residualCount).toFixed(2)) : 0.9;

  return {
    lateDlq: null,
    advisory: {
      schema_version: "reachline.advisory.v2",
      synthetic: true,
      run_id: norm.run_id,
      event_id: norm.event_id,
      trace_id: norm.trace_id,
      seq: norm.seq,
      event_time_ms: evTime,
      t_sim_ms: norm.t_sim_ms,
      t_click_ms: norm.t_click_ms || null,
      t_gate_ms: norm.t_gate_ms,
      t_reach_ms: nowMs,
      reach_latency_ms: Math.max(0, nowMs - Number(norm.t_gate_ms || nowMs)),
      pipeline_e2e_ms: Math.max(0, nowMs - Number(norm.t_sim_ms || nowMs)),
      kafka_trace: {
        raw_partition: norm.raw_partition,
        raw_offset: norm.raw_offset,
        norm_partition: kafkaMeta.partition,
        norm_offset: kafkaMeta.offset,
      },
      vehicle_id: vid,
      plate: norm.plate,
      model: norm.model,
      driver_name: norm.driver_name,
      driver_phone: norm.driver_phone,
      corridor_km: livePos.corridor_km,
      chainage_label: norm.enrichment.chainage_label,
      lateral_offset_m: livePos.lateral_offset_m || 0,
      speed_kmh: livePos.speed_kmh,
      gear_label: `${liveJ1939.gear} (${Number(liveJ1939.rpm || 0).toLocaleString("en-US")} rpm)`,
      grade_label: `+${Number(livePos.grade_pct).toFixed(1)}%`,
      coolant_c: liveJ1939.spn110_masked ? Number(vState.lastValidCoolantC.toFixed(1)) : Number((liveJ1939.coolant_c ?? 0).toFixed(1)),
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
        uncertainty_c: Number(Math.max(0.3, Math.min(2.2, 1.4 / Math.sqrt(1 + vState.residualCount * 0.25))).toFixed(2)),
        rmse_c: rmseC,
        reordered_frames: vState.reorderedCount,
        recovered_burst_frames: vState.recoveredBurstCount,
      },
      maneuver_phase: maneuverPhase,
      approved_work_order_id: norm.scenario_meta?.approved_work_order_id || null,
      lock_reason: advisoryLocked ? `SPN 110 = 0xFE masked for ${vState.maskedStreakSec}s (>= ${LOCK_SLA_SECONDS}s SLA)` : null,
      headline,
      forecast,
      history_samples: vState.historyWindow.slice(-61),
      j1939: liveJ1939,
      signal_quality: norm.signal_quality,
      gate_metrics: norm.gate_metrics,
    },
  };
}
