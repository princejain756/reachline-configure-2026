"use client";

import React, { useState } from "react";
import { X } from "lucide-react";
import { VehiclePreviewState } from "@/lib/previewFixtures";
import { LiveMetrics, LiveVehicleAdvisory } from "@/lib/liveBridge";

interface CondenseTraceDrawerProps {
  open: boolean;
  onClose: () => void;
  vehicle: VehiclePreviewState;
  truck4088Reconnected: boolean;
  liveMetrics?: LiveMetrics | null;
  liveAdvisory?: LiveVehicleAdvisory | null;
  liveConnected?: boolean;
}

export function CondenseTraceDrawer({
  open,
  onClose,
  vehicle,
  truck4088Reconnected,
  liveMetrics,
  liveAdvisory,
  liveConnected = false,
}: CondenseTraceDrawerProps) {
  const [inspectFrame, setInspectFrame] = useState<"fault" | "lastValid">(
    "fault"
  );
  const [showKafkaMeta, setShowKafkaMeta] = useState(false);

  if (!open) return null;

  const isQuarantined = vehicle.id === "4088" && !truck4088Reconnected;
  const showingValidSnapshot =
    isQuarantined && inspectFrame === "lastValid" && !!vehicle.j1939ValidBytes;

  const liveNormPart = liveAdvisory?.kafka_trace?.norm_partition ?? liveMetrics?.offsets?.norm?.p ?? 0;
  const liveNormOffset = liveAdvisory?.kafka_trace?.norm_offset ?? liveMetrics?.offsets?.norm?.o ?? null;
  const liveDlqOffset = liveMetrics?.offsets?.dlq?.o ?? null;
  const liveDlqTotal = liveAdvisory?.gate_metrics?.dlq_count_vehicle ?? liveMetrics?.dlq_total ?? 20;
  const liveP50 = liveMetrics?.pipeline_latency?.p50_ms;
  const liveP95 = liveMetrics?.pipeline_latency?.p95_ms;

  const liveBytesHex = liveAdvisory?.j1939?.bytes_hex;
  const hasLiveBytes =
    liveConnected && !showingValidSnapshot && Array.isArray(liveBytesHex) && liveBytesHex.length === 8;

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
    : vehicle.id === "4088" && truck4088Reconnected
      ? [
          { byteIndex: "B1", hex: "8B", role: "data" as const },
          ...vehicle.j1939Bytes.slice(1),
        ]
      : showingValidSnapshot
        ? vehicle.j1939ValidBytes!
        : vehicle.j1939Bytes;

  const liveOilRounded = Math.round(liveAdvisory?.oil_c ?? vehicle.oilC);
  const liveFuelRounded = Math.round(liveAdvisory?.fuel_c ?? 62);
  const liveCoolRounded = Math.round(liveAdvisory?.coolant_c ?? vehicle.coolantC);

  const displayCaption = hasLiveBytes
    ? isQuarantined
      ? `B1=0xFE (Error masked)  |  Fuel ${liveFuelRounded} °C  |  Oil ${liveOilRounded} °C live`
      : `SPN 110: ${liveCoolRounded} °C  |  Fuel: ${liveFuelRounded} °C  |  Oil: ${liveOilRounded} °C`
    : vehicle.id === "4088" && truck4088Reconnected
      ? `B1=0x8B (99 °C valid)  |  Fuel ${liveFuelRounded} °C  |  Oil ${liveOilRounded} °C`
      : showingValidSnapshot
        ? vehicle.j1939ValidCaption!
        : vehicle.j1939Caption;

  const displayMeta = showingValidSnapshot
    ? showKafkaMeta
      ? `Part ${liveNormPart}  Offset ${liveNormOffset ?? "17,960"} (adelev8-labs_norm_telemetry_v1)`
      : "Last valid SPN 110 accepted at 14:02:41 IST"
    : isQuarantined
      ? showKafkaMeta
        ? liveConnected && liveDlqOffset != null
          ? `Part 0  Offset ${liveDlqOffset} (adelev8-labs_dlq_v1)  ${liveDlqTotal} masked`
          : "Part 0  Offsets 94-113 (adelev8-labs_dlq_v1)  14:02:42-14:03:01"
        : `SPN 110 masked (${liveDlqTotal}×); SPN 174/175 forwarded live`
      : showKafkaMeta
        ? liveConnected && liveNormOffset != null
          ? `Part ${liveNormPart}  Offset ${liveNormOffset} (adelev8-labs_norm_telemetry_v1)`
          : "Part 0  Offset 48,192 (adelev8-labs_norm_telemetry_v1)  14:03:00"
        : "All PGN 65262 signals accepted live (0 drops)";

  return (
    <section
      aria-label="Stream Trace Inspector"
      className="absolute left-[418px] right-5 bottom-[78px] rounded-[16px] bg-[#FFFFFF]/96 backdrop-blur-md border border-[#FFFFFF]/90 rl-float-card z-25 flex flex-col overflow-hidden select-none"
    >
      {/* Clean Header Strip (zero false DM1 FMI 3 badge!) */}
      <div className="h-[36px] shrink-0 bg-[#F8FAFC]/90 border-b border-[#E2E8F0] px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-[12px] font-semibold text-[#0F172A]">
            Condense Stream Trace
          </span>
          <span className="font-mono-tech text-[11px] font-medium text-[#334155]">
            {vehicle.plate}
          </span>
          {isQuarantined && (
            <span className="font-mono-tech text-[10.5px] font-semibold text-[#B91C1C]">
              SPN 110 = 0xFE (Error)
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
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
            {liveConnected && liveP50 != null
              ? `e2e p50 ${liveP50} ms / p95 ${liveP95 ?? liveP50} ms`
              : "Gate p95: 4 ms"}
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

      {/* Body Split: True SVG Vector Pipeline DAG (ZERO CSS border hacks or ASCII hyphens!) | Raw J1939 Hex */}
      <div className="grid grid-cols-[1fr_1px_298px]">
        <div className="px-4 py-2.5 flex flex-col justify-between gap-1.5 min-w-0">
          {/* True Vector SVG Pipeline DAG */}
          <svg
            viewBox="0 0 600 94"
            className="w-full h-auto block select-none"
            role="img"
            aria-label="Condense SPN-level telemetry validation pipeline"
          >
            <defs>
              <marker
                id="arrowSlate"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#64748B" />
              </marker>
              <marker
                id="arrowTeal"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#0D9488" />
              </marker>
              <marker
                id="arrowRed"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#DC2626" />
              </marker>
            </defs>

            {/* Node 1: ECU CAN */}
            <rect
              x="2"
              y="8"
              width="98"
              height="38"
              rx="8"
              fill="#F8FAFC"
              stroke="#CBD5E1"
              strokeWidth="1.2"
            />
            <text
              x="51"
              y="24"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="10.5"
              fontWeight="600"
              fill="#0F172A"
            >
              {showKafkaMeta ? "can.j1939" : "ECU CAN"}
            </text>
            <text
              x="51"
              y="38"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="9.5"
              fontWeight="500"
              fill="#0F766E"
            >
              1 Hz live
            </text>

            {/* Edge 1 -> 2 */}
            <line
              x1="100"
              y1="27"
              x2="132"
              y2="27"
              stroke="#64748B"
              strokeWidth="1.6"
              markerEnd="url(#arrowSlate)"
            />

            {/* Node 2: Validation Gate (SPN-level mask) */}
            <rect
              x="136"
              y="6"
              width="134"
              height="42"
              rx="8"
              fill="#FFFFFF"
              stroke={isQuarantined ? "#DC2626" : "#CBD5E1"}
              strokeWidth="1.3"
            />
            <text
              x="203"
              y="23"
              textAnchor="middle"
              fontSize="10.5"
              fontWeight="600"
              fill="#0F172A"
            >
              {showKafkaMeta ? "spn.gate" : "SPN Validation Gate"}
            </text>
            <text
              x="203"
              y="38"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="9.5"
              fontWeight="600"
              fill={isQuarantined ? "#B91C1C" : "#0F766E"}
            >
              {isQuarantined ? `MASK SPN 110 (${liveDlqTotal}×)` : "PASS ALL SPNs"}
            </text>

            {/* Edge 2 -> 3 (Clean Feed receives live SPN 174/175 even when SPN 110 is masked!) */}
            <line
              x1="270"
              y1="27"
              x2="342"
              y2="27"
              stroke="#0D9488"
              strokeWidth="1.7"
              markerEnd="url(#arrowTeal)"
            />
            <text
              x="306"
              y="18"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="8.4"
              fontWeight="600"
              fill="#0F766E"
            >
              {isQuarantined ? "Oil/Fuel 1Hz" : "All 1 Hz"}
            </text>

            {/* Node 3: Clean Feed */}
            <rect
              x="342"
              y="8"
              width="112"
              height="38"
              rx="8"
              fill="#ECFDF5"
              stroke="#99F6E4"
              strokeWidth="1.2"
            />
            <text
              x="398"
              y="24"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="10.5"
              fontWeight="600"
              fill="#0F172A"
            >
              {showKafkaMeta ? "clean.telem" : "Clean Feed"}
            </text>
            <text
              x="398"
              y="38"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="9.5"
              fontWeight="500"
              fill="#0F766E"
            >
              {isQuarantined ? `Oil ${liveOilRounded} °C live` : "All live"}
            </text>

            {/* Edge 3 -> 4 */}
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

            {/* Node 4: Advisory Policy */}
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
            <text
              x="543"
              y="23"
              textAnchor="middle"
              fontSize="10.5"
              fontWeight="600"
              fill="#0F172A"
            >
              {showKafkaMeta ? "ledger.adv" : "Advisory Policy"}
            </text>
            <text
              x="543"
              y="38"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="9.5"
              fontWeight="600"
              fill={isQuarantined ? "#B45309" : "#0F766E"}
            >
              {isQuarantined ? "LOCKED (0 sent)" : "READY"}
            </text>

            {/* True Vector Quarantine Branch anchored directly to BOTTOM CENTER of Validation Gate (x=203)! */}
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
              width="218"
              height="24"
              rx="6"
              fill={isQuarantined ? "#FEF2F2" : "#F8FAFC"}
              stroke={isQuarantined ? "#FCA5A5" : "#CBD5E1"}
              strokeWidth="1.1"
            />
            <text
              x="349"
              y="82.5"
              textAnchor="middle"
              className="font-mono-tech"
              fontSize="9.8"
              fontWeight="600"
              fill={isQuarantined ? "#991B1B" : "#475569"}
            >
              {isQuarantined
                ? showKafkaMeta
                  ? `dlq.v1: ${liveDlqTotal} SPN 110 errors`
                  : `Quarantine: ${liveDlqTotal} SPN 110 masked`
                : liveAdvisory?.observer_state
                  ? `RLS UA=${liveAdvisory.observer_state.ua_scale_est} · RMSE ${liveAdvisory.observer_state.rmse_c} °C · reord ${liveAdvisory.observer_state.reordered_frames}`
                  : "Quarantine: 0 masked"}
            </text>
          </svg>

          {/* Compact Frame Switcher Row (clean tabular segmented control) */}
          {isQuarantined && (
            <div className="flex items-center justify-between pt-0.5 text-[10px]">
              <span className="text-[#475569]">
                Inspect PGN 65262 frame snapshot:
              </span>
              <div className="inline-flex items-center rounded-[7px] border border-[#CBD5E1] bg-[#F8FAFC] p-0.5">
                <button
                  type="button"
                  onClick={() => setInspectFrame("lastValid")}
                  className={`px-2 py-0.5 rounded-[5px] font-mono-tech transition-colors cursor-pointer ${
                    inspectFrame === "lastValid"
                      ? "bg-[#0F172A] text-[#FFFFFF] font-semibold"
                      : "text-[#334155] hover:text-[#0F172A]"
                  }`}
                >
                  14:02:41 Valid
                </button>
                <button
                  type="button"
                  onClick={() => setInspectFrame("fault")}
                  className={`px-2 py-0.5 rounded-[5px] font-mono-tech transition-colors cursor-pointer ${
                    inspectFrame === "fault"
                      ? "bg-[#DC2626] text-[#FFFFFF] font-semibold"
                      : "text-[#334155] hover:text-[#0F172A]"
                  }`}
                >
                  14:02:42 Fault
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="bg-[#E2E8F0] w-px h-full" aria-hidden />

        {/* Right: Authentic SAE J1939-71 PGN 65262 8-Byte Frame */}
        <div className="px-3.5 py-2.5 flex flex-col justify-between bg-[#F8FAFC]/75">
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
                      isFault
                        ? "text-[#B91C1C] font-semibold"
                        : "text-[#475569]"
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
            <div className="font-mono-tech text-[9.8px] text-[#0F172A]">
              {displayCaption}
            </div>
            <div className="text-[10px] text-[#475569]">{displayMeta}</div>
          </div>
        </div>
      </div>
    </section>
  );
}
