"use client";

import React, { useState } from "react";
import { X } from "lucide-react";
import { VehiclePreviewState, formatIstMs } from "@/lib/previewFixtures";
import { LiveMetrics, LiveVehicleAdvisory } from "@/lib/liveBridge";

interface CondenseTraceDrawerProps {
  open: boolean;
  onClose: () => void;
  vehicle: VehiclePreviewState;
  truck4088Reconnected: boolean;
  liveMetrics?: LiveMetrics | null;
  liveAdvisory?: LiveVehicleAdvisory | null;
  liveConnected?: boolean;
  recordedActive?: boolean;
}

export function CondenseTraceDrawer({
  open,
  onClose,
  vehicle,
  truck4088Reconnected,
  liveMetrics,
  liveAdvisory,
  liveConnected = false,
  recordedActive = false,
}: CondenseTraceDrawerProps) {
  const [showKafkaMeta, setShowKafkaMeta] = useState(false);

  if (!open) return null;

  const hasStreamData = liveConnected || recordedActive;
  const awaitingVehicle = hasStreamData && !liveAdvisory;
  const streamModeWord =
    recordedActive && !liveConnected ? "recorded" : liveConnected ? "live" : "preview";
  const isQuarantined = vehicle.id === "4088" && !truck4088Reconnected && !awaitingVehicle;
  const isLocked = isQuarantined && (liveAdvisory ? Boolean(liveAdvisory.advisory_locked) : true);
  const isInhibited = isQuarantined && liveAdvisory?.advisory_locked === false;
  const dm1Confirmed = Boolean(liveAdvisory?.signal_quality?.dm1_confirmed);

  const liveNormPart = liveAdvisory?.kafka_trace?.norm_partition ?? (hasStreamData ? null : (liveMetrics?.offsets?.norm?.p ?? 0));
  const liveNormOffset = liveAdvisory?.kafka_trace?.norm_offset ?? (hasStreamData ? null : (liveMetrics?.offsets?.norm?.o ?? null));
  const liveDlqPart = liveMetrics?.offsets?.dlq?.p ?? 1;
  const liveDlqOffset = liveMetrics?.offsets?.dlq?.o ?? null;
  const liveDlqTotal = awaitingVehicle ? 0 : (liveAdvisory?.gate_metrics?.dlq_count_vehicle ?? liveMetrics?.dlq_total ?? 0);
  const c1c3P50 = liveMetrics?.pipeline_latency?.p50_ms;
  const c1c3P95 = liveMetrics?.pipeline_latency?.p95_ms;
  const c1c5P50 = liveMetrics?.c1_to_c5_latency?.p50_ms;

  const liveBytesHex = liveAdvisory?.j1939?.bytes_hex;
  const hasLiveBytes =
    hasStreamData && Array.isArray(liveBytesHex) && liveBytesHex.length === 8;

  const displayBytes = hasLiveBytes
    ? liveBytesHex.map((hex, i) => ({
        byteIndex: `B${i + 1}`,
        hex: String(hex).toUpperCase(),
        role:
          i === 0 && isQuarantined
            ? ("fault" as const)
            : i === 4 || i === 5 || i === 7
              ? ("unused" as const)
              : ("data" as const),
      }))
    : hasStreamData
      ? Array.from({ length: 8 }, (_, i) => ({
          byteIndex: `B${i + 1}`,
          hex: "--",
          role: "unused" as const,
        }))
      : vehicle.j1939Bytes;

  const rawB1 =
    hasLiveBytes && liveBytesHex?.[0]
      ? String(liveBytesHex[0]).toUpperCase().replace(/^0X/, "")
      : "FE";
  const maskedByteLabel = `0x${rawB1}`;

  const liveOilRounded =
    liveAdvisory?.oil_c !== null && liveAdvisory?.oil_c !== undefined
      ? liveAdvisory.oil_c.toFixed(1)
      : !hasStreamData
        ? vehicle.oilC.toFixed(1)
        : null;
  const liveOilStr = liveOilRounded !== null ? `${liveOilRounded} °C` : "N/A";
  const liveFuelStr =
    liveAdvisory?.fuel_c !== null && liveAdvisory?.fuel_c !== undefined
      ? `${Math.round(liveAdvisory.fuel_c)} °C`
      : "N/A";
  const liveCoolStr =
    liveAdvisory?.coolant_c !== null && liveAdvisory?.coolant_c !== undefined
      ? `${Math.round(liveAdvisory.coolant_c)} °C`
      : !hasStreamData && vehicle.coolantC !== null
        ? `${Math.round(vehicle.coolantC)} °C`
        : "N/A";

  const displayCaption = hasLiveBytes
    ? isQuarantined
      ? `B1=${maskedByteLabel} (masked${dm1Confirmed ? ", DM1 FMI 3" : ""}) | Fuel ${liveFuelStr} | Oil ${liveOilStr}`
      : `SPN 110: ${liveCoolStr} | Fuel: ${liveFuelStr} | Oil: ${liveOilStr}`
    : hasStreamData
      ? `Awaiting PGN 65262 (ET1) frame for ${vehicle.plate}`
      : vehicle.j1939Caption;

  const evTimeLabel = liveAdvisory?.event_time_ms ? `${formatIstMs(liveAdvisory.event_time_ms)} IST` : "";

  const displayMeta = awaitingVehicle
    ? recordedActive && !liveConnected
      ? "Awaiting first recorded telemetry tick for this vehicle"
      : "Awaiting first live telemetry tick for this vehicle"
    : isQuarantined
      ? showKafkaMeta
        ? hasStreamData && liveDlqOffset != null
          ? `Part ${liveDlqPart} · Offset ${liveDlqOffset} (adelev8-labs_dlq_v1) · ${liveDlqTotal} masked`
          : `adelev8-labs_dlq_v1 · ${liveDlqTotal} SPN 110 masked`
        : `SPN 110 masked (${liveDlqTotal}×); SPN 174/175 forwarded (${streamModeWord})${evTimeLabel ? ` · ${evTimeLabel}` : ""}`
      : showKafkaMeta
        ? hasStreamData && liveNormOffset != null && liveNormPart != null
          ? `Part ${liveNormPart} · Offset ${liveNormOffset} (adelev8-labs_norm_telemetry_v1)`
          : "adelev8-labs_norm_telemetry_v1"
        : `All 7 J1939 PGNs decoded (${streamModeWord})${evTimeLabel ? ` · ${evTimeLabel}` : ""}`;

  const obs = liveAdvisory?.observer_state;
  const observerSummary = obs
    ? `Eff UA=${obs.ua_scale_est} · GVW ${obs.mass_est_t}t${obs.mass_is_prior ? " (prior)" : ""} · reordered ${obs.reordered_frames}`
    : awaitingVehicle
      ? "Awaiting vehicle frame in capture"
      : "Quarantine: 0 masked";

  return (
    <section
      aria-label="Stream Trace Inspector"
      className="absolute left-3 right-3 bottom-[142px] sm:bottom-[112px] md:bottom-[76px] lg:left-[418px] lg:right-5 lg:bottom-[78px] max-h-[calc(100dvh-196px)] sm:max-h-[52dvh] lg:max-h-none overflow-y-auto lg:overflow-hidden rounded-[16px] bg-[#FFFFFF]/96 backdrop-blur-md border border-[#FFFFFF]/90 rl-float-card z-25 flex flex-col select-none"
    >
      <div className="min-h-[36px] shrink-0 bg-[#F8FAFC]/90 border-b border-[#E2E8F0] px-3 lg:px-4 py-1.5 lg:py-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 lg:gap-2.5 min-w-0 flex-wrap">
          <span className="text-[12px] font-semibold text-[#0F172A]">
            Condense Stream Trace
          </span>
          <span className="font-mono-tech text-[11px] font-medium text-[#334155]">
            {vehicle.plate}
          </span>
          {isQuarantined && (
            <span className="font-mono-tech text-[10.5px] font-semibold text-[#B91C1C]">
              SPN 110 = {maskedByteLabel} {dm1Confirmed ? "· DM1 FMI 3" : ""}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 lg:gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setShowKafkaMeta((v) => !v)}
            className={`h-[22px] px-2.5 rounded-[6px] border text-[10px] font-medium transition-colors cursor-pointer ${
              showKafkaMeta
                ? "bg-[#0F172A] border-[#0F172A] text-[#FFFFFF]"
                : "bg-[#FFFFFF] border-[#CBD5E1] text-[#334155] hover:bg-[#F1F5F9]"
            }`}
          >
            {showKafkaMeta ? "Topics On" : "Show Topics"}
          </button>
          <span className="font-mono-tech text-[10.5px] text-[#334155]">
            {liveConnected && c1c3P50 != null
              ? `C1→C3 p50 ${c1c3P50} ms (p95 ${c1c3P95 ?? c1c3P50} ms)${c1c5P50 != null ? ` · Edge C5 ${c1c5P50} ms` : ""}`
              : recordedActive
                ? liveAdvisory?.pipeline_e2e_ms != null
                  ? `Recorded tick ${liveAdvisory.pipeline_e2e_ms} ms`
                  : "Recorded run (awaiting tick)"
                : "Offline preview"}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="h-[22px] w-[22px] rounded-full hover:bg-[#E2E8F0] text-[#475569] hover:text-[#0F172A] inline-flex items-center justify-center transition-colors cursor-pointer"
            aria-label="Close Stream Trace drawer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={2} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_1px_268px] xl:grid-cols-[1fr_1px_304px]">
        <div className="px-4 py-2.5 flex flex-col justify-between gap-1.5 min-w-0">
          <svg
            viewBox="0 0 600 94"
            className="w-full h-auto block select-none"
            role="img"
            aria-label="Condense SPN-level telemetry validation pipeline"
          >
            <defs>
              <marker id="arrowSlate" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto">
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#64748B" />
              </marker>
              <marker id="arrowTeal" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto">
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#0D9488" />
              </marker>
              <marker id="arrowRed" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto">
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#DC2626" />
              </marker>
            </defs>

            <rect x="2" y="8" width="98" height="38" rx="8" fill="#F8FAFC" stroke="#CBD5E1" strokeWidth="1.2" />
            <text x="51" y="24" textAnchor="middle" className="font-mono-tech" fontSize="10.5" fontWeight="600" fill="#0F172A">
              {showKafkaMeta ? "raw_telemetry" : "C1: Sim CAN"}
            </text>
            <text x="51" y="38" textAnchor="middle" className="font-mono-tech" fontSize="9.5" fontWeight="500" fill="#0F766E">
              1 Hz 7-PGN
            </text>

            <line x1="100" y1="27" x2="132" y2="27" stroke="#64748B" strokeWidth="1.6" markerEnd="url(#arrowSlate)" />

            <rect x="136" y="6" width="134" height="42" rx="8" fill="#FFFFFF" stroke={isQuarantined ? "#DC2626" : "#CBD5E1"} strokeWidth="1.3" />
            <text x="203" y="23" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#0F172A">
              {showKafkaMeta ? "C2: gate" : "C2: J1939 Gate"}
            </text>
            <text x="203" y="38" textAnchor="middle" className="font-mono-tech" fontSize="9.5" fontWeight="600" fill={isQuarantined ? "#B91C1C" : awaitingVehicle ? "#475569" : "#0F766E"}>
              {awaitingVehicle ? "AWAITING TICK" : isQuarantined ? `MASK SPN 110 (${liveDlqTotal}×)` : "PASS ALL SPNs"}
            </text>

            <line x1="270" y1="27" x2="342" y2="27" stroke="#0D9488" strokeWidth="1.7" markerEnd="url(#arrowTeal)" />
            <text x="306" y="18" textAnchor="middle" className="font-mono-tech" fontSize="8.4" fontWeight="600" fill="#0F766E">
              {awaitingVehicle ? "Awaiting..." : isQuarantined ? "Oil/Fuel 1Hz" : "All 1 Hz"}
            </text>

            <rect x="342" y="8" width="112" height="38" rx="8" fill="#ECFDF5" stroke="#99F6E4" strokeWidth="1.2" />
            <text x="398" y="24" textAnchor="middle" className="font-mono-tech" fontSize="10.5" fontWeight="600" fill="#0F172A">
              {showKafkaMeta ? "norm_telem" : "C3: Reach ODE"}
            </text>
            <text x="398" y="38" textAnchor="middle" className="font-mono-tech" fontSize="9.5" fontWeight="500" fill="#0F766E">
              {awaitingVehicle ? "Awaiting tick" : isQuarantined ? (liveOilRounded !== null ? `Oil ${liveOilRounded} °C (${streamModeWord})` : "Oil N/A") : "RLS + 3-branch"}
            </text>

            <line
              x1="454"
              y1="27"
              x2="484"
              y2="27"
              stroke={isQuarantined ? "#D97706" : "#0D9488"}
              strokeWidth="1.6"
              strokeDasharray={isQuarantined ? "4 3" : undefined}
              markerEnd={isQuarantined ? "url(#arrowSlate)" : "url(#arrowTeal)"}
            />

            <rect
              x="488"
              y="6"
              width="110"
              height="42"
              rx="8"
              fill={isQuarantined ? "#FFFBEB" : "#ECFDF5"}
              stroke={isQuarantined ? "#F59E0B" : "#99F6E4"}
              strokeWidth="1.3"
            />
            <text x="543" y="23" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#0F172A">
              {showKafkaMeta ? "dispatch_ledger" : "C4: Ledger"}
            </text>
            <text x="543" y="38" textAnchor="middle" className="font-mono-tech" fontSize="9.5" fontWeight="600" fill={isQuarantined ? "#B45309" : "#0F766E"}>
              {awaitingVehicle ? "AWAITING TICK" : isLocked ? "LOCKED (0 sent)" : isInhibited ? "INHIBITED (0 sent)" : vehicle.id === "4012" ? "SUPPRESSED" : "AUTHORITATIVE"}
            </text>

            <path
              d="M 203 48 L 203 74 Q 203 80 209 80 L 236 80"
              fill="none"
              stroke={isQuarantined ? "#DC2626" : "#94A3B8"}
              strokeWidth="1.6"
              markerEnd={isQuarantined ? "url(#arrowRed)" : "url(#arrowSlate)"}
            />
            <rect
              x="240"
              y="67"
              width="265"
              height="24"
              rx="6"
              fill={isQuarantined ? "#FEF2F2" : "#F8FAFC"}
              stroke={isQuarantined ? "#FCA5A5" : "#CBD5E1"}
              strokeWidth="1.1"
            />
            <text
              x="372"
              y="82.5"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="9.4"
              fontWeight="600"
              fill={isQuarantined ? "#991B1B" : "#475569"}
            >
              {isQuarantined
                ? showKafkaMeta
                  ? `dlq_v1 P${liveDlqPart}: ${liveDlqTotal} SPN 110 errors`
                  : `Quarantine: ${liveDlqTotal} SPN 110 masked (P${liveDlqPart})`
                : observerSummary}
            </text>
          </svg>
        </div>

        <div className="hidden lg:block bg-[#E2E8F0] w-px h-full" aria-hidden />

        <div className="px-3.5 py-2.5 flex flex-col justify-between gap-2 bg-[#F8FAFC]/75 border-t lg:border-t-0 border-[#E2E8F0]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono-tech text-[10.5px] font-semibold text-[#0F172A]">
              {vehicle.j1939Pgn}
            </span>
            <span className="font-mono-tech text-[10px] text-[#475569]">
              8-byte CAN
            </span>
          </div>

          <div className="grid grid-cols-8 rounded-[7px] overflow-hidden border border-[#CBD5E1] bg-[#FFFFFF]">
            {displayBytes.map((cell, idx) => {
              const isFault = cell.role === "fault";
              const isUnused = cell.role === "unused";
              return (
                <div
                  key={cell.byteIndex}
                  className={`flex flex-col items-center py-1.5 ${
                    idx > 0 ? "border-l border-[#E2E8F0]" : ""
                  } ${isFault ? "bg-[#FEF2F2]" : ""}`}
                >
                  <span
                    className={`font-mono-tech text-[9.5px] leading-none mb-1 ${
                      isFault ? "text-[#B91C1C] font-semibold" : "text-[#475569]"
                    }`}
                  >
                    {cell.byteIndex}
                  </span>
                  <span
                    className={`font-mono-tech text-[11px] leading-none font-semibold ${
                      isFault
                        ? "text-[#DC2626]"
                        : isUnused
                          ? "text-[#94A3B8] font-normal"
                          : "text-[#0F172A]"
                    }`}
                  >
                    {cell.hex}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="space-y-0.5">
            <div className="font-mono-tech text-[9.6px] text-[#0F172A]">
              {displayCaption}
            </div>
            <div className="text-[10px] text-[#475569]">{displayMeta}</div>
          </div>
        </div>
      </div>
    </section>
  );
}
