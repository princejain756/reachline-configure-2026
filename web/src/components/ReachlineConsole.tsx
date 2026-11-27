"use client";

import React, { useEffect, useState } from "react";
import {
  CORRIDOR_META,
  INITIAL_VEHICLES,
  Option4109Id,
  VehicleId,
} from "@/lib/previewFixtures";
import { DecisionCard } from "@/components/DecisionCard";
import { CorridorMap } from "@/components/CorridorMap";
import { CondenseTraceDrawer } from "@/components/CondenseTraceDrawer";
import { BottomDock } from "@/components/BottomDock";

export function ReachlineConsole() {
  const [selectedId, setSelectedId] = useState<VehicleId>("4109");
  const [selectedOption4109, setSelectedOption4109] =
    useState<Option4109Id>("layby1");
  const [advisorySent4109, setAdvisorySent4109] = useState(false);
  const [truck4088Reconnected, setTruck4088Reconnected] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"3d" | "2d">("3d");
  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const [simPaused, setSimPaused] = useState(true);
  const [clockSeconds, setClockSeconds] = useState(
    CORRIDOR_META.baseClockSeconds
  );

  useEffect(() => {
    if (simPaused) return;
    const id = window.setInterval(() => {
      setClockSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [simPaused]);

  const handleSelectVehicle = (id: VehicleId) => {
    setSelectedId(id);
    setHoveredKm(null);
    if (id === "4088") {
      setTraceOpen(true);
    } else if (id === "4109") {
      setTraceOpen(false);
    }
  };

  const handleSelectOption4109 = (opt: Option4109Id) => {
    setSelectedOption4109(opt);
    setAdvisorySent4109(false);
  };

  const handleInjectFault = () => {
    setTruck4088Reconnected((prev) => !prev);
    setSelectedId("4088");
    setTraceOpen(true);
  };

  const activeVehicle = INITIAL_VEHICLES[selectedId];

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#CFE4D3]">
      <CorridorMap
        vehicles={INITIAL_VEHICLES}
        selectedId={selectedId}
        selectedOption4109={selectedOption4109}
        onSelectVehicle={handleSelectVehicle}
        truck4088Reconnected={truck4088Reconnected}
        hoveredKm={hoveredKm}
        traceOpen={traceOpen}
        viewMode={viewMode}
      />

      {/* Quiet floating top-right corridor identity chip (named endpoints + honest fleet count!) */}
      <div className="pointer-events-none absolute top-5 right-5 z-20 h-[34px] rounded-full bg-[#FFFFFF]/92 backdrop-blur-md border border-[#FFFFFF]/90 rl-float-chip px-3.5 inline-flex items-center gap-3 select-none">
        <div className="inline-flex items-center gap-2">
          <span className="h-[19px] w-[19px] rounded-[5px] bg-[#0F172A] text-[#FFFFFF] inline-flex items-center justify-center text-[10.5px] font-bold">
            R
          </span>
          <span className="text-[11.5px] font-semibold tracking-[0.08em] text-[#0F172A]">
            REACHLINE
          </span>
        </div>
        <span className="h-3.5 w-px bg-[#CBD5E1]" aria-hidden />
        <span className="text-[11.5px] font-medium text-[#1E293B]">
          NH-75 Shiradi Ghat
        </span>
        <span className="font-mono-tech text-[11px] text-[#475569]">
          542 → 740 m
        </span>
        <span className="h-3.5 w-px bg-[#CBD5E1]" aria-hidden />
        <span className="text-[11px] text-[#334155] tabular-nums">
          16 active (3 shown)
        </span>
      </div>

      <DecisionCard
        vehicle={activeVehicle}
        selectedOption4109={selectedOption4109}
        onSelectOption4109={handleSelectOption4109}
        advisorySent4109={advisorySent4109}
        onSendAdvisory4109={() => setAdvisorySent4109(true)}
        truck4088Reconnected={truck4088Reconnected}
        onHoverKm={setHoveredKm}
        onSelectVehicle={handleSelectVehicle}
        traceOpen={traceOpen}
        onToggleTrace={() => setTraceOpen((o) => !o)}
        clockSeconds={clockSeconds}
      />

      <CondenseTraceDrawer
        open={traceOpen}
        onClose={() => setTraceOpen(false)}
        vehicle={activeVehicle}
        truck4088Reconnected={truck4088Reconnected}
      />

      <BottomDock
        selectedId={selectedId}
        onSelectVehicle={handleSelectVehicle}
        advisorySent4109={advisorySent4109}
        truck4088Reconnected={truck4088Reconnected}
        traceOpen={traceOpen}
        onToggleTrace={() => setTraceOpen((o) => !o)}
        viewMode={viewMode}
        onSetViewMode={setViewMode}
        simPaused={simPaused}
        onTogglePause={() => setSimPaused((p) => !p)}
        onRewind10s={() => setClockSeconds((s) => s - 10)}
        onInjectFault={handleInjectFault}
      />
    </div>
  );
}
