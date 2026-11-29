"use client";

import React, { useEffect, useState } from "react";
import { ArrowRight, Lock, Radio, CheckCircle2, X, AlertTriangle } from "lucide-react";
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
  dispatchError4109?: string | null;
  clientCmdRttMs?: number | null;
  onSendAdvisory4109: () => void;
  liveReceipt4109?: LiveReceipt | null;
  liveAdvisory?: LiveVehicleAdvisory | null;
  liveConnected?: boolean;
  recordedActive?: boolean;
  truck4088Reconnected: boolean;
  onHoverKm: (km: number | null) => void;
  onSelectVehicle: (id: VehicleId) => void;
  traceOpen: boolean;
  onToggleTrace: () => void;
  clockSeconds: number;
}

function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "—";
  const sign = sec < 0 ? "-" : "";
  const abs = Math.abs(Math.round(sec));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${sign}${m}m ${String(s).padStart(2, "0")}s`;
}

export function DecisionCard({
  vehicle,
  selectedOption4109,
  onSelectOption4109,
  advisorySent4109,
  advisoryPending4109 = false,
  dispatchError4109 = null,
  clientCmdRttMs = null,
  onSendAdvisory4109,
  liveReceipt4109,
  liveAdvisory,
  liveConnected = false,
  recordedActive = false,
  truck4088Reconnected,
  onHoverKm,
  onSelectVehicle,
  traceOpen,
  onToggleTrace,
  clockSeconds,
}: DecisionCardProps) {
  const [radioBanner, setRadioBanner] = useState<string | null>(null);

  useEffect(() => {
    setRadioBanner(null);
  }, [vehicle.id]);

  const is4109 = vehicle.id === "4109";
  const is4088 = vehicle.id === "4088";
  const hasStreamData = liveConnected || recordedActive;
  const awaitingVehicle = hasStreamData && !liveAdvisory;
  const is4088Locked = is4088 && !truck4088Reconnected && !awaitingVehicle;

  const activeOptionMeta =
    DISPATCH_OPTIONS_4109.find((o) => o.id === selectedOption4109) ??
    DISPATCH_OPTIONS_4109[0];

  const forecast = liveAdvisory?.forecast ?? null;
  const liveOptA = forecast?.options?.find((o) => o.id === "layby1");
  const liveOptB = forecast?.options?.find((o) => o.id === "gear3");
  // Fail closed when live/recorded stream is active and an option is absent from C3 forecast
  const optAEligible = liveOptA ? liveOptA.eligible : !hasStreamData;
  const optBEligible = liveOptB ? liveOptB.eligible : !hasStreamData;
  const selectedOptEligible = selectedOption4109 === "layby1" ? optAEligible : optBEligible;
  const isCritical = (liveAdvisory?.status_kind ?? vehicle.statusKind) === "critical";
  const selectedOptReason =
    selectedOption4109 === "layby1"
      ? liveOptA?.ineligible_reason
      : liveOptB?.ineligible_reason;

  const statusDot = awaitingVehicle
    ? "#64748B"
    : is4109
      ? liveAdvisory?.status_kind === "bay"
        ? "#0D9488"
        : "#DC2626"
      : is4088Locked
        ? "#D97706"
        : "#0D9488";

  const triggerRadio = () => {
    setRadioBanner(
      `Sim cab voice alert: ${vehicle.driverName} (${vehicle.driverPhone})`
    );
  };

  const headline4109 = awaitingVehicle
    ? recordedActive && !liveConnected
      ? "Awaiting recorded telemetry"
      : "Awaiting live telemetry"
    : liveAdvisory?.headline ||
      (selectedOption4109 === "layby1"
        ? "Pull off at Ghat Turnout"
        : "Downshift Gear 2 to Sakleshpur");

  const turnoutPassed = Boolean(forecast?.turnoutPassed);
  const turnoutDistKm = forecast?.turnoutDistKm ?? Math.max(0, 2.05 - vehicle.corridorKm);
  const hasBreach = forecast ? forecast.breachEtaSec !== null : !hasStreamData;

  const liveOilC = hasStreamData
    ? liveAdvisory
      ? (liveAdvisory.oil_c ?? null)
      : null
    : vehicle.oilC;
  const isRecordedStream = recordedActive && !liveConnected;
  const streamModeWord = liveConnected ? "live" : recordedActive ? "recorded" : "preview";

  const ctaDisabled = !liveConnected || !isCritical || !selectedOptEligible || advisoryPending4109;
  const ctaDisabledBadge = !liveConnected
    ? recordedActive
      ? "Read-only"
      : "Offline"
    : !isCritical
      ? "Nominal"
      : !selectedOptEligible
        ? "Ineligible"
        : "Pending";

  const ctaLabel = !liveConnected
    ? recordedActive
      ? "Recorded Condense Run (Read-Only)"
      : "Condense Live Required to Dispatch"
    : advisoryPending4109
      ? "Awaiting Condense Ledger..."
      : !isCritical
        ? "Standby (Critical Thermal Required)"
        : !selectedOptEligible
          ? selectedOption4109 === "layby1" && optBEligible
            ? "Turnout Ineligible (Select Gear 2)"
            : "Withhold (No Safe Reach)"
          : activeOptionMeta.ctaLabel;

  return (
    <aside
      className={`absolute left-3 right-3 bottom-[142px] sm:bottom-[112px] max-h-[calc(100dvh-196px)] sm:max-h-[68dvh] overflow-y-auto md:top-[56px] md:bottom-auto md:left-3 md:right-auto md:w-[372px] md:max-h-[calc(100dvh-132px)] lg:top-5 lg:left-5 lg:w-[382px] lg:max-h-[calc(100dvh-88px)] rounded-[18px] bg-[#FFFFFF]/96 backdrop-blur-md border border-[#FFFFFF]/90 rl-float-card px-4 lg:px-5 py-2 md:py-3.5 lg:py-4 z-20 select-none ${
        traceOpen ? "hidden lg:block" : ""
      }`}
    >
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
            {awaitingVehicle ? "Awaiting..." : vehicle.chainageLabel}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono-tech text-[10.5px] text-[#475569]">
            {formatIstClock(clockSeconds)}
          </span>
          {!is4088Locked && (
            <button
              type="button"
              onClick={triggerRadio}
              className="h-[24px] px-2.5 rounded-full border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#F1F5F9] text-[#0F172A] inline-flex items-center gap-1 text-[10.5px] font-medium transition-colors cursor-pointer"
              title={`Simulated cab voice channel: ${vehicle.driverPhone}`}
            >
              <Radio className="w-2.5 h-2.5" strokeWidth={2} />
              <span>Radio</span>
            </button>
          )}
        </div>
      </div>

      {radioBanner && (
        <div className="mt-2 px-2.5 py-1.5 rounded-[8px] bg-[#F1F5F9] border border-[#CBD5E1] flex items-center justify-between gap-2 text-[11px] text-[#0F172A]">
          <span className="truncate font-mono-tech">{radioBanner}</span>
          <button
            type="button"
            onClick={() => setRadioBanner(null)}
            className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
            aria-label="Dismiss radio banner"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* VIEW 1: 4109 ACTIVE DECISION CARD */}
      {is4109 && (
        <div className="mt-1.5 md:mt-2.5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-[17px] md:text-[20px] font-semibold tracking-[-0.025em] leading-[1.15] text-[#0F172A]">
              {headline4109}
            </h1>
          </div>

          {/* Structured 3-Column Tabular Key-Value Bar (strictly live/recorded data) */}
          <div className="mt-1.5 md:mt-2 grid grid-cols-3 divide-x divide-[#E2E8F0] rounded-[10px] bg-[#F8FAFC] border border-[#E2E8F0] py-1 md:py-1.5">
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                Coolant / Oil
              </div>
              <div className="font-mono-tech text-[11px] font-semibold text-[#DC2626] mt-0.5 whitespace-nowrap">
                {awaitingVehicle ? "N/A" : vehicle.coolantC !== null ? `${Math.round(vehicle.coolantC)}°` : "N/A"}{" "}
                <span className="text-[#334155] font-medium">
                  / {liveOilC !== null && liveOilC !== undefined ? `${Math.round(liveOilC)} °C` : "N/A"}
                </span>
              </div>
            </div>
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                {awaitingVehicle ? "Turnout" : turnoutPassed ? "Ghat Turnout" : `Turnout (${turnoutDistKm.toFixed(2)} km)`}
              </div>
              <div className="font-mono-tech text-[11.5px] font-semibold text-[#0F172A] mt-0.5 whitespace-nowrap">
                {turnoutPassed
                  ? "Passed"
                  : forecast
                    ? formatDuration(forecast.turnoutEtaSec)
                    : hasStreamData
                      ? "N/A"
                      : "2m 24s"}
              </div>
            </div>
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                110 °C Limit
              </div>
              <div
                className={`font-mono-tech text-[11.5px] font-semibold mt-0.5 whitespace-nowrap ${
                  hasBreach ? "text-[#B91C1C]" : "text-[#0F766E]"
                }`}
              >
                {forecast
                  ? hasBreach
                    ? formatDuration(forecast.breachEtaSec)
                    : "No breach"
                  : hasStreamData
                    ? "N/A"
                    : "2m 35s"}
              </div>
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between text-[11px] text-[#334155] px-0.5">
            <span className="font-mono-tech font-medium">
              {awaitingVehicle ? "-- km/h" : `${vehicle.speedKmh} km/h`}
            </span>
            <span className="font-mono-tech">
              {awaitingVehicle ? "--" : vehicle.gearLabel}
            </span>
            <span className="font-mono-tech font-medium">
              {awaitingVehicle ? "Awaiting..." : vehicle.gradeLabel}
              {!awaitingVehicle && forecast?.marginSec != null && !turnoutPassed
                ? ` · ${forecast.marginSec >= 0 ? "+" : ""}${forecast.marginSec}s margin`
                : ""}
            </span>
          </div>

          <div className="mt-2">
            <ThermalChart
              vehicleId="4109"
              selectedOption4109={selectedOption4109}
              truck4088Reconnected={truck4088Reconnected}
              onHoverKm={onHoverKm}
              liveForecast={forecast}
              speedKmh4109={vehicle.speedKmh}
              corridorKm4109={vehicle.corridorKm}
              hasStreamData={hasStreamData}
              recordedActive={isRecordedStream}
              optAEligible={optAEligible}
              optBEligible={optBEligible}
            />
          </div>

          {/* Two Authoritative Tradeoff Options (explicit eligibility from Condense C3 ODE!) */}
          {(() => {
            const peakA = liveOptA
              ? liveOptA.whole_maneuver_peak_c.toFixed(1)
              : hasStreamData
                ? null
                : "109.6";
            const totalMinA = liveOptA?.total_min;
            const peakB = liveOptB
              ? liveOptB.whole_maneuver_peak_c.toFixed(1)
              : hasStreamData
                ? null
                : "105.2";
            const totalMinB = liveOptB?.total_min ?? (hasStreamData ? null : 16);
            const targetRpmB = liveOptB?.target_rpm ?? 1526;
            const fanDeltaB = liveOptB?.fan_delta_pct ?? 10;
            const marginB = peakB !== null ? Math.max(0, 110 - Number(peakB)).toFixed(1) : "0.0";

            return (
              <div className="mt-1.5 md:mt-2.5 space-y-1 md:space-y-1.5">
                <button
                  type="button"
                  onClick={() => onSelectOption4109("layby1")}
                  className={`w-full text-left rounded-[10px] px-3 py-1.5 md:py-2 transition-all cursor-pointer border ${
                    !optAEligible
                      ? selectedOption4109 === "layby1"
                        ? "bg-[#FEF2F2] border-[#FCA5A5] shadow-[inset_3px_0_0_#DC2626]"
                        : "bg-[#F8FAFC] border-[#E2E8F0] opacity-75 hover:opacity-95"
                      : selectedOption4109 === "layby1"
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
                    <span
                      className={`font-mono-tech text-[10.5px] font-semibold shrink-0 ${
                        optAEligible ? "text-[#0F172A]" : "text-[#B91C1C]"
                      }`}
                    >
                      {optAEligible && totalMinA != null ? `${totalMinA}m total` : "Ineligible"}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-start justify-between gap-2 text-[10.5px] text-[#334155]">
                    <span className="leading-snug">
                      {optAEligible
                        ? "Approach + fast-idle (1,150 rpm -> 90 °C) + resume"
                        : liveOptA?.ineligible_reason ||
                          (hasStreamData ? "Forecast inactive" : "Exceeds 110 °C limit before turnout")}
                    </span>
                    <span
                      className={`font-mono-tech text-[10.5px] font-semibold shrink-0 ${
                        optAEligible ? "text-[#0F766E]" : "text-[#B91C1C]"
                      }`}
                    >
                      {turnoutPassed ? "Passed" : peakA !== null ? `${peakA} °C peak` : "N/A"}
                    </span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onSelectOption4109("gear3")}
                  className={`w-full text-left rounded-[10px] px-3 py-1.5 md:py-2 transition-all cursor-pointer border ${
                    !optBEligible
                      ? "bg-[#FEF2F2] border-[#FCA5A5]"
                      : selectedOption4109 === "gear3"
                        ? "bg-[#EFFBF7] border-[#0D9488]/65 shadow-[inset_3px_0_0_#0D9488]"
                        : "bg-[#FFFFFF] border-[#CBD5E1] hover:bg-[#F8FAFC]"
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[#0F172A] leading-tight">
                      <span className="font-mono-tech text-[11.5px] mr-1.5 text-[#475569]">
                        B
                      </span>
                      Downshift Gear 2 ({targetRpmB.toLocaleString("en-US")} rpm · ≤11 km/h)
                    </span>
                    <span className="font-mono-tech text-[11px] font-semibold text-[#334155] shrink-0">
                      {optBEligible && totalMinB != null ? `${totalMinB}m total` : "Ineligible"}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-start justify-between gap-2 text-[10.5px]">
                    <span className={optBEligible ? "text-[#0F766E] font-medium leading-snug" : "text-[#B91C1C] leading-snug"}>
                      {optBEligible
                        ? liveAdvisory?.maneuver_phase === "climbing_gear2" && fanDeltaB === 0
                          ? `Active Gear 2 cooling; ${marginB} °C margin`
                          : `SPN 975 fan ${fanDeltaB >= 0 ? "+" : ""}${fanDeltaB}%; ${marginB} °C margin`
                        : liveOptB?.ineligible_reason ||
                          (hasStreamData ? "Forecast inactive" : "Exceeds 110 °C limit")}
                    </span>
                    <span className="font-mono-tech text-[10.5px] text-[#334155] shrink-0">
                      {peakB !== null ? `${peakB} °C peak` : "N/A"}
                    </span>
                  </div>
                </button>
              </div>
            );
          })()}

          {/* Primary Hold-to-Send Obsidian Pill CTA */}
          <div className="mt-1.5 md:mt-3">
            <HoldApproveButton
              label={ctaLabel}
              sentLabel={
                (liveAdvisory?.approved_option || selectedOption4109) === "layby1"
                  ? "Turnout Advisory Dispatched"
                  : "Gear 2 Advisory Dispatched"
              }
              sentStatusBadge={
                liveAdvisory?.maneuver_phase === "cooling_at_turnout"
                  ? "Sim ACK · Cooling"
                  : liveAdvisory?.maneuver_phase === "climbing_gear2"
                    ? "Sim ACK · Gear 2"
                    : liveAdvisory?.maneuver_phase === "approaching_turnout"
                      ? "Sim ACK · En route"
                      : "Sim ACK pending"
              }
              sent={advisorySent4109}
              disabled={ctaDisabled}
              disabledBadge={ctaDisabledBadge}
              onComplete={onSendAdvisory4109}
              holdKey={`${liveAdvisory?.run_id ?? "static"}:${selectedOption4109}`}
            />
            {dispatchError4109 ? (
              <div className="mt-1.5 px-2 py-1 rounded-[6px] bg-[#FEF2F2] border border-[#FECACA] text-[10.5px] text-[#B91C1C] flex items-center gap-1.5">
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span className="truncate">{dispatchError4109}</span>
              </div>
            ) : (
              <div className="mt-1 md:mt-1.5 text-center text-[10.5px] md:text-[11px] text-[#475569]">
                {advisoryPending4109
                  ? "Waiting for matching Condense ledger receipt..."
                  : advisorySent4109
                    ? liveReceipt4109?.work_order_id
                      ? `Ledger ${liveReceipt4109.work_order_id} (${
                          clientCmdRttMs != null
                            ? `${clientCmdRttMs} ms browser RTT`
                            : liveReceipt4109.e2e_cmd_ms != null
                              ? `${liveReceipt4109.e2e_cmd_ms} ms ledger`
                              : "ledger confirmed"
                        } · ${
                          liveAdvisory?.maneuver_phase === "climbing_gear2" ||
                          liveAdvisory?.maneuver_phase === "approaching_turnout" ||
                          liveAdvisory?.maneuver_phase === "cooling_at_turnout"
                            ? "sim cab ACK"
                            : "awaiting sim ACK"
                        })`
                      : `Active work order ${liveAdvisory?.approved_work_order_id || ""}`
                    : !isCritical
                      ? "Standby: dispatch unlocks only during critical climb"
                      : !selectedOptEligible && selectedOptReason
                        ? `Blocked fail-closed: ${selectedOptReason}`
                        : "Dispatcher console -> voice cab advisory (no ECU actuation)"}
              </div>
            )}
          </div>

          <div className="mt-1 pt-1 md:mt-2 md:pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-[11px]">
            <span className="text-[10.5px] text-[#475569]">
              {liveConnected
                ? "Simulated fleet · Live Condense Core"
                : recordedActive
                  ? "Recorded Condense run (read-only)"
                  : "Offline preview (read-only)"}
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

      {/* VIEW 2: 4088 ADVISORY LOCKED CARD */}
      {is4088 && (
        <div className="mt-2.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 className="text-[21px] font-semibold tracking-[-0.025em] leading-[1.15] text-[#0F172A]">
                {awaitingVehicle
                  ? recordedActive
                    ? "Awaiting recorded telemetry"
                    : "Awaiting live telemetry"
                  : is4088Locked
                    ? liveAdvisory?.advisory_locked === false
                      ? "SPN 110 invalid (inhibited)"
                      : "Advisory locked"
                    : "Telemetry restored"}
              </h1>
              <p className="mt-1 text-[11.5px] text-[#334155] leading-snug">
                {awaitingVehicle
                  ? recordedActive
                    ? "No KA-19-AC-4088 record in the first captured second; advance replay to inspect."
                    : "Waiting for next KA-19-AC-4088 frame from Condense stream."
                  : is4088Locked
                    ? `SPN 110 = 0xFE masked${
                        liveAdvisory?.signal_quality?.dm1_confirmed
                          ? " (DM1 FMI 3 corroborated)"
                          : ""
                      }. SPN 175 oil backup (${streamModeWord}).`
                    : "Valid SPN 110 coolant feed resumed (<1s). Advisory unlocked."}
              </p>
            </div>
            <div className="text-right shrink-0">
              <div
                className={`text-[24px] font-semibold leading-none tabular-nums ${
                  awaitingVehicle ? "text-[#64748B]" : is4088Locked ? "text-[#D97706]" : "text-[#0D9488]"
                }`}
              >
                {awaitingVehicle ? "--" : is4088Locked ? `${vehicle.staleSeconds}/15` : "0/15"}
              </div>
              <div className="text-[10px] text-[#475569] mt-0.5">
                0xFE samples
              </div>
            </div>
          </div>

          <div className="mt-2.5 grid grid-cols-2 divide-x divide-[#E2E8F0] rounded-[10px] bg-[#F8FAFC] border border-[#E2E8F0] py-1.5">
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                GPS {streamModeWord} (1 Hz)
              </div>
              <div className="font-mono-tech text-[11px] font-semibold text-[#0F172A] mt-0.5">
                {awaitingVehicle ? "Awaiting frame..." : `${vehicle.chainageLabel} (${Math.round(vehicle.speedKmh)} km/h)`}
              </div>
            </div>
            <div className="px-2.5">
              <div className="text-[10px] font-medium text-[#475569]">
                Backup Oil (SPN 175 {streamModeWord})
              </div>
              <div className="font-mono-tech text-[11px] font-semibold text-[#0F766E] mt-0.5">
                {liveOilC !== null && liveOilC !== undefined
                  ? `${liveOilC.toFixed(1)} °C (${streamModeWord})`
                  : "N/A"}
              </div>
            </div>
          </div>

          <div className="mt-2.5">
            <ThermalChart
              vehicleId="4088"
              selectedOption4109={selectedOption4109}
              truck4088Reconnected={truck4088Reconnected}
              onHoverKm={onHoverKm}
              staleSeconds4088={vehicle.staleSeconds}
              oilC4088={liveOilC}
              coolantC4088={vehicle.coolantC}
              liveHistorySamples={liveAdvisory?.history_samples ?? null}
              hasStreamData={hasStreamData}
              recordedActive={isRecordedStream}
            />
          </div>

          <div className="mt-3 space-y-2">
            <button
              type="button"
              onClick={triggerRadio}
              className="h-[42px] w-full rounded-full bg-[#0F172A] hover:bg-[#1E293B] text-[#FFFFFF] px-4 flex items-center justify-between transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2 text-[12.5px] font-medium">
                <Radio className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Cab Voice Alert (Sim)</span>
              </span>
              <span className="font-mono-tech text-[11px] text-[#CBD5E1]">
                {vehicle.driverPhone}
              </span>
            </button>

            <div className="rounded-[10px] bg-[#FFFBEB] border border-[#FDE68A] px-3 py-2 text-[11px] text-[#92400E] leading-snug">
              {awaitingVehicle
                ? "Waiting for first KA-19-AC-4088 frame on this stream before rendering oil or coolant telemetry."
                : `Fail-closed interlock blocks climb advisories while SPN 110 is invalid (14 s elapsed event time; 15 samples at steady 1 Hz). ${
                    liveConnected ? "Live" : recordedActive ? "Recorded" : "Simulated"
                  } SPN 175 oil continues uninterrupted via SPN-level masking.`}
            </div>

            <div className="flex items-center justify-center gap-1.5 text-[10.5px] text-[#475569]">
              {awaitingVehicle ? (
                <>
                  <Lock className="w-3 h-3 text-[#64748B]" strokeWidth={2} />
                  <span>Awaiting KA-19-AC-4088 frame in active stream</span>
                </>
              ) : is4088Locked ? (
                <>
                  <Lock className="w-3 h-3 text-[#64748B]" strokeWidth={2} />
                  <span>Fail-closed policy active; 0 advisories emitted</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3 h-3 text-[#0D9488]" strokeWidth={2} />
                  <span className="text-[#0F766E] font-medium">
                    Valid SPN 110 feed restored, advisory unlocked
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="mt-1 pt-1 md:mt-2 md:pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-[11px]">
            <span className="font-mono-tech text-[10.5px] text-[#475569]">
              {awaitingVehicle
                ? "To Bay 2: --"
                : `To Bay 2: ${Math.max(0, 4.45 - vehicle.corridorKm).toFixed(2)} km`}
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

      {/* VIEW 3: 4012 STATIONARY IN NEUTRAL AT GUNDYA BAY */}
      {!is4109 && !is4088 && (
        <div className="mt-2.5">
          <h1 className="text-[21px] font-semibold tracking-[-0.025em] text-[#0F172A]">
            {awaitingVehicle
              ? recordedActive
                ? "Awaiting recorded telemetry"
                : "Awaiting live telemetry"
              : `Hot-soak suppressed (${Math.round(vehicle.coolantC ?? 105)} °C)`}
          </h1>
          <p className="mt-1 text-[11.5px] text-[#334155] leading-snug">
            {awaitingVehicle
              ? "Waiting for next KA-19-AC-4012 frame in the active stream."
              : `Stationary in Neutral at ${vehicle.chainageLabel} (0 km/h, ${vehicle.gearLabel}, Oil ${
                  liveOilC !== null && liveOilC !== undefined ? `${Math.round(liveOilC)} °C` : "N/A"
                }). Legacy ≥104 °C red alarm suppressed (0 work orders).`}
          </p>
          <div className="mt-3">
            <ThermalChart
              vehicleId="4012"
              selectedOption4109={selectedOption4109}
              truck4088Reconnected={truck4088Reconnected}
              onHoverKm={onHoverKm}
              coolantC4012={vehicle.coolantC ?? 105}
              liveHistorySamples={liveAdvisory?.history_samples ?? null}
              hasStreamData={hasStreamData}
              recordedActive={isRecordedStream}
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
