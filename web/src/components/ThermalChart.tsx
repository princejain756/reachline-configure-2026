"use client";

import React from "react";
import {
  FORECAST_4109,
  GRADE_SEGMENTS_4109,
  HISTORY_4088,
  Option4109Id,
  VehicleId,
} from "@/lib/previewFixtures";

import { LiveForecastData } from "@/lib/liveBridge";

interface ThermalChartProps {
  vehicleId: VehicleId;
  selectedOption4109: Option4109Id;
  truck4088Reconnected: boolean;
  onHoverKm: (km: number | null) => void;
  liveForecast?: LiveForecastData | null;
  staleSeconds4088?: number;
  oilC4088?: number;
  coolantC4012?: number;
}

export function ThermalChart({
  vehicleId,
  selectedOption4109,
  truck4088Reconnected,
  onHoverKm,
  liveForecast,
  staleSeconds4088 = 20,
  oilC4088 = 112,
  coolantC4012 = 105,
}: ThermalChartProps) {
  if (vehicleId === "4109") {
    return (
      <ForecastChart4109
        selectedOption={selectedOption4109}
        onHoverKm={onHoverKm}
        liveForecast={liveForecast}
      />
    );
  }
  if (vehicleId === "4088") {
    return (
      <HistoryChart4088
        reconnected={truck4088Reconnected}
        staleSeconds={staleSeconds4088}
        oilC={oilC4088}
      />
    );
  }
  return <CooldownChart4012 coolantC={coolantC4012} />;
}

function ForecastChart4109({
  selectedOption,
  onHoverKm,
  liveForecast,
}: {
  selectedOption: Option4109Id;
  onHoverKm: (km: number | null) => void;
  liveForecast?: LiveForecastData | null;
}) {
  const activeForecast = liveForecast ?? FORECAST_4109;
  const W = 338;
  const H = 138;
  const padL = 34;
  const padR = 8;
  const padT = 22;
  const padB = 18;
  const plotW = W - padL - padR; // 296px
  const plotH = H - padT - padB; // 98px

  const minTemp = 82;
  const maxTemp = 114;
  const maxKm = 3.0;

  const xOf = (km: number) => padL + (km / maxKm) * plotW;
  const yOf = (t: number) =>
    padT + ((maxTemp - t) / (maxTemp - minTemp)) * plotH;

  const toPath = (pts: { km: number; tempC: number }[]) =>
    pts
      .map(
        (p, idx) =>
          `${idx === 0 ? "M" : "L"} ${xOf(p.km).toFixed(1)} ${yOf(p.tempC).toFixed(1)}`
      )
      .join(" ");

  const isLaybyPrimary = selectedOption === "layby1";
  const startTempC = activeForecast.current18Kmh[0]?.tempC ?? 104;
  const laybyTop =
    activeForecast.layby1Approach[activeForecast.layby1Approach.length - 1];
  const laybyCool = activeForecast.layby1PostCool[0];
  const laybyFinal =
    activeForecast.layby1PostCool[activeForecast.layby1PostCool.length - 1];
  const breachEnd =
    activeForecast.current18Kmh[activeForecast.current18Kmh.length - 1];
  const gear3End = activeForecast.gear3Alt[activeForecast.gear3Alt.length - 1];
  const gear2Peak = Math.max(...activeForecast.gear3Alt.map((p) => p.tempC));
  const breachLabelLeft = breachEnd.km > 1.75;
  const breachLabelY = Math.max(padT + 11, Math.min(H - padB - 20, yOf(breachEnd.tempC) - 5));

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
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
        aria-label="Coolant temperature forecast in degrees Celsius over next 3.0 kilometers"
      >
        {/* Explicit Y-Axis Title (clarifies Coolant °C only, never confused with 115 °C oil!) */}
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
          110 °C ECU derate
        </text>

        {/* Unified <= 90 °C safe resume target band */}
        <rect
          x={padL}
          y={yOf(90)}
          width={plotW}
          height={yOf(82) - yOf(90)}
          fill="#ECFDF5"
          rx={2}
        />

        {/* Horizontal Y gridlines (90 °C, 110 °C) */}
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

        {/* Baseline axis + Y spine */}
        <line
          x1={padL}
          y1={padT}
          x2={padL}
          y2={H - padB}
          stroke="#CBD5E1"
          strokeWidth={1}
        />
        <line
          x1={padL}
          y1={H - padB}
          x2={W - padR}
          y2={H - padB}
          stroke="#CBD5E1"
          strokeWidth={1}
        />

        {/* Ghosted alternative curve */}
        {isLaybyPrimary ? (
          <>
            <path
              d={toPath(activeForecast.gear3Alt)}
              fill="none"
              stroke="#64748B"
              strokeWidth={1.5}
              strokeDasharray="3.5 3"
              strokeLinecap="round"
            />
            <circle
              cx={xOf(gear3End.km)}
              cy={yOf(gear3End.tempC)}
              r={2.5}
              fill="#64748B"
            />
            <text
              x={xOf(2.25)}
              y={Math.max(padT + 10, yOf(Math.min(108, gear2Peak)) - 2)}
              textAnchor="middle"
              fontSize="9"
              fill="#334155"
              fontWeight={500}
            >
              Gear 2 ({Math.round(gear2Peak)} °C peak)
            </text>
          </>
        ) : (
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
              d={toPath(activeForecast.layby1PostCool)}
              fill="none"
              stroke="#94A3B8"
              strokeWidth={1.35}
              strokeDasharray="3 3"
            />
          </>
        )}

        {/* Crimson 18 km/h current trajectory -> breaches 110 °C */}
        <path
          d={toPath(activeForecast.current18Kmh)}
          fill="none"
          stroke="#DC2626"
          strokeWidth={2}
          strokeLinecap="round"
        />
        <circle
          cx={xOf(breachEnd.km)}
          cy={yOf(breachEnd.tempC)}
          r={3.5}
          fill="#DC2626"
          stroke="#FFFFFF"
          strokeWidth={1.3}
        />
        <text
          x={breachLabelLeft ? xOf(breachEnd.km) - 7 : xOf(breachEnd.km) + 6}
          y={breachLabelY}
          textAnchor={breachLabelLeft ? "end" : "start"}
          fontSize="9.5"
          fontWeight={600}
          fill="#B91C1C"
        >
          18 km/h ({breachEnd.km.toFixed(1)} km)
        </text>

        {/* Primary Selected Dispatch Option in signature Emerald-Teal */}
        {isLaybyPrimary ? (
          <>
            <path
              d={toPath(activeForecast.layby1Approach)}
              fill="none"
              stroke="#0D9488"
              strokeWidth={2.8}
              strokeLinecap="round"
            />
            <line
              x1={xOf(laybyTop.km)}
              y1={yOf(laybyTop.tempC) + 3.5}
              x2={xOf(laybyCool.km)}
              y2={yOf(laybyCool.tempC) - 3.5}
              stroke="#0D9488"
              strokeWidth={1.7}
              strokeDasharray="2.5 2"
            />
            <path
              d={toPath(activeForecast.layby1PostCool)}
              fill="none"
              stroke="#0D9488"
              strokeWidth={2.2}
              strokeDasharray="5 2.5"
              strokeLinecap="round"
            />
            <circle
              cx={xOf(laybyTop.km)}
              cy={yOf(laybyTop.tempC)}
              r={3.4}
              fill="#FFFFFF"
              stroke="#0D9488"
              strokeWidth={2}
            />
            <circle
              cx={xOf(laybyCool.km)}
              cy={yOf(laybyCool.tempC)}
              r={3.6}
              fill="#0D9488"
              stroke="#FFFFFF"
              strokeWidth={1.2}
            />
            <circle
              cx={xOf(laybyFinal.km)}
              cy={yOf(laybyFinal.tempC)}
              r={3.6}
              fill="#0D9488"
              stroke="#FFFFFF"
              strokeWidth={1.2}
            />
            {/* Cooldown + unified <=90 °C resume note placed cleanly with zero overlap! */}
            <text
              x={xOf(0.14)}
              y={yOf(84.4)}
              fontSize="8.8"
              fontWeight={600}
              fill="#0F766E"
            >
              6.5m fast-idle → 88 °C (≤90 °C)
            </text>
            <text
              x={xOf(2.96)}
              y={Math.max(padT + 22, yOf(laybyFinal.tempC) - 7)}
              textAnchor="end"
              fontSize="9"
              fontWeight={600}
              fill="#0F766E"
            >
              {Math.round(laybyFinal.tempC)} °C at Sakleshpur
            </text>
          </>
        ) : (
          <>
            <path
              d={toPath(activeForecast.gear3Alt)}
              fill="none"
              stroke="#0D9488"
              strokeWidth={2.6}
              strokeLinecap="round"
            />
            <circle
              cx={xOf(gear3End.km)}
              cy={yOf(gear3End.tempC)}
              r={3.8}
              fill="#0D9488"
              stroke="#FFFFFF"
              strokeWidth={1.3}
            />
            <text
              x={xOf(2.05)}
              y={yOf(107.6)}
              textAnchor="middle"
              fontSize="9.5"
              fontWeight={600}
              fill="#0F766E"
            >
              Gear 2 peak {Math.round(gear2Peak)} °C → {Math.round(gear3End.tempC)} °C
            </text>
          </>
        )}

        {/* Exact start node (0.0 km, live startTempC) */}
        <circle
          cx={xOf(0)}
          cy={yOf(startTempC)}
          r={3.8}
          fill="#0F172A"
          stroke="#FFFFFF"
          strokeWidth={1.4}
        />
        <text
          x={xOf(0) + 5}
          y={Math.min(H - padB - 14, yOf(startTempC) + 13)}
          className="font-mono-tech"
          fontSize="9.5"
          fontWeight={600}
          fill="#0F172A"
        >
          {Math.round(startTempC)} °C
        </text>

        {/* X-axis labels */}
        <text
          x={xOf(0)}
          y={H - 4}
          textAnchor="start"
          className="font-mono-tech"
          fontSize="9.5"
          fill="#334155"
        >
          0.0
        </text>
            <text
              x={xOf(0.6)}
              y={H - 4}
              textAnchor="middle"
              fontSize="9.5"
              fontWeight={isLaybyPrimary ? 600 : 500}
              fill={isLaybyPrimary ? "#0F766E" : "#334155"}
            >
              Turnout 0.6
            </text>
            <text
              x={xOf(3.0)}
              y={H - 4}
              textAnchor="end"
              fontSize="9.5"
              fontWeight={!isLaybyPrimary ? 600 : 500}
              fill={!isLaybyPrimary ? "#0F766E" : "#334155"}
            >
              Sakleshpur (3.0 km)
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
          {GRADE_SEGMENTS_4109.map((seg, i) => {
            const bg =
              seg.tone === "steep"
                ? "#CBD5E1"
                : seg.tone === "mid"
                  ? "#E2E8F0"
                  : "#F1F5F9";
            return (
              <div
                key={seg.label}
                style={{ width: `${seg.widthPct}%`, backgroundColor: bg }}
                className={`h-full flex items-center justify-center font-mono-tech text-[9.5px] font-semibold text-[#1E293B] ${
                  i > 0 ? "border-l border-[#CBD5E1]" : ""
                }`}
              >
                {seg.label}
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
}: {
  reconnected: boolean;
  staleSeconds: number;
  oilC: number;
}) {
  // Strictly linear 61s window plotting BOTH dead SPN 110 Coolant (stops at 101 °C) AND live SPN 175 Oil (continues live to 112 °C)!
  const W = 338;
  const H = 152;
  const padL = 34;
  const padR = 8;
  const plotT = 36;
  const plotB = 130;
  const plotW = W - padL - padR; // 296px
  const plotH = plotB - plotT; // 94px

  const minT = 96;
  const maxT = 116;
  const totalSec = HISTORY_4088.windowSeconds;

  const xOf = (sec: number) => padL + (sec / totalSec) * plotW;
  const yOf = (t: number) => plotT + ((maxT - t) / (maxT - minT)) * plotH;

  const stepPath = HISTORY_4088.samples.reduce((acc, pt, idx) => {
    const x = xOf(pt.sec).toFixed(1);
    const y = yOf(pt.tempC).toFixed(1);
    if (idx === 0) return `M ${x} ${y}`;
    const prevY = yOf(HISTORY_4088.samples[idx - 1].tempC).toFixed(1);
    return `${acc} L ${x} ${prevY} L ${x} ${y}`;
  }, "");

  // Continuous live SPN 175 Engine Oil Temp (stays streaming live through the SPN 110 0xFE fault!)
  const oilPts = [
    { sec: 0, tempC: 110.5 },
    { sec: 20, tempC: 111.0 },
    { sec: 41, tempC: 111.5 },
    { sec: 52, tempC: 111.8 },
    { sec: 61, tempC: 112.0 },
  ];
  const oilPath = oilPts
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"} ${xOf(p.sec).toFixed(1)} ${yOf(p.tempC).toFixed(1)}`
    )
    .join(" ");

  const xLastValid = xOf(HISTORY_4088.lastValidSec);
  const xFault = xOf(HISTORY_4088.faultStartSec);
  const xLock = xOf(HISTORY_4088.autoLockSec);
  const xNow = xOf(HISTORY_4088.nowSec);

  return (
    <div className="w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto block select-none overflow-visible"
        role="img"
        aria-label="KA-19-AC-4088 linear 61-second history showing SPN 110 coolant fault alongside live SPN 175 oil backup"
      >
        <defs>
          <pattern
            id="outageHatch3d"
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="7"
              stroke="#D97706"
              strokeWidth="1.15"
              strokeOpacity="0.16"
            />
          </pattern>
        </defs>

        <text
          x={padL}
          y={11}
          textAnchor="start"
          fontSize="9.5"
          fontWeight={600}
          fill="#334155"
        >
          Oil (SPN 175) &amp; Coolant (°C)
        </text>

        {!reconnected && (
          <>
            <rect
              x={xFault}
              y={plotT}
              width={xNow - xFault}
              height={plotH}
              fill="#FFFBEB"
              fillOpacity={0.82}
            />
            <rect
              x={xFault}
              y={plotT}
              width={xNow - xFault}
              height={plotH}
              fill="url(#outageHatch3d)"
            />
          </>
        )}

        {[96, 104, 112].map((t) => {
          const y = yOf(t);
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke={t === 96 ? "#CBD5E1" : "#E2E8F0"}
                strokeWidth={1}
              />
              <text
                x={padL - 5}
                y={y + 3.5}
                textAnchor="end"
                className="font-mono-tech"
                fontSize="9.5"
                fill="#334155"
              >
                {t}°
              </text>
            </g>
          );
        })}

        {!reconnected && (
          <>
            <line
              x1={xFault}
              y1={19}
              x2={xFault}
              y2={plotB}
              stroke="#DC2626"
              strokeWidth={1.15}
              strokeDasharray="2.5 2.5"
              opacity={0.85}
            />
            <text
              x={xFault - 4}
              y={26}
              textAnchor="end"
              fontSize="9"
              fontWeight={600}
              fill="#B91C1C"
            >
              14:02:42 0xFE
            </text>

            <line
              x1={xLock}
              y1={19}
              x2={xLock}
              y2={plotB}
              stroke="#D97706"
              strokeWidth={1.3}
              strokeDasharray="4 3"
            />
            <text
              x={W - padR}
              y={13}
              textAnchor="end"
              fontSize="9"
              fontWeight={600}
              fill="#B45309"
            >
              14:02:56 Auto-lock
            </text>
          </>
        )}

        {/* Live SPN 175 Engine Oil Temp continuing cleanly across the coolant outage! */}
        <path
          d={oilPath}
          fill="none"
          stroke="#1E40AF"
          strokeWidth={2}
          strokeLinecap="round"
        />
        <circle
          cx={xNow}
          cy={yOf(112)}
          r={3.5}
          fill="#1E40AF"
          stroke="#FFFFFF"
          strokeWidth={1.3}
        />
        <text
          x={xOf(6)}
          y={yOf(112.4)}
          textAnchor="start"
          fontSize="9"
          fontWeight={600}
          fill="#1E40AF"
        >
          SPN 175 Oil live → {Math.round(oilC)} °C
        </text>

        {/* SPN 110 Coolant stopping cleanly at last valid 101 °C */}
        <path
          d={stepPath}
          fill="none"
          stroke="#0D9488"
          strokeWidth={2.2}
          strokeLinejoin="miter"
        />
        <circle
          cx={xLastValid}
          cy={yOf(101)}
          r={3.6}
          fill="#FFFFFF"
          stroke={reconnected ? "#0D9488" : "#D97706"}
          strokeWidth={2}
        />
        <text
          x={xLastValid - 6}
          y={yOf(101) - 6}
          textAnchor="end"
          className="font-mono-tech"
          fontSize="9.5"
          fontWeight={600}
          fill="#0F766E"
        >
          101 °C
        </text>
        <text
          x={xOf(6)}
          y={yOf(98.2)}
          textAnchor="start"
          fontSize="8.8"
          fill="#475569"
        >
          SPN 110 Coolant (1 °C/bit)
        </text>

        {!reconnected ? (
          <g>
            <rect
              x={(xFault + xNow) / 2 - 34}
              y={yOf(101) - 8}
              width={68}
              height={14}
              rx={3}
              fill="#FFFBEB"
              fillOpacity={0.94}
            />
            <text
              x={(xFault + xNow) / 2}
              y={yOf(101) + 2}
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="9"
              fontWeight={600}
              fill="#92400E"
            >
              {staleSeconds} × 0xFE
            </text>
          </g>
        ) : (
          <>
            <path
              d={`M ${xLastValid} ${yOf(101)} L ${xOf(51)} ${yOf(100)} L ${xNow} ${yOf(99)}`}
              fill="none"
              stroke="#0D9488"
              strokeWidth={2}
              strokeDasharray="3 2"
            />
            <circle cx={xNow} cy={yOf(99)} r={3.5} fill="#0D9488" />
          </>
        )}

        <text
          x={padL}
          y={H - 5}
          textAnchor="start"
          className="font-mono-tech"
          fontSize="9.2"
          fill="#334155"
        >
          14:02:00
        </text>
        <text
          x={xLastValid}
          y={H - 5}
          textAnchor="middle"
          className="font-mono-tech"
          fontSize="9.2"
          fontWeight={600}
          fill="#0F172A"
        >
          14:02:41
        </text>
        <text
          x={xNow}
          y={H - 5}
          textAnchor="end"
          className="font-mono-tech"
          fontSize="9.2"
          fill="#334155"
        >
          14:03:01
        </text>
      </svg>
    </div>
  );
}

function CooldownChart4012({ coolantC }: { coolantC: number }) {
  const W = 338;
  const H = 118;
  const padL = 34;
  const padR = 8;
  const padT = 16;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const cur = Math.max(92, Math.min(108, Math.round(coolantC)));
  const pts = [
    { m: 0, t: Math.min(107, cur + 1) },
    { m: 3, t: cur },
    { m: 6, t: Math.max(92, cur - 3) },
    { m: 9, t: Math.max(90, cur - 6) },
    { m: 12, t: Math.max(88, cur - 9) },
  ];
  const xOf = (m: number) => padL + (m / 12) * plotW;
  const yOf = (t: number) => padT + ((108 - t) / 20) * plotH;
  const d = pts
    .map((p, i) => `${i === 0 ? "M" : "L"} ${xOf(p.m)} ${yOf(p.t)}`)
    .join(" ");

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block select-none">
        {[90, 98, 106].map((t) => (
          <g key={t}>
            <line
              x1={padL}
              y1={yOf(t)}
              x2={W - padR}
              y2={yOf(t)}
              stroke="#E2E8F0"
              strokeWidth={1}
            />
            <text
              x={padL - 5}
              y={yOf(t) + 3.5}
              textAnchor="end"
              className="font-mono-tech"
              fontSize="9.2"
              fill="#334155"
            >
              {t}°
            </text>
          </g>
        ))}
        {/* Legacy 104 C alarm line (suppressed because truck is parked in Neutral!) */}
        <line
          x1={padL}
          y1={yOf(104)}
          x2={W - padR}
          y2={yOf(104)}
          stroke="#DC2626"
          strokeWidth={1.1}
          strokeDasharray="3.5 3"
          opacity={0.75}
        />
        <text
          x={W - padR}
          y={yOf(104) - 4}
          textAnchor="end"
          fontSize="8.8"
          fontWeight={600}
          fill="#B91C1C"
        >
          104 °C legacy alarm (suppressed)
        </text>
        <path
          d={d}
          fill="none"
          stroke="#0D9488"
          strokeWidth={2.2}
          strokeLinecap="round"
        />
        <circle cx={xOf(3)} cy={yOf(cur)} r={3.6} fill="#0F172A" stroke="#FFFFFF" strokeWidth={1.3} />
        <text
          x={xOf(3) + 6}
          y={yOf(cur) + 12}
          className="font-mono-tech"
          fontSize="9.2"
          fontWeight={600}
          fill="#0F172A"
        >
          Now {cur} °C (Neutral)
        </text>
        <text
          x={padL}
          y={H - 4}
          className="font-mono-tech"
          fontSize="9.2"
          fill="#334155"
        >
          Engine off / Idle
        </text>
        <text
          x={W - padR}
          y={H - 4}
          textAnchor="end"
          className="font-mono-tech"
          fontSize="9.2"
          fill="#334155"
        >
          +12m soak cool
        </text>
      </svg>
    </div>
  );
}
