"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Pause, Play, RotateCcw, Zap, Activity, RefreshCw } from "lucide-react";
import { VehicleId } from "@/lib/previewFixtures";

interface BottomDockProps {
  selectedId: VehicleId;
  onSelectVehicle: (id: VehicleId) => void;
  advisorySent4109: boolean;
  truck4088Reconnected: boolean;
  traceOpen: boolean;
  onToggleTrace: () => void;
  viewMode: "3d" | "2d";
  onSetViewMode: (m: "3d" | "2d") => void;
  simPaused: boolean;
  onTogglePause: () => void;
  onRewind10s: () => void;
  onInjectFault: () => void;
  onInjectPoison?: () => void;
  onSimulateBlackout?: () => void;
  onResetScenario?: () => void;
  liveConnected?: boolean;
  recordedActive?: boolean;
  captureLoadError?: string | null;
  replayProgressLabel?: string | null;
  liveLatencyP50Ms?: number | null;
  coolantC4109?: number;
  coolantC4088?: number | null;
  availableVehicles?: Record<VehicleId, boolean>;
}

export function BottomDock({
  selectedId,
  onSelectVehicle,
  advisorySent4109,
  truck4088Reconnected,
  traceOpen,
  onToggleTrace,
  viewMode,
  onSetViewMode,
  simPaused,
  onTogglePause,
  onRewind10s,
  onInjectFault,
  onInjectPoison,
  onSimulateBlackout,
  onResetScenario,
  liveConnected = false,
  recordedActive = false,
  captureLoadError = null,
  replayProgressLabel = null,
  liveLatencyP50Ms = null,
  coolantC4109 = 104,
  coolantC4088 = null,
  availableVehicles = { "4109": true, "4088": true, "4012": true },
}: BottomDockProps) {
  const [simMenuOpen, setSimMenuOpen] = useState(false);
  const dockWrapRef = useRef<HTMLDivElement | null>(null);
  const has4088 = availableVehicles["4088"] ?? true;
  const is4088Faulted = has4088 && !truck4088Reconnected;
  const modeShort = liveConnected ? "Live" : recordedActive ? "Rec" : "Preview";

  useEffect(() => {
    if (!simMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (dockWrapRef.current && !dockWrapRef.current.contains(e.target as Node)) {
        setSimMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSimMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [simMenuOpen]);

  const tabs: {
    id: VehicleId;
    label: string;
    accent?: "crimson" | "amber" | "slate";
  }[] = [
    { id: "4012", label: availableVehicles["4012"] ? "Gundya" : "Awaiting", accent: "slate" },
    {
      id: "4088",
      label: !has4088
        ? "Awaiting"
        : is4088Faulted
          ? "0xFE Fault"
          : coolantC4088 !== null && coolantC4088 !== undefined
            ? `${modeShort} ${Math.round(coolantC4088)} °C`
            : modeShort,
      accent: is4088Faulted ? "amber" : "slate",
    },
    {
      id: "4109",
      label: !availableVehicles["4109"]
        ? "Awaiting"
        : advisorySent4109
          ? "Sent"
          : `${Math.round(coolantC4109)} °C`,
      accent: "crimson",
    },
  ];

  return (
    <div
      ref={dockWrapRef}
      className="absolute bottom-[18px] left-3 right-3 lg:bottom-5 lg:left-1/2 lg:right-auto lg:-translate-x-1/2 z-30 select-none flex justify-center"
    >
      {/* Compact Sim / Replay Harness Popover */}
      {simMenuOpen && (
        <div className="absolute bottom-[calc(100%+10px)] right-0 max-w-[calc(100vw-24px)] rounded-[12px] bg-[#141A1F]/96 backdrop-blur-md border border-[#2C3740] px-3 py-2.5 text-[#F8FAFC] shadow-[0_14px_34px_rgba(0,0,0,0.28)] flex flex-wrap items-center justify-end gap-2 lg:whitespace-nowrap lg:flex-nowrap">
          <span className="font-mono-tech text-[9.5px] uppercase tracking-[0.06em] text-[#94A3B8] pr-1">
            {liveConnected ? "LIVE SANDBOX" : recordedActive ? `RECORDED ${replayProgressLabel || ""}` : "OFFLINE"}
          </span>
          {!liveConnected && recordedActive && (
            <>
              <button
                type="button"
                onClick={onTogglePause}
                className="h-[24px] px-2 rounded-[6px] bg-[#24303A] hover:bg-[#31414F] text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                {simPaused ? (
                  <Play className="w-3 h-3 fill-current" />
                ) : (
                  <Pause className="w-3 h-3 fill-current" />
                )}
                <span>{simPaused ? "Play" : "Pause"}</span>
              </button>
              <button
                type="button"
                onClick={onRewind10s}
                className="h-[24px] px-2 rounded-[6px] bg-[#24303A] hover:bg-[#31414F] font-mono-tech text-[10.5px] inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>−10s</span>
              </button>
            </>
          )}
          {!liveConnected && !recordedActive && (
            <span className="text-[11px] text-[#CBD5E1]">
              {captureLoadError ? "Capture failed to load (static preview)" : "Static preview (Condense Live offline)"}
            </span>
          )}
          {liveConnected && (
            <>
              <button
                type="button"
                onClick={() => {
                  onInjectFault();
                  setSimMenuOpen(false);
                }}
                className="h-[24px] px-2.5 rounded-[6px] bg-[#D97706] hover:bg-[#B45309] text-[#FFFFFF] font-mono-tech text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Zap className="w-3 h-3" />
                <span>{is4088Faulted ? "Restore 4088" : "Inject 0xFE"}</span>
              </button>
              {onSimulateBlackout && (
                <button
                  type="button"
                  onClick={() => {
                    onSimulateBlackout();
                    setSimMenuOpen(false);
                  }}
                  className="h-[24px] px-2.5 rounded-[6px] bg-[#0F766E] hover:bg-[#115E59] text-[#FFFFFF] font-mono-tech text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Blackout Burst</span>
                </button>
              )}
              {onInjectPoison && (
                <button
                  type="button"
                  onClick={() => {
                    onInjectPoison();
                    setSimMenuOpen(false);
                  }}
                  className="h-[24px] px-2.5 rounded-[6px] bg-[#B91C1C] hover:bg-[#991B1B] text-[#FFFFFF] font-mono-tech text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Inject Bad Hex</span>
                </button>
              )}
              {onResetScenario && (
                <button
                  type="button"
                  onClick={() => {
                    onResetScenario();
                    setSimMenuOpen(false);
                  }}
                  className="h-[24px] px-2 rounded-[6px] bg-[#334155] hover:bg-[#475569] text-[#FFFFFF] font-mono-tech text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Calm Floating Bottom Dock with Explicit 3D | 2D Segmented Mode Switcher */}
      <footer className="w-full lg:w-auto min-h-[46px] lg:h-[46px] rounded-[16px] bg-[#FFFFFF]/96 backdrop-blur-md border border-[#FFFFFF]/90 rl-float-dock px-2 py-1.5 lg:px-2.5 lg:py-0 flex flex-wrap lg:flex-nowrap items-center justify-center gap-1.5 lg:gap-2.5 lg:whitespace-nowrap">
        <nav className="flex items-center gap-1.5" aria-label="Corridor trucks">
          {tabs.map((t) => {
            const active = selectedId === t.id;
            return (
              <button
                key={t.id}
                type="button"
                data-vehicle-tab={t.id}
                onClick={() => onSelectVehicle(t.id)}
                className={`h-[30px] sm:h-[32px] px-2 sm:px-2.5 lg:px-3 rounded-full inline-flex items-center gap-1 sm:gap-1.5 lg:gap-2 text-[11.5px] sm:text-[12px] cursor-pointer ${
                  active
                    ? "bg-[#0F172A] text-[#FFFFFF] shadow-[0_2px_8px_rgba(15,23,42,0.22)]"
                    : "bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A]"
                }`}
              >
                <span
                  className={`font-mono-tech font-semibold ${
                    active ? "text-[#FFFFFF]" : "text-[#0F172A]"
                  }`}
                >
                  {t.id}
                </span>
                <span
                  className={`text-[10.5px] sm:text-[11px] font-medium ${
                    active
                      ? "text-[#E2E8F0]"
                      : t.accent === "amber"
                        ? "text-[#B45309]"
                        : t.accent === "crimson"
                          ? "text-[#B91C1C]"
                          : "text-[#475569]"
                  }`}
                >
                  {t.label}
                </span>
              </button>
            );
          })}
        </nav>

        <span className="hidden lg:inline-block h-5 w-px bg-[#E2E8F0]" aria-hidden />

        {/* Stream Trace Toggle */}
        <button
          type="button"
          onClick={onToggleTrace}
          className={`h-[30px] sm:h-[32px] px-2 sm:px-2.5 lg:px-3 rounded-full inline-flex items-center gap-1 sm:gap-1.5 lg:gap-2 text-[11px] sm:text-[11.5px] transition-colors cursor-pointer ${
            traceOpen
              ? "bg-[#EFFBF7] border border-[#0D9488]/45 text-[#0F172A]"
              : "hover:bg-[#F8FAFC] text-[#1E293B]"
          }`}
          title="Inspect Condense Stream Trace"
        >
          <Activity
            className={`w-3.5 h-3.5 ${is4088Faulted ? "text-[#D97706]" : "text-[#0D9488]"}`}
            strokeWidth={2.2}
          />
          <span className="font-medium">Stream</span>
          <span
            className={`font-mono-tech text-[11px] font-semibold ${
              is4088Faulted ? "text-[#B45309]" : "text-[#0F766E]"
            }`}
          >
            {liveConnected && liveLatencyP50Ms != null
              ? `${liveLatencyP50Ms} ms`
              : recordedActive
                ? "Recorded"
                : is4088Faulted
                  ? "1 fault"
                  : "Offline"}
          </span>
        </button>

        <span className="hidden lg:inline-block h-5 w-px bg-[#E2E8F0]" aria-hidden />

        {/* Unambiguous Segmented 3D | 2D Camera Toggle */}
        <div
          className="inline-flex items-center rounded-full bg-[#F1F5F9] p-0.5 border border-[#E2E8F0]"
          role="group"
          aria-label="Map view mode"
        >
          <button
            type="button"
            data-view-mode="3d"
            onClick={() => onSetViewMode("3d")}
            className={`h-[26px] px-2.5 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
              viewMode === "3d"
                ? "bg-[#0F172A] text-[#FFFFFF]"
                : "text-[#475569] hover:text-[#0F172A]"
            }`}
          >
            3D
          </button>
          <button
            type="button"
            data-view-mode="2d"
            onClick={() => onSetViewMode("2d")}
            className={`h-[26px] px-2.5 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
              viewMode === "2d"
                ? "bg-[#0F172A] text-[#FFFFFF]"
                : "text-[#475569] hover:text-[#0F172A]"
            }`}
          >
            2D Topo
          </button>
        </div>

        {/* Compact Simulation / Replay Popover Toggle */}
        <button
          type="button"
          onClick={() => setSimMenuOpen((o) => !o)}
          className={`h-[30px] px-2.5 rounded-full border text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
            simMenuOpen
              ? "bg-[#0F172A] border-[#0F172A] text-[#FFFFFF]"
              : "bg-[#FFFFFF] border-[#CBD5E1] hover:bg-[#F8FAFC] text-[#1E293B]"
          }`}
        >
          <span>
            {liveConnected ? (
              <>
                <span className="hidden sm:inline">Condense </span>Live
              </>
            ) : recordedActive ? (
              <>
                <span className="hidden sm:inline">Recorded </span>Run
              </>
            ) : (
              "Offline"
            )}
          </span>
          <ChevronDown className="w-3 h-3" strokeWidth={2} />
        </button>
      </footer>
    </div>
  );
}
