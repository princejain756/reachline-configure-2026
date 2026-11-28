"use client";

import React, { useState } from "react";
import { ArrowRight, Lock, PhoneCall, CheckCircle2, X } from "lucide-react";
import {
  DISPATCH_OPTIONS_4109,
  formatIstClock,
  Option4109Id,
  VehicleId,
  VehiclePreviewState,
} from "@/lib/previewFixtures";
import { ThermalChart } from "@/components/ThermalChart";
import { HoldApproveButton } from "@/components/HoldApproveButton";
import { LiveReceipt, LiveVehicleAdvisory } from "@/lib/liveBridge";

interface DecisionCardProps {
  vehicle: VehiclePreviewState;
  selectedOption4109: Option4109Id;
  onSelectOption4109: (opt: Option4109Id) => void;
  advisorySent4109: boolean;
  advisoryPending4109?: boolean;
  clientCmdRttMs?: number | null;
  onSendAdvisory4109: () => void;
  liveReceipt4109?: LiveReceipt | null;
  liveAdvisory?: LiveVehicleAdvisory | null;
  truck4088Reconnected: boolean;
  onHoverKm: (km: number | null) => void;
  onSelectVehicle: (id: VehicleId) => void;
  traceOpen: boolean;
  onToggleTrace: () => void;
  clockSeconds: number;
}

export function DecisionCard({
  vehicle,
  selectedOption4109,
  onSelectOption4109,
  advisorySent4109,
  advisoryPending4109 = false,
  clientCmdRttMs = null,
  onSendAdvisory4109,
  liveReceipt4109,
  liveAdvisory,
  truck4088Reconnected,
  onHoverKm,
  onSelectVehicle,
  traceOpen,
  onToggleTrace,
  clockSeconds,
}: DecisionCardProps) {
  const [dialingBanner, setDialingBanner] = useState<string | null>(null);

  const is4109 = vehicle.id === "4109";
  const is4088 = vehicle.id === "4088";
  const is4088Locked = is4088 && !truck4088Reconnected;

  const activeOption =
    DISPATCH_OPTIONS_4109.find((o) => o.id === selectedOption4109) ??
    DISPATCH_OPTIONS_4109[0];

  const statusDot = is4109
    ? "#DC2626"
    : is4088Locked
      ? "#D97706"
      : "#0D9488";

  const triggerCall = () => {
    setDialingBanner(
      `Hands-free call: ${vehicle.driverName} (${vehicle.driverPhone})`
    );
  };

  return (
    <aside className="absolute top-5 left-5 w-[382px] max-w-[calc(100vw-40px)] rounded-[18px] bg-[#FFFFFF]/96 backdrop-blur-md border border-[#FFFFFF]/90 rl-float-card px-5 py-4 z-20 select-none">
      {/* Structured Header Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="h-[8px] w-[8px] rounded-full shrink-0"
            style={{ backgroundColor: statusDot }}
          />
          <span className="font-mono-tech text-[12px] font-semibold text-[#0F172A]">
            {vehicle.plate}
          </span>
          <span className="font-mono-tech text-[11px] text-[#475569]">
            {vehicle.chainageLabel}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono-tech text-[10.5px] text-[#475569]">
            {formatIstClock(clockSeconds)}
          </span>
          {!is4088Locked && (
            <button
              type="button"
              onClick={triggerCall}
              className="h-[24px] px-2.5 rounded-full border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#F1F5F9] text-[#0F172A] inline-flex items-center gap-1 text-[10.5px] font-medium transition-colors cursor-pointer"
              title={`Call driver ${vehicle.driverName} (${vehicle.driverPhone})`}
            >
              <PhoneCall className="w-2.5 h-2.5" strokeWidth={2} />
              <span>Call</span>
            </button>
          )}
        </div>
      </div>

      {dialingBanner && (
        <div className="mt-2 px-2.5 py-1.5 rounded-[8px] bg-[#F1F5F9] border border-[#CBD5E1] flex items-center justify-between gap-2 text-[11px] text-[#0F172A]">
          <span className="truncate font-mono-tech">{dialingBanner}</span>
          <button
            type="button"
            onClick={() => setDialingBanner(null)}
            className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
            aria-label="Dismiss call banner"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* VIEW 1: 4109 ACTIVE DECISION CARD */}
      {is4109 && (
        <div className="mt-2.5">
          <h1 className="text-[22px] font-semibold tracking-[-0.025em] leading-[1.15] text-[#0F172A]">
            {selectedOption4109 === "layby1"
              ? "Pull off at Ghat Turnout"
              : "Downshift Gear 2 to Sakleshpur"}
          </h1>

          {/* Structured 3-Column Tabular Key-Value Bar (live from Condense stream!) */}
          <div className="mt-2 grid grid-cols-3 divide-x divide-[#E2E8F0] rounded-[10px] bg-[#F8FAFC] border border-[#E2E8F0] py-1.5">
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                Coolant / Oil
              </div>
              <div className="font-mono-tech text-[11px] font-semibold text-[#DC2626] mt-0.5 whitespace-nowrap">
                {Math.round(vehicle.coolantC)}° <span className="text-[#334155] font-medium">/ {Math.round(vehicle.oilC)} °C</span>
              </div>
            </div>
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                Turnout ({Math.max(0, 2.05 - vehicle.corridorKm).toFixed(1)} km)
              </div>
              <div className="font-mono-tech text-[11.5px] font-semibold text-[#0F172A] mt-0.5 whitespace-nowrap">
                {liveAdvisory?.forecast
                  ? `${Math.floor(liveAdvisory.forecast.turnoutEtaSec / 60)}m ${String(liveAdvisory.forecast.turnoutEtaSec % 60).padStart(2, "0")}s`
                  : "2m 00s"}
              </div>
            </div>
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                110 °C Breach
              </div>
              <div className="font-mono-tech text-[11.5px] font-semibold text-[#0F172A] mt-0.5 whitespace-nowrap">
                {liveAdvisory?.forecast
                  ? `${Math.floor(liveAdvisory.forecast.breachEtaSec / 60)}m ${String(liveAdvisory.forecast.breachEtaSec % 60).padStart(2, "0")}s`
                  : "3m 20s"}
              </div>
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between text-[11px] text-[#334155] px-0.5">
            <span className="font-mono-tech font-medium">{vehicle.speedKmh} km/h</span>
            <span className="font-mono-tech">{vehicle.gearLabel}</span>
            <span className="font-mono-tech font-medium">{vehicle.gradeLabel} grade</span>
          </div>

          <div className="mt-2">
            <ThermalChart
              vehicleId="4109"
              selectedOption4109={selectedOption4109}
              truck4088Reconnected={truck4088Reconnected}
              onHoverKm={onHoverKm}
              liveForecast={liveAdvisory?.forecast ?? null}
            />
          </div>

          {/* Two Clean, Honest Tradeoff Options (live ODE totals & peaks from Condense C3!) */}
          {(() => {
            const liveOptA = liveAdvisory?.forecast?.options?.find((o) => o.id === "layby1");
            const liveOptB = liveAdvisory?.forecast?.options?.find((o) => o.id === "gear3");
            const peakA = liveOptA ? liveOptA.whole_maneuver_peak_c.toFixed(1) : "107.6";
            const totalMinA = liveOptA ? liveOptA.total_min : 17;
            const peakB = liveOptB ? Math.round(liveOptB.whole_maneuver_peak_c) : 107;
            const totalMinB = liveOptB ? liveOptB.total_min : 15;
            const marginB = Math.max(0, 110 - peakB);
            return (
          <div className="mt-2.5 space-y-1.5">
            <button
              type="button"
              onClick={() => onSelectOption4109("layby1")}
              className={`w-full text-left rounded-[10px] px-3 py-2 transition-all cursor-pointer border ${
                selectedOption4109 === "layby1"
                  ? "bg-[#EFFBF7] border-[#0D9488]/65 shadow-[inset_3px_0_0_#0D9488]"
                  : "bg-[#FFFFFF] border-[#CBD5E1] hover:bg-[#F8FAFC]"
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[#0F172A] leading-tight">
                  <span className="font-mono-tech text-[11.5px] mr-1.5 text-[#0F766E]">
                    A
                  </span>
                  Pull off at Ghat Turnout
                </span>
                <span className="font-mono-tech text-[11.5px] font-semibold text-[#0F172A] shrink-0">
                  {totalMinA}m total
                </span>
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-2 text-[10.5px] text-[#334155]">
                <span>Approach + fast-idle (1,150 rpm) + resume</span>
                <span className="font-mono-tech text-[10.5px] text-[#0F766E] font-semibold shrink-0">
                  {peakA} °C peak
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onSelectOption4109("gear3")}
              className={`w-full text-left rounded-[10px] px-3 py-2 transition-all cursor-pointer border ${
                selectedOption4109 === "gear3"
                  ? "bg-[#EFFBF7] border-[#0D9488]/65 shadow-[inset_3px_0_0_#0D9488]"
                  : "bg-[#FFFFFF] border-[#CBD5E1] hover:bg-[#F8FAFC]"
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[#0F172A] leading-tight">
                  <span className="font-mono-tech text-[11.5px] mr-1.5 text-[#475569]">
                    B
                  </span>
                  Downshift Gear 2 (1,780 rpm · ≤12 km/h)
                </span>
                <span className="font-mono-tech text-[11.5px] font-semibold text-[#334155] shrink-0">
                  {totalMinB}m total
                </span>
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-2 text-[10.5px]">
                <span className="text-[#92400E] font-medium">
                  Fan +39% surge; {marginB} °C derate margin
                </span>
                <span className="font-mono-tech text-[10.5px] text-[#334155] shrink-0">
                  {peakB} °C peak
                </span>
              </div>
            </button>
          </div>
            );
          })()}

          {/* Primary Hold-to-Send Obsidian Pill CTA */}
          <div className="mt-3">
            <HoldApproveButton
              label={advisoryPending4109 ? "Awaiting Condense Ledger..." : activeOption.ctaLabel}
              sentLabel={
                selectedOption4109 === "layby1"
                  ? "Turnout Advisory Dispatched"
                  : "Gear 2 Advisory Dispatched"
              }
              sentStatusBadge={
                liveAdvisory?.maneuver_phase === "cooling_at_turnout"
                  ? "Driver ACK · Cooling"
                  : liveAdvisory?.maneuver_phase === "climbing_gear3"
                    ? "Driver ACK · Gear 2"
                    : "ACK pending"
              }
              sent={advisorySent4109}
              onComplete={onSendAdvisory4109}
            />
            <div className="mt-1.5 text-center text-[11px] text-[#475569]">
              {advisoryPending4109
                ? "Submitted to adelev8-labs_dispatch_commands_v1..."
                : advisorySent4109
                  ? liveReceipt4109?.work_order_id
                    ? `Ledger ${liveReceipt4109.work_order_id} (${clientCmdRttMs ?? liveReceipt4109.e2e_cmd_ms} ms browser RTT)`
                    : "Sent to cab audio unit; awaiting driver confirmation"
                  : "Advisory only (no ECU actuation); hold 0.8s to dispatch"}
            </div>
          </div>

          <div className="mt-2 pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-[11px]">
            <span className="text-[10.5px] text-[#475569]">
              Synthetic corridor scenario
            </span>
            <button
              type="button"
              onClick={onToggleTrace}
              className="inline-flex items-center gap-1 font-semibold text-[#0F766E] hover:text-[#115E59] transition-colors shrink-0 cursor-pointer"
            >
              <span>{traceOpen ? "Hide Stream Trace" : "Stream Trace"}</span>
              <ArrowRight className="w-3 h-3" strokeWidth={2} />
            </button>
          </div>
        </div>
      )}

      {/* VIEW 2: 4088 ADVISORY LOCKED CARD (BOSCH SPN-LEVEL MASKING: LIVE BACKUP OIL 112 °C + NO BS-VI CAB GAUGE FALLACY!) */}
      {is4088 && (
        <div className="mt-2.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 className="text-[21px] font-semibold tracking-[-0.025em] leading-[1.15] text-[#0F172A]">
                {is4088Locked ? "Advisory locked" : "Telemetry restored"}
              </h1>
              <p className="mt-1 text-[11.5px] text-[#334155] leading-snug">
                {is4088Locked
                  ? "SPN 110 coolant reporting 0xFE error. Live SPN 175 oil backup active."
                  : "Valid SPN 110 coolant feed resumed (<1s). Advisory unlocked."}
              </p>
            </div>
            <div className="text-right shrink-0">
              <div
                className={`text-[24px] font-semibold leading-none tabular-nums ${
                  is4088Locked ? "text-[#D97706]" : "text-[#0D9488]"
                }`}
              >
                {is4088Locked ? `${vehicle.staleSeconds}s` : "1s"}
              </div>
              <div className="text-[10px] text-[#475569] mt-0.5">
                since valid
              </div>
            </div>
          </div>

          {/* Honest 2-Column Live Fallback Telemetry (SPN 175 Oil stays LIVE via SPN-level masking!) */}
          <div className="mt-2.5 grid grid-cols-2 divide-x divide-[#E2E8F0] rounded-[10px] bg-[#F8FAFC] border border-[#E2E8F0] py-1.5">
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                GPS live (1 Hz)
              </div>
              <div className="font-mono-tech text-[11px] font-semibold text-[#0F172A] mt-0.5">
                {vehicle.chainageLabel} ({Math.round(vehicle.speedKmh)} km/h)
              </div>
            </div>
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                Backup Oil (SPN 175 live)
              </div>
              <div className="font-mono-tech text-[11px] font-semibold text-[#0F766E] mt-0.5">
                {Math.round(vehicle.oilC)} °C (nominal)
              </div>
            </div>
          </div>

          {/* Strictly Linear 61-Second Coolant History SVG */}
          <div className="mt-2.5">
            <ThermalChart
              vehicleId="4088"
              selectedOption4109={selectedOption4109}
              truck4088Reconnected={truck4088Reconnected}
              onHoverKm={onHoverKm}
              staleSeconds4088={vehicle.staleSeconds}
              oilC4088={vehicle.oilC}
            />
          </div>

          {/* Primary Voice Fallback CTA (clean, Bosch-honest: no fake single-click BS-VI cab gauge override!) */}
          <div className="mt-3 space-y-2">
            <button
              type="button"
              onClick={triggerCall}
              className="h-[42px] w-full rounded-full bg-[#0F172A] hover:bg-[#1E293B] text-[#FFFFFF] px-4 flex items-center justify-between transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2 text-[12.5px] font-medium">
                <PhoneCall className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Call Driver</span>
              </span>
              <span className="font-mono-tech text-[11.5px] text-[#CBD5E1]">
                {vehicle.driverPhone}
              </span>
            </button>

            <div className="rounded-[10px] bg-[#FFFBEB] border border-[#FDE68A] px-3 py-2 text-[11px] text-[#92400E] leading-snug">
              Automated thermal advisories remain locked until valid SPN 110
              recovers (&lt;15s age). Monitor live SPN 175 oil temperature until
              Bay 2 arrival (~4m 45s).
            </div>

            <div className="flex items-center justify-center gap-1.5 text-[10.5px] text-[#475569]">
              {is4088Locked ? (
                <>
                  <Lock className="w-3 h-3 text-[#64748B]" strokeWidth={2} />
                  <span>Fail-closed policy active; 0 advisories emitted</span>
                </>
              ) : (
                <>
                  <CheckCircle2
                    className="w-3 h-3 text-[#0D9488]"
                    strokeWidth={2}
                  />
                  <span className="text-[#0F766E] font-medium">
                    Valid SPN 110 feed restored, advisory unlocked
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="mt-2 pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-[11px]">
            <span className="font-mono-tech text-[10.5px] text-[#475569]">
              ETA Bay 2: ~4m 45s
            </span>
            <button
              type="button"
              onClick={onToggleTrace}
              className="inline-flex items-center gap-1 font-semibold text-[#0F766E] hover:text-[#115E59] transition-colors shrink-0 cursor-pointer"
            >
              <span>{traceOpen ? "Hide Stream Trace" : "Stream Trace"}</span>
              <ArrowRight className="w-3 h-3" strokeWidth={2} />
            </button>
          </div>
        </div>
      )}

      {/* VIEW 3: 4012 PARKED AT BAY 1 (HOT-SOAK SUPPRESSED CONTROL) */}
      {!is4109 && !is4088 && (
        <div className="mt-2.5">
          <h1 className="text-[21px] font-semibold tracking-[-0.025em] text-[#0F172A]">
            Hot-soak suppressed ({Math.round(vehicle.coolantC)} °C)
          </h1>
          <p className="mt-1 text-[11.5px] text-[#334155] leading-snug">
            Parked in Neutral at {vehicle.chainageLabel} ({Math.round(vehicle.speedKmh)} km/h, Oil {Math.round(vehicle.oilC)} °C). Legacy ≥104 °C red alarm suppressed (0 advisories).
          </p>
          <div className="mt-3">
            <ThermalChart
              vehicleId="4012"
              selectedOption4109={selectedOption4109}
              truck4088Reconnected={truck4088Reconnected}
              onHoverKm={onHoverKm}
              coolantC4012={vehicle.coolantC}
            />
          </div>
          <button
            type="button"
            onClick={() => onSelectVehicle("4109")}
            className="mt-3 h-[38px] w-full rounded-full bg-[#0F172A] hover:bg-[#1E293B] text-[#FFFFFF] text-[12px] font-medium cursor-pointer"
          >
            Return to Active Climb (4109)
          </button>
        </div>
      )}
    </aside>
  );
}
