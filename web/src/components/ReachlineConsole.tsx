"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CORRIDOR_META,
  INITIAL_VEHICLES,
  Option4109Id,
  VehicleId,
  VehiclePreviewState,
} from "@/lib/previewFixtures";
import {
  getConfiguredBridgeUrl,
  LiveBridgeState,
  postBridgeCommand,
} from "@/lib/liveBridge";
import { DecisionCard } from "@/components/DecisionCard";
import { CorridorMap } from "@/components/CorridorMap";
import { CondenseTraceDrawer } from "@/components/CondenseTraceDrawer";
import { BottomDock } from "@/components/BottomDock";

export function ReachlineConsole() {
  const bridgeUrl = useMemo(() => getConfiguredBridgeUrl(), []);
  const [selectedId, setSelectedId] = useState<VehicleId>("4109");
  const [selectedOption4109, setSelectedOption4109] =
    useState<Option4109Id>("layby1");
  const [advisorySent4109, setAdvisorySent4109] = useState(false);
  const [advisoryPending4109, setAdvisoryPending4109] = useState(false);
  const [clientCmdRttMs, setClientCmdRttMs] = useState<number | null>(null);
  const [truck4088Reconnected, setTruck4088Reconnected] = useState(false);
  const cmdStartPerfRef = useRef<number | null>(null);
  const [traceOpen, setTraceOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"3d" | "2d">("3d");
  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const [simPaused, setSimPaused] = useState(true);
  const [clockSeconds, setClockSeconds] = useState(
    CORRIDOR_META.baseClockSeconds
  );
  const [live, setLive] = useState<LiveBridgeState>({
    mode: bridgeUrl ? "live" : "offline",
    connected: false,
    bridgeUrl,
    metrics: null,
    vehicles: {},
    receipts: {},
  });
  const idempotencyKeyRef = useRef<string>("");

  // Live SSE subscription + automatic /api/state fallback if ingress buffers SSE
  useEffect(() => {
    if (!bridgeUrl) return;
    let es: EventSource | null = null;
    let pollTimer: number | null = null;
    let lastEventAt = 0;

    const applySnapshot = (data: {
      metrics?: LiveBridgeState["metrics"];
      vehicles?: LiveBridgeState["vehicles"];
      latest_receipts?: LiveBridgeState["receipts"];
    }) => {
      lastEventAt = Date.now();
      setLive({
        mode: "live",
        connected: Boolean(data.metrics?.connected),
        bridgeUrl,
        metrics: data.metrics || null,
        vehicles: data.vehicles || {},
        receipts: data.latest_receipts || {},
      });
      if (data.vehicles?.["4088"]) {
        setTruck4088Reconnected(!data.vehicles["4088"].spn110_masked);
      }
      if (data.vehicles?.["4109"]) {
        setAdvisorySent4109(Boolean(data.vehicles["4109"].approved_work_order_id));
      }
      const now = new Date();
      setClockSeconds(
        (now.getUTCHours() * 3600 +
          now.getUTCMinutes() * 60 +
          now.getUTCSeconds() +
          19800) %
          86400
      );
    };

    const fetchStateOnce = async () => {
      try {
        const res = await fetch(`${bridgeUrl}/api/state`, { cache: "no-store" });
        if (res.ok) applySnapshot(await res.json());
      } catch {
        // stay in offline replay fallback cleanly
      }
    };

    void fetchStateOnce();

    try {
      es = new EventSource(`${bridgeUrl}/api/stream`);
      es.addEventListener("snapshot", (ev) => {
        try {
          applySnapshot(JSON.parse((ev as MessageEvent).data));
        } catch {
          // ignore malformed SSE chunk
        }
      });
      es.addEventListener("advisory", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          const v = data.vehicle;
          if (!v?.vehicle_id) return;
          lastEventAt = Date.now();
          setLive((prev) => ({
            ...prev,
            mode: "live",
            connected: true,
            metrics: data.metrics || prev.metrics,
            vehicles: { ...prev.vehicles, [v.vehicle_id]: v },
          }));
          if (v.vehicle_id === "4088") {
            setTruck4088Reconnected(!v.spn110_masked);
          }
          if (v.vehicle_id === "4109") {
            setAdvisorySent4109(Boolean(v.approved_work_order_id));
          }
          const now = new Date();
          setClockSeconds(
            (now.getUTCHours() * 3600 +
              now.getUTCMinutes() * 60 +
              now.getUTCSeconds() +
              19800) %
              86400
          );
        } catch {
          // ignore
        }
      });
      es.addEventListener("dlq", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          lastEventAt = Date.now();
          setLive((prev) => ({
            ...prev,
            metrics: data.metrics || prev.metrics,
          }));
        } catch {
          // ignore
        }
      });
      es.addEventListener("receipt", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          const rec = data.receipt;
          if (!rec?.vehicle_id) return;
          lastEventAt = Date.now();
          setLive((prev) => ({
            ...prev,
            metrics: data.metrics || prev.metrics,
            receipts: { ...prev.receipts, [rec.vehicle_id]: rec },
          }));
          if (
            rec.vehicle_id === "4109" &&
            (rec.status === "dispatched" || rec.status === "deduplicated")
          ) {
            setAdvisoryPending4109(false);
            setAdvisorySent4109(true);
            if (cmdStartPerfRef.current !== null) {
              setClientCmdRttMs(Math.round(performance.now() - cmdStartPerfRef.current));
              cmdStartPerfRef.current = null;
            }
          } else if (rec.vehicle_id === "4109") {
            setAdvisoryPending4109(false);
          }
        } catch {
          // ignore
        }
      });
      es.onerror = () => {
        if (Date.now() - lastEventAt > 6000) {
          setLive((prev) => ({ ...prev, connected: false }));
        }
      };
    } catch {
      // Fallback cleanly to polling / offline replay
    }

    // If SSE is buffered by ingress or drops, poll /api/state every 1.2s seamlessly
    pollTimer = window.setInterval(() => {
      if (Date.now() - lastEventAt > 2500) {
        void fetchStateOnce();
      }
    }, 1200);

    return () => {
      if (es) es.close();
      if (pollTimer !== null) window.clearInterval(pollTimer);
    };
  }, [bridgeUrl]);

  useEffect(() => {
    if (simPaused || live.connected) return;
    const id = window.setInterval(() => {
      setClockSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [simPaused, live.connected]);

  const mergedVehicles = useMemo(() => {
    const out: Record<VehicleId, VehiclePreviewState> = {
      "4109": { ...INITIAL_VEHICLES["4109"] },
      "4088": { ...INITIAL_VEHICLES["4088"] },
      "4012": { ...INITIAL_VEHICLES["4012"] },
    };
    for (const id of ["4109", "4088", "4012"] as VehicleId[]) {
      const lv = live.vehicles[id];
      if (!lv) continue;
      out[id] = {
        ...out[id],
        corridorKm: lv.corridor_km ?? out[id].corridorKm,
        chainageLabel: lv.chainage_label ?? out[id].chainageLabel,
        lateralOffsetM: lv.lateral_offset_m ?? out[id].lateralOffsetM,
        speedKmh: lv.speed_kmh ?? out[id].speedKmh,
        gearLabel: lv.gear_label ?? out[id].gearLabel,
        gradeLabel: lv.grade_label ?? out[id].gradeLabel,
        coolantC: lv.coolant_c ?? out[id].coolantC,
        oilC: lv.oil_c ?? out[id].oilC,
        staleSeconds: lv.stale_seconds ?? out[id].staleSeconds,
        statusKind: lv.status_kind ?? out[id].statusKind,
      };
    }
    return out;
  }, [live.vehicles]);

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
    setAdvisoryPending4109(false);
    idempotencyKeyRef.current = "";
  };

  const handleSendAdvisory4109 = () => {
    if (bridgeUrl && live.connected) {
      // Receipt-authoritative in live mode: stays Pending until Kafka dispatch_ledger_v1 confirms!
      setAdvisoryPending4109(true);
      cmdStartPerfRef.current = performance.now();
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = `4109:${selectedOption4109}:${Date.now()}`;
      }
      postBridgeCommand(bridgeUrl, {
        type: "approve_advisory",
        vehicle_id: "4109",
        option_id: selectedOption4109,
        idempotency_key: idempotencyKeyRef.current,
      }).catch(() => {
        setAdvisoryPending4109(false);
      });
    } else {
      setAdvisorySent4109(true);
    }
  };

  const handleSimulateBlackout = () => {
    setSelectedId("4088");
    setTraceOpen(true);
    if (bridgeUrl && live.connected) {
      postBridgeCommand(bridgeUrl, {
        type: "simulate_blackout_4088",
        vehicle_id: "4088",
      }).catch(() => {});
    }
  };

  const handleInjectFault = () => {
    const nextReconnected = !truck4088Reconnected;
    setTruck4088Reconnected(nextReconnected);
    setSelectedId("4088");
    setTraceOpen(true);
    if (bridgeUrl && live.connected) {
      postBridgeCommand(bridgeUrl, {
        type: nextReconnected ? "restore_4088" : "inject_fault_4088",
        vehicle_id: "4088",
      }).catch(() => {});
    }
  };

  const handleInjectPoison = () => {
    setSelectedId("4088");
    setTraceOpen(true);
    if (bridgeUrl && live.connected) {
      postBridgeCommand(bridgeUrl, {
        type: "inject_poison_frame",
        vehicle_id: "4088",
      }).catch(() => {});
    }
  };

  const activeVehicle = mergedVehicles[selectedId];
  const liveAdvisory = live.vehicles[selectedId] ?? null;
  const liveReceipt4109 = live.receipts["4109"] ?? null;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#CFE4D3]">
      <CorridorMap
        vehicles={mergedVehicles}
        selectedId={selectedId}
        selectedOption4109={selectedOption4109}
        onSelectVehicle={handleSelectVehicle}
        truck4088Reconnected={truck4088Reconnected}
        hoveredKm={hoveredKm}
        traceOpen={traceOpen}
        viewMode={viewMode}
      />

      {/* Quiet floating top-right corridor identity chip (named endpoints + honest fleet count + live/offline badge) */}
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
        <span className="inline-flex items-center gap-1.5 text-[11px] text-[#334155] tabular-nums">
          <span
            className={`h-[7px] w-[7px] rounded-full ${
              live.connected ? "bg-[#0D9488]" : "bg-[#64748B]"
            }`}
          />
          {live.connected ? "Condense Live" : "16 active (3 shown)"}
        </span>
      </div>

      <DecisionCard
        vehicle={activeVehicle}
        selectedOption4109={selectedOption4109}
        onSelectOption4109={handleSelectOption4109}
        advisorySent4109={advisorySent4109}
        advisoryPending4109={advisoryPending4109}
        clientCmdRttMs={clientCmdRttMs}
        onSendAdvisory4109={handleSendAdvisory4109}
        liveReceipt4109={liveReceipt4109}
        liveAdvisory={liveAdvisory}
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
        liveMetrics={live.metrics}
        liveAdvisory={liveAdvisory}
        liveConnected={live.connected}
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
        onInjectPoison={live.connected ? handleInjectPoison : undefined}
        onSimulateBlackout={live.connected ? handleSimulateBlackout : undefined}
        liveConnected={live.connected}
        liveLatencyP50Ms={live.metrics?.pipeline_latency.p50_ms ?? null}
        coolantC4109={mergedVehicles["4109"].coolantC}
      />
    </div>
  );
}
