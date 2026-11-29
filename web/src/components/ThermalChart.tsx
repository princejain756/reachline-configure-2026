"use client";

import React from "react";
import {
  CORRIDOR_GRADE_ZONES,
  FORECAST_4109,
  HISTORY_4088,
  Option4109Id,
  VehicleId,
  formatIstMs,
} from "@/lib/previewFixtures";
import { LiveForecastData, LiveHistorySample } from "@/lib/liveBridge";

interface ThermalChartProps {
  vehicleId: VehicleId;
  selectedOption4109: Option4109Id;
  truck4088Reconnected: boolean;
  onHoverKm: (km: number | null) => void;
  liveForecast?: LiveForecastData | null;
  liveHistorySamples?: LiveHistorySample[] | null;
  staleSeconds4088?: number;
  oilC4088?: number | null;
  coolantC4088?: number | null;
  coolantC4012?: number | null;
  speedKmh4109?: number;
  corridorKm4109?: number;
  hasStreamData?: boolean;
  recordedActive?: boolean;
  optAEligible?: boolean;
  optBEligible?: boolean;
}

export function ThermalChart({
  vehicleId,
  selectedOption4109,
  truck4088Reconnected,
  onHoverKm,
  liveForecast,
  liveHistorySamples,
  staleSeconds4088 = 0,
  oilC4088 = 112,
  coolantC4088 = null,
  coolantC4012 = 105,
  speedKmh4109 = 15,
  corridorKm4109 = 1.45,
  hasStreamData = false,
  recordedActive = false,
  optAEligible = true,
  optBEligible = true,
}: ThermalChartProps) {
  if (vehicleId === "4109") {
    return (
      <ForecastChart4109
        selectedOption={selectedOption4109}
        onHoverKm={onHoverKm}
        liveForecast={liveForecast}
        speedKmh={speedKmh4109}
        corridorKm={corridorKm4109}
        hasStreamData={hasStreamData}
        optAEligible={optAEligible}
        optBEligible={optBEligible}
      />
    );
  }
  if (vehicleId === "4088") {
    return (
      <HistoryChart4088
        reconnected={truck4088Reconnected}
        staleSeconds={staleSeconds4088}
        oilC={oilC4088}
        lastValidCoolantC={coolantC4088}
        samples={liveHistorySamples}
        hasStreamData={hasStreamData}
        recordedActive={recordedActive}
      />
    );
  }
  return (
    <SoakChart4012
      coolantC={coolantC4012}
      samples={liveHistorySamples}
      hasStreamData={hasStreamData}
      recordedActive={recordedActive}
    />
  );
}

function ForecastChart4109({
  selectedOption,
  onHoverKm,
  liveForecast,
  speedKmh,
  corridorKm,
  hasStreamData,
  optAEligible,
  optBEligible,
}: {
  selectedOption: Option4109Id;
  onHoverKm: (km: number | null) => void;
  liveForecast?: LiveForecastData | null;
  speedKmh: number;
  corridorKm: number;
  hasStreamData: boolean;
  optAEligible: boolean;
  optBEligible: boolean;
}) {
  if (hasStreamData && !liveForecast) {
    return (
      <div className="w-full h-[138px] rounded-[10px] border border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-center px-4 text-center text-[11px] text-[#475569]">
        Active climb forecast unavailable (awaiting Condense C3 climb advisory)
      </div>
    );
  }

  const activeForecast = liveForecast ?? FORECAST_4109;
  const W = 338;
  const H = 138;
  const padL = 34;
  const padR = 8;
  const padT = 22;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minTemp = 82;
  const maxTemp = 114;
  const rawDestKm = activeForecast.destDistKm ?? 3.0;
  const maxKm = Math.max(0.6, rawDestKm);
  const turnoutDist = activeForecast.turnoutPassed ? null : (activeForecast.turnoutDistKm ?? 0.6);

  const xOf = (km: number) => padL + (Math.min(maxKm, Math.max(0, km)) / maxKm) * plotW;
  const yOf = (t: number) =>
    padT + ((maxTemp - Math.min(maxTemp, Math.max(minTemp, t))) / (maxTemp - minTemp)) * plotH;

  const toPath = (pts: { km: number; tempC: number }[]) =>
    pts
      .map(
        (p, idx) =>
          `${idx === 0 ? "M" : "L"} ${xOf(p.km).toFixed(1)} ${yOf(p.tempC).toFixed(1)}`
      )
      .join(" ");

  const currentPts = activeForecast.current18Kmh?.length ? activeForecast.current18Kmh : [];
  if (currentPts.length === 0) {
    return (
      <div className="w-full h-[138px] rounded-[10px] border border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-center px-4 text-center text-[11px] text-[#475569]">
        Forecast trajectory unavailable
      </div>
    );
  }
  const gearPts = activeForecast.gear3Alt?.length ? activeForecast.gear3Alt : [];
  const approachPts = activeForecast.layby1Approach ?? [];
  const postCoolPts = activeForecast.layby1PostCool ?? [];

  const isLaybyPrimary = selectedOption === "layby1" && !activeForecast.turnoutPassed && postCoolPts.length > 0;
  const selectedPrimaryEligible = isLaybyPrimary ? optAEligible : optBEligible;
  const primaryStroke = selectedPrimaryEligible ? "#0D9488" : "#64748B";
  const primaryText = selectedPrimaryEligible ? "#0F766E" : "#475569";
  const primaryDash = selectedPrimaryEligible ? undefined : "5 3";
  const startTempC = currentPts[0].tempC;
  const laybyTop = approachPts[approachPts.length - 1];
  const laybyCool = postCoolPts[0];
  const laybyFinal = postCoolPts[postCoolPts.length - 1];
  const breachEnd = currentPts[currentPts.length - 1];
  const hasBreach = activeForecast.breachKm !== null && activeForecast.breachEtaSec !== null;
  const gear3End = gearPts.length > 0 ? gearPts[gearPts.length - 1] : null;
  const gearOptMeta = liveForecast?.options?.find((o) => o.id === "gear3");
  const gear2Peak =
    gearOptMeta?.whole_maneuver_peak_c ??
    (gearPts.length > 0 ? gearPts.reduce((m, p) => Math.max(m, p.tempC), gearPts[0].tempC) : null);
  const yLimit110 = yOf(110);
  const breachLabelLeft = breachEnd.km > maxKm * 0.55;
  const breachNearStart = breachEnd.km < maxKm * 0.18;
  const breachLabelX = breachLabelLeft
    ? xOf(breachEnd.km) - 7
    : breachNearStart
      ? xOf(0) + 54
      : xOf(breachEnd.km) + 6;
  const breachLabelY =
    breachEnd.tempC >= 108.5
      ? Math.max(padT + 4, yLimit110 - 6)
      : Math.max(padT + 8, Math.min(H - padB - 20, yOf(breachEnd.tempC) - 6));
  const coolMinStr = activeForecast.cooldownSec != null ? `${(activeForecast.cooldownSec / 60).toFixed(1)}m` : "fast-idle";

  const gradeEndKm = 4.45;
  const gradeStartKm = Math.max(0.5, Math.min(gradeEndKm - 0.05, corridorKm));
  const gradeSpanKm = Math.max(0.05, gradeEndKm - gradeStartKm);
  const clippedGrades = CORRIDOR_GRADE_ZONES.map((z) => {
    const s = Math.max(z.startKm, gradeStartKm);
    const e = Math.min(z.endKm, gradeEndKm);
    if (e <= s) return null;
    return {
      key: `${z.startKm}-${z.endKm}`,
      widthPct: ((e - s) / gradeSpanKm) * 100,
      label: z.label,
      tone: z.tone,
    };
  }).filter((seg): seg is NonNullable<typeof seg> => seg !== null);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    if (relX < padL || relX > W - padR) {
      onHoverKm(null);
      return;
    }
    const km = ((relX - padL) / plotW) * maxKm;
    onHoverKm(Math.max(0, Math.min(maxKm, km)));
  };

  return (
    <div className="w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto block select-none overflow-visible"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => onHoverKm(null)}
        role="img"
        aria-label="Coolant temperature forecast in degrees Celsius to Sakleshpur Bay"
      >
        <text
          x={padL}
          y={10}
          textAnchor="start"
          fontSize="9.5"
          fontWeight={600}
          fill="#334155"
        >
          Coolant (°C)
        </text>
        <text
          x={W - padR}
          y={10}
          textAnchor="end"
          fontSize="9.5"
          fontWeight={600}
          fill="#B91C1C"
        >
          110 °C limit (scenario)
        </text>

        <rect
          x={padL}
          y={yOf(90)}
          width={plotW}
          height={yOf(82) - yOf(90)}
          fill="#ECFDF5"
          rx={2}
        />

        {[90, 110].map((t) => {
          const y = yOf(t);
          const isLimit = t === 110;
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke={isLimit ? "#DC2626" : "#BCE3D9"}
                strokeWidth={isLimit ? 1.2 : 1}
                strokeDasharray={isLimit ? "4 3" : undefined}
                opacity={isLimit ? 0.82 : 1}
              />
              <text
                x={padL - 5}
                y={y + 3.5}
                textAnchor="end"
                className="font-mono-tech"
                fontSize="9.5"
                fill={isLimit ? "#B91C1C" : "#334155"}
                fontWeight={isLimit ? 600 : 500}
              >
                {t}°
              </text>
            </g>
          );
        })}

        <line x1={padL} y1={padT} x2={padL} y2={H - padB} stroke="#CBD5E1" strokeWidth={1} />
        <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} stroke="#CBD5E1" strokeWidth={1} />

        {/* Ghosted alternative curve */}
        {isLaybyPrimary ? (
          gearPts.length > 0 && gear3End && gear2Peak !== null ? (
            <>
              <path
                d={toPath(gearPts)}
                fill="none"
                stroke="#64748B"
                strokeWidth={1.5}
                strokeDasharray="3.5 3"
                strokeLinecap="round"
              />
              <circle cx={xOf(gear3End.km)} cy={yOf(gear3End.tempC)} r={2.5} fill="#64748B" />
              <text
                x={xOf(maxKm * 0.72)}
                y={Math.max(yLimit110 + 13, yOf(Math.min(107, gear2Peak)) - 4)}
                textAnchor="middle"
                fontSize="9"
                fill="#334155"
                fontWeight={500}
                paintOrder="stroke"
                stroke="#FFFFFF"
                strokeWidth={3.5}
                strokeLinejoin="round"
              >
                Gear 2 ({gear2Peak.toFixed(1)} °C peak)
              </text>
            </>
          ) : null
        ) : (
          laybyTop &&
          laybyCool &&
          postCoolPts.length > 0 && (
            <>
              <line
                x1={xOf(laybyTop.km)}
                y1={yOf(laybyTop.tempC)}
                x2={xOf(laybyCool.km)}
                y2={yOf(laybyCool.tempC)}
                stroke="#94A3B8"
                strokeWidth={1.2}
                strokeDasharray="2 2"
              />
              <path
                d={toPath(postCoolPts)}
                fill="none"
                stroke="#94A3B8"
                strokeWidth={1.35}
                strokeDasharray="3 3"
              />
            </>
          )
        )}

        {/* Current climbing trajectory */}
        <path
          d={toPath(currentPts)}
          fill="none"
          stroke={hasBreach ? "#DC2626" : "#64748B"}
          strokeWidth={2}
          strokeLinecap="round"
        />
        {hasBreach ? (
          <>
            <circle
              cx={xOf(breachEnd.km)}
              cy={yOf(breachEnd.tempC)}
              r={3.5}
              fill="#DC2626"
              stroke="#FFFFFF"
              strokeWidth={1.3}
            />
            <text
              x={breachLabelX}
              y={breachLabelY}
              textAnchor={breachLabelLeft ? "end" : "start"}
              fontSize="9.5"
              fontWeight={600}
              fill="#B91C1C"
              paintOrder="stroke"
              stroke="#FFFFFF"
              strokeWidth={3.5}
              strokeLinejoin="round"
            >
              {Math.round(speedKmh)} km/h ({breachEnd.km.toFixed(2)} km)
            </text>
          </>
        ) : (
          <text
            x={W - padR - 2}
            y={yOf(110) - 6}
            textAnchor="end"
            fontSize="9"
            fontWeight={600}
            fill="#0F766E"
          >
            Hold stays below 110 °C
          </text>
        )}

        {/* Primary Selected Dispatch Option (emerald-teal if eligible, muted slate dashed if ineligible) */}
        {isLaybyPrimary && laybyTop && laybyCool && laybyFinal ? (
          <>
            <path
              d={toPath(approachPts)}
              fill="none"
              stroke={primaryStroke}
              strokeWidth={2.8}
              strokeDasharray={primaryDash}
              strokeLinecap="round"
            />
            <line
              x1={xOf(laybyTop.km)}
              y1={yOf(laybyTop.tempC) + 3.5}
              x2={xOf(laybyCool.km)}
              y2={yOf(laybyCool.tempC) - 3.5}
              stroke={primaryStroke}
              strokeWidth={1.7}
              strokeDasharray="2.5 2"
            />
            <path
              d={toPath(postCoolPts)}
              fill="none"
              stroke={primaryStroke}
              strokeWidth={2.2}
              strokeDasharray="5 2.5"
              strokeLinecap="round"
            />
            <circle cx={xOf(laybyTop.km)} cy={yOf(laybyTop.tempC)} r={3.4} fill="#FFFFFF" stroke={primaryStroke} strokeWidth={2} />
            <circle cx={xOf(laybyCool.km)} cy={yOf(laybyCool.tempC)} r={3.6} fill={primaryStroke} stroke="#FFFFFF" strokeWidth={1.2} />
            <circle cx={xOf(laybyFinal.km)} cy={yOf(laybyFinal.tempC)} r={3.6} fill={primaryStroke} stroke="#FFFFFF" strokeWidth={1.2} />
            <text
              x={padL + 6}
              y={yOf(84.2)}
              fontSize="8.8"
              fontWeight={600}
              fill={primaryText}
            >
              {coolMinStr} fast-idle → 90 °C
            </text>
            <text
              x={xOf(maxKm) - 2}
              y={Math.max(padT + 22, yOf(laybyFinal.tempC) - 7)}
              textAnchor="end"
              fontSize="9"
              fontWeight={600}
              fill={primaryText}
            >
              {Math.round(laybyFinal.tempC)} °C at Sakleshpur
            </text>
          </>
        ) : gearPts.length > 0 && gear3End && gear2Peak !== null ? (
          <>
            <path
              d={toPath(gearPts)}
              fill="none"
              stroke={primaryStroke}
              strokeWidth={2.6}
              strokeDasharray={primaryDash}
              strokeLinecap="round"
            />
            <circle cx={xOf(gear3End.km)} cy={yOf(gear3End.tempC)} r={3.8} fill={primaryStroke} stroke="#FFFFFF" strokeWidth={1.3} />
            <text
              x={xOf(maxKm) - 2}
              y={Math.max(yLimit110 + 13, Math.min(yLimit110 + 17, yOf(gear2Peak) + 10))}
              textAnchor="end"
              fontSize="9.2"
              fontWeight={600}
              fill={primaryText}
              paintOrder="stroke"
              stroke="#FFFFFF"
              strokeWidth={3.5}
              strokeLinejoin="round"
            >
              Gear 2 peak {gear2Peak.toFixed(1)} °C → {Math.round(gear3End.tempC)} °C
            </text>
          </>
        ) : (
          <text
            x={xOf(maxKm) - 2}
            y={padT + 22}
            textAnchor="end"
            fontSize="9"
            fontWeight={600}
            fill="#475569"
          >
            Gear 2 trajectory unavailable
          </text>
        )}

        {/* Start node */}
        <circle cx={xOf(0)} cy={yOf(startTempC)} r={3.8} fill="#0F172A" stroke="#FFFFFF" strokeWidth={1.4} />
        <text
          x={xOf(0) + 5}
          y={
            startTempC >= 109.0
              ? Math.max(padT + 4, yLimit110 - 6)
              : Math.min(H - padB - 14, yOf(startTempC) + 14)
          }
          className="font-mono-tech"
          fontSize="9.5"
          fontWeight={600}
          fill="#0F172A"
          paintOrder="stroke"
          stroke="#FFFFFF"
          strokeWidth={3.5}
          strokeLinejoin="round"
        >
          {startTempC.toFixed(1)} °C
        </text>

        {/* Dynamic X-axis labels */}
        {!(turnoutDist !== null && turnoutDist > 0.05 && turnoutDist < 0.65) && (
          <text x={xOf(0)} y={H - 4} textAnchor="start" className="font-mono-tech" fontSize="9.5" fill="#334155">
            0.0
          </text>
        )}
        {turnoutDist !== null && turnoutDist > 0.05 && turnoutDist < maxKm - 0.35 && (
          <text
            x={turnoutDist < 0.65 ? padL : xOf(turnoutDist)}
            y={H - 4}
            textAnchor={turnoutDist < 0.65 ? "start" : "middle"}
            fontSize="9.5"
            fontWeight={isLaybyPrimary ? 600 : 500}
            fill={isLaybyPrimary ? "#0F766E" : "#334155"}
          >
            Turnout {turnoutDist.toFixed(2)} km
          </text>
        )}
        <text
          x={xOf(maxKm)}
          y={H - 4}
          textAnchor="end"
          fontSize="9.5"
          fontWeight={!isLaybyPrimary ? 600 : 500}
          fill={!isLaybyPrimary ? "#0F766E" : "#334155"}
        >
          Sakleshpur ({rawDestKm.toFixed(1)} km)
        </text>
      </svg>

      {/* Quiet flush Grade bar beneath distance axis */}
      <div className="mt-1 flex items-center">
        <span
          className="text-[10px] font-medium text-[#334155] shrink-0 text-right pr-1.5"
          style={{ width: `${(padL / W) * 100}%` }}
        >
          Grade
        </span>
        <div
          className="flex h-[17px] rounded-[4px] overflow-hidden border border-[#CBD5E1]"
          style={{
            width: `${(plotW / W) * 100}%`,
            marginRight: `${(padR / W) * 100}%`,
          }}
        >
          {clippedGrades.map((seg, i) => {
            const bg =
              seg.tone === "steep"
                ? "#CBD5E1"
                : seg.tone === "mid"
                  ? "#E2E8F0"
                  : "#F1F5F9";
            return (
              <div
                key={seg.key}
                title={`Grade ${seg.label}`}
                style={{ width: `${seg.widthPct}%`, backgroundColor: bg }}
                className={`h-full flex items-center justify-center font-mono-tech text-[9.5px] font-semibold text-[#1E293B] overflow-hidden ${
                  i > 0 ? "border-l border-[#CBD5E1]" : ""
                }`}
              >
                {seg.widthPct >= 11 ? seg.label : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function HistoryChart4088({
  reconnected,
  staleSeconds,
  oilC,
  lastValidCoolantC,
  samples,
  hasStreamData = false,
  recordedActive = false,
}: {
  reconnected: boolean;
  staleSeconds: number;
  oilC: number | null;
  lastValidCoolantC: number | null;
  samples?: LiveHistorySample[] | null;
  hasStreamData?: boolean;
  recordedActive?: boolean;
}) {
  const hasLiveSamples = Array.isArray(samples) && samples.length >= 2;
  if (hasStreamData && !hasLiveSamples) {
    return (
      <div className="w-full h-[152px] rounded-[10px] border border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-center px-4 text-center text-[11px] text-[#475569]">
        Awaiting KA-19-AC-4088 telemetry window
      </div>
    );
  }

  const W = 338;
  const H = 152;
  const padL = 34;
  const padR = 8;
  const plotT = 32;
  const plotB = 130;
  const plotW = W - padL - padR;
  const plotH = plotB - plotT;

  const minT = 96;
  const maxT = 116;
  const yOf = (t: number) => plotT + ((maxT - Math.min(maxT, Math.max(minT, t))) / (maxT - minT)) * plotH;

  // Use LIVE history_samples from Condense C3 whenever present (no fabricated static series!)
  const ordered = hasLiveSamples ? [...samples].sort((a, b) => a.t_ms - b.t_ms) : [];
  const tEnd = hasLiveSamples ? ordered[ordered.length - 1].t_ms : 0;
  const tStart = hasLiveSamples ? Math.min(ordered[0].t_ms, tEnd - 60_000) : 0;
  const spanMs = Math.max(1000, tEnd - tStart);
  const xOfMs = (tMs: number) => padL + ((tMs - tStart) / spanMs) * plotW;

  const oilPts = hasLiveSamples
    ? ordered.filter((s) => s.oil_c !== null).map((s) => ({ x: xOfMs(s.t_ms), y: yOf(s.oil_c!) }))
    : oilC !== null
      ? [
          { x: padL, y: yOf(Math.max(98, oilC - 1.2)) },
          { x: padL + plotW * 0.5, y: yOf(Math.max(98, oilC - 0.5)) },
          { x: padL + plotW, y: yOf(oilC) },
        ]
      : [];
  const oilPath = oilPts
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");

  // Break valid coolant curve into contiguous non-masked segments so we never interpolate across 0xFE outages
  const coolantSegments: { x: number; y: number; c: number }[][] = [];
  if (hasLiveSamples) {
    let cur: { x: number; y: number; c: number }[] = [];
    for (const s of ordered) {
      if (!s.masked && s.coolant_c !== null) {
        cur.push({ x: xOfMs(s.t_ms), y: yOf(s.coolant_c), c: s.coolant_c });
      } else if (cur.length > 0) {
        coolantSegments.push(cur);
        cur = [];
      }
    }
    if (cur.length > 0) coolantSegments.push(cur);
  } else {
    coolantSegments.push(
      HISTORY_4088.samples.map((p) => ({
        x: padL + (p.sec / HISTORY_4088.windowSeconds) * plotW,
        y: yOf(p.tempC),
        c: p.tempC,
      }))
    );
  }
  const coolantPath = coolantSegments
    .map((seg) => seg.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" "))
    .join(" ");
  const validCoolantPts = coolantSegments.flat();

  const firstMasked = hasLiveSamples ? ordered.find((s) => s.masked) : null;
  const xFaultStart = hasLiveSamples
    ? firstMasked
      ? xOfMs(firstMasked.t_ms)
      : padL + plotW
    : padL + (HISTORY_4088.faultStartSec / HISTORY_4088.windowSeconds) * plotW;
  const xNow = padL + plotW;

  const leftLabel = hasLiveSamples ? formatIstMs(tStart) : "−60s";
  const midLabel = hasLiveSamples ? formatIstMs(tStart + spanMs / 2) : "−30s";
  const rightLabel = hasLiveSamples ? formatIstMs(tEnd) : "Now";

  return (
    <div className="w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto block select-none overflow-visible"
        role="img"
        aria-label="KA-19-AC-4088 live 61-second window showing masked SPN 110 coolant alongside live SPN 175 oil"
      >
        <defs>
          <pattern id="outageHatch3d" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="7" stroke="#D97706" strokeWidth="1.15" strokeOpacity="0.16" />
          </pattern>
        </defs>

        <text x={padL} y={11} textAnchor="start" fontSize="9.5" fontWeight={600} fill="#334155">
          {recordedActive ? "Recorded" : "Live"} 60s Window: Oil (SPN 175) &amp; Coolant (°C)
        </text>

        {!reconnected && xNow > xFaultStart && (
          <>
            <rect x={xFaultStart} y={plotT} width={xNow - xFaultStart} height={plotH} fill="#FFFBEB" fillOpacity={0.82} />
            <rect x={xFaultStart} y={plotT} width={xNow - xFaultStart} height={plotH} fill="url(#outageHatch3d)" />
            {xFaultStart > padL + 3 && (
              <line x1={xFaultStart} y1={18} x2={xFaultStart} y2={plotB} stroke="#DC2626" strokeWidth={1.15} strokeDasharray="2.5 2.5" opacity={0.85} />
            )}
          </>
        )}

        {[96, 104, 112].map((t) => {
          const y = yOf(t);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke={t === 96 ? "#CBD5E1" : "#E2E8F0"} strokeWidth={1} />
              <text x={padL - 5} y={y + 3.5} textAnchor="end" className="font-mono-tech" fontSize="9.5" fill="#334155">
                {t}°
              </text>
            </g>
          );
        })}

        {/* Live SPN 175 Engine Oil Temp */}
        {oilPath && (
          <>
            <path d={oilPath} fill="none" stroke="#1E40AF" strokeWidth={2} strokeLinecap="round" />
            <circle cx={oilPts[oilPts.length - 1].x} cy={oilPts[oilPts.length - 1].y} r={3.5} fill="#1E40AF" stroke="#FFFFFF" strokeWidth={1.3} />
          </>
        )}
        <text
          x={padL + 6}
          y={yOf(Math.min(115, Math.max(107.2, (oilC ?? 110) + 2.2)))}
          textAnchor="start"
          fontSize="9"
          fontWeight={600}
          fill="#1E40AF"
          paintOrder="stroke"
          stroke="#FFFFFF"
          strokeWidth={3.5}
          strokeLinejoin="round"
        >
          SPN 175 Oil {recordedActive ? "(recorded)" : "live"} → {oilC !== null ? `${oilC.toFixed(1)} °C` : "N/A"}
        </text>

        {/* Valid SPN 110 Coolant points if present in window */}
        {coolantPath ? (
          <>
            <path d={coolantPath} fill="none" stroke="#0D9488" strokeWidth={2.2} />
            <circle
              cx={validCoolantPts[validCoolantPts.length - 1].x}
              cy={validCoolantPts[validCoolantPts.length - 1].y}
              r={3.5}
              fill="#FFFFFF"
              stroke={reconnected ? "#0D9488" : "#D97706"}
              strokeWidth={2}
            />
          </>
        ) : (
          <text
            x={padL + plotW / 2}
            y={yOf(99.2)}
            textAnchor="middle"
            className="font-mono-tech"
            fontSize="9.2"
            fontWeight={600}
            fill="#92400E"
            paintOrder="stroke"
            stroke="#FFFFFF"
            strokeWidth={3.5}
            strokeLinejoin="round"
          >
            {lastValidCoolantC !== null
              ? `Last valid SPN 110: ${lastValidCoolantC.toFixed(0)} °C (${staleSeconds}s masked)`
              : `SPN 110 = 0xFE masked (${staleSeconds}s; no valid sample in window)`}
          </text>
        )}

        {!reconnected && validCoolantPts.length > 0 && (
          <text
            x={Math.min(xNow - 36, Math.max(padL + 42, (xFaultStart + xNow) / 2))}
            y={yOf(101)}
            textAnchor="middle"
            className="font-mono-tech"
            fontSize="9"
            fontWeight={600}
            fill="#92400E"
          >
            {staleSeconds}s × 0xFE
          </text>
        )}

        <text x={padL} y={H - 5} textAnchor="start" className="font-mono-tech" fontSize="9.2" fill="#334155">
          {leftLabel}
        </text>
        <text x={padL + plotW / 2} y={H - 5} textAnchor="middle" className="font-mono-tech" fontSize="9.2" fill="#475569">
          {midLabel}
        </text>
        <text x={xNow} y={H - 5} textAnchor="end" className="font-mono-tech" fontSize="9.2" fill="#334155">
          {rightLabel}
        </text>
      </svg>
    </div>
  );
}

function SoakChart4012({
  coolantC,
  samples,
  hasStreamData = false,
  recordedActive = false,
}: {
  coolantC: number | null;
  samples?: LiveHistorySample[] | null;
  hasStreamData?: boolean;
  recordedActive?: boolean;
}) {
  const hasLive = Array.isArray(samples) && samples.length >= 2;
  const ordered = hasLive ? [...samples].sort((a, b) => a.t_ms - b.t_ms).filter((s) => s.coolant_c !== null) : [];
  if (hasStreamData && ordered.length < 2) {
    return (
      <div className="w-full h-[118px] rounded-[10px] border border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-center px-4 text-center text-[11px] text-[#475569]">
        Awaiting KA-19-AC-4012 telemetry window
      </div>
    );
  }

  const W = 338;
  const H = 118;
  const padL = 34;
  const padR = 8;
  const padT = 16;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const safeCoolant = coolantC ?? 105;
  const yOf = (t: number) => padT + ((108 - Math.min(108, Math.max(96, t))) / 12) * plotH;
  const tEnd = ordered.length >= 2 ? ordered[ordered.length - 1].t_ms : 0;
  const tStart = ordered.length >= 2 ? Math.min(ordered[0].t_ms, tEnd - 60_000) : 0;
  const spanMs = Math.max(1000, tEnd - tStart);

  const pts =
    ordered.length >= 2
      ? ordered.map((s) => ({
          x: padL + ((s.t_ms - tStart) / spanMs) * plotW,
          y: yOf(s.coolant_c!),
          c: s.coolant_c!,
        }))
      : [
          { x: padL, y: yOf(safeCoolant), c: safeCoolant },
          { x: padL + plotW, y: yOf(safeCoolant), c: safeCoolant },
        ];
  const d = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block select-none">
        {[98, 102, 106].map((t) => (
          <g key={t}>
            <line x1={padL} y1={yOf(t)} x2={W - padR} y2={yOf(t)} stroke="#E2E8F0" strokeWidth={1} />
            <text x={padL - 5} y={yOf(t) + 3.5} textAnchor="end" className="font-mono-tech" fontSize="9.2" fill="#334155">
              {t}°
            </text>
          </g>
        ))}
        <line x1={padL} y1={yOf(104)} x2={W - padR} y2={yOf(104)} stroke="#DC2626" strokeWidth={1.1} strokeDasharray="3.5 3" opacity={0.75} />
        <text
          x={W - padR}
          y={yOf(104) + 12}
          textAnchor="end"
          fontSize="8.8"
          fontWeight={600}
          fill="#B91C1C"
          paintOrder="stroke"
          stroke="#FFFFFF"
          strokeWidth={3.5}
          strokeLinejoin="round"
        >
          104 °C legacy alarm (suppressed)
        </text>
        <path d={d} fill="none" stroke="#0D9488" strokeWidth={2.2} strokeLinecap="round" />
        <circle cx={last.x} cy={last.y} r={3.6} fill="#0F172A" stroke="#FFFFFF" strokeWidth={1.3} />
        <text
          x={Math.max(padL + 6, last.x - 8)}
          y={Math.max(padT + 9, yOf(last.c) - 7)}
          textAnchor="end"
          className="font-mono-tech"
          fontSize="9.2"
          fontWeight={600}
          fill="#0F172A"
          paintOrder="stroke"
          stroke="#FFFFFF"
          strokeWidth={3.5}
          strokeLinejoin="round"
        >
          {recordedActive ? "Recorded" : "Live"} {last.c.toFixed(0)} °C (Neutral · 0 km/h)
        </text>
        <text x={padL} y={H - 4} className="font-mono-tech" fontSize="9.2" fill="#334155">
          {ordered.length >= 2 ? formatIstMs(tStart) : "−60s"}
        </text>
        <text x={W - padR} y={H - 4} textAnchor="end" className="font-mono-tech" fontSize="9.2" fill="#334155">
          {ordered.length >= 2 ? `${formatIstMs(tEnd)} (Stationary)` : "Stationary in Neutral"}
        </text>
      </svg>
    </div>
  );
}
