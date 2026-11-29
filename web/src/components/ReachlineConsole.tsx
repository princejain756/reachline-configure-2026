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
  LiveReceipt,
  LiveVehicleAdvisory,
  postBridgeCommand,
} from "@/lib/liveBridge";
import { DecisionCard } from "@/components/DecisionCard";
import { CorridorMap } from "@/components/CorridorMap";
import { CondenseTraceDrawer } from "@/components/CondenseTraceDrawer";
import { BottomDock } from "@/components/BottomDock";

interface RecordedTickFrame {
  tsMs: number;
  vehicles: Partial<Record<VehicleId, LiveVehicleAdvisory>>;
  receipts: Partial<Record<VehicleId, LiveReceipt>>;
  dlqTotal: number;
  offsets: {
    raw: { p: number | null; o: string | null } | null;
    norm: { p: number | null; o: string | null } | null;
    reach: { p: number | null; o: string | null } | null;
    dlq: { p: number | null; o: string | null } | null;
    ledger: { p: number | null; o: string | null } | null;
  };
}

function parseRecordedCapture(ndjson: string): RecordedTickFrame[] {
  const lines = ndjson
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const frames: RecordedTickFrame[] = [];
  const curVehicles: Partial<Record<VehicleId, LiveVehicleAdvisory>> = {};
  const curReceipts: Partial<Record<VehicleId, LiveReceipt>> = {};
  const curOffsets: RecordedTickFrame["offsets"] = {
    raw: null,
    norm: null,
    reach: null,
    dlq: null,
    ledger: null,
  };
  let dlqTotal = 0;

  for (const line of lines) {
    try {
      const rec = JSON.parse(line);
      const topic: string = rec.topic || "";
      const payload = rec.payload || rec;
      if (topic.includes("reach_advisories") || payload.schema_version === "reachline.advisory.v2") {
        const vid = payload.vehicle_id as VehicleId;
        if (vid === "4109" || vid === "4088" || vid === "4012") {
          curVehicles[vid] = {
            ...payload,
            reach_partition: rec.partition ?? payload.reach_partition,
            reach_offset: rec.offset ?? payload.reach_offset,
          };
          curOffsets.raw = {
            p: payload.kafka_trace?.raw_partition ?? null,
            o: payload.kafka_trace?.raw_offset ?? null,
          };
          curOffsets.norm = {
            p: payload.kafka_trace?.norm_partition ?? null,
            o: payload.kafka_trace?.norm_offset ?? null,
          };
          curOffsets.reach = { p: rec.partition ?? null, o: rec.offset ?? null };
          if (vid === "4109" || frames.length === 0) {
            frames.push({
              tsMs: Number(payload.event_time_ms || Date.now()),
              vehicles: { ...curVehicles },
              receipts: { ...curReceipts },
              dlqTotal,
              offsets: { ...curOffsets },
            });
          }
        }
      } else if (topic.includes("dlq") || payload.schema_version === "reachline.dlq.v2") {
        dlqTotal += 1;
        curOffsets.dlq = { p: rec.partition ?? 1, o: rec.offset ?? null };
      } else if (topic.includes("dispatch_ledger") || payload.schema_version === "reachline.ledger.v2") {
        const vid = payload.vehicle_id as VehicleId;
        if (vid === "4109" || vid === "4088" || vid === "4012") {
          curReceipts[vid] = {
            ...payload,
            ledger_partition: rec.partition,
            ledger_offset: rec.offset,
          };
          curOffsets.ledger = { p: rec.partition ?? 0, o: rec.offset ?? null };
          if (frames.length > 0) {
            frames[frames.length - 1] = {
              ...frames[frames.length - 1],
              receipts: { ...curReceipts },
              offsets: { ...curOffsets },
            };
          }
        }
      }
    } catch {
      // ignore malformed line
    }
  }
  return frames;
}

export function ReachlineConsole() {
  const bridgeUrl = useMemo(() => getConfiguredBridgeUrl(), []);
  const [selectedId, setSelectedId] = useState<VehicleId>("4109");
  const [selectedOption4109, setSelectedOption4109] = useState<Option4109Id>("layby1");
  const [userPinnedOption, setUserPinnedOption] = useState(false);
  const [advisorySent4109, setAdvisorySent4109] = useState(false);
  const [advisoryPending4109, setAdvisoryPending4109] = useState(false);
  const [dispatchError4109, setDispatchError4109] = useState<string | null>(null);
  const [clientCmdRttMs, setClientCmdRttMs] = useState<number | null>(null);
  const [truck4088Reconnected, setTruck4088Reconnected] = useState(false);
  const cmdStartPerfRef = useRef<number | null>(null);
  const pendingKeyRef = useRef<string | null>(null);
  const advisoryPendingRef = useRef(false);
  const pendingTimeoutRef = useRef<number | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const [traceOpen, setTraceOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"3d" | "2d">("3d");
  const [cameraResetNonce, setCameraResetNonce] = useState(0);
  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const [simPaused, setSimPaused] = useState(false);
  const [clockSeconds, setClockSeconds] = useState(CORRIDOR_META.baseClockSeconds);
  const [recordedFrames, setRecordedFrames] = useState<RecordedTickFrame[]>([]);
  const [replayIdx, setReplayIdx] = useState(0);

  const [live, setLive] = useState<LiveBridgeState>({
    mode: bridgeUrl ? "live" : "offline",
    connected: false,
    bridgeUrl,
    metrics: null,
    vehicles: {},
    receipts: {},
  });

  const clearPendingTimer = () => {
    if (pendingTimeoutRef.current !== null) {
      window.clearTimeout(pendingTimeoutRef.current);
      pendingTimeoutRef.current = null;
    }
  };

  // Correlate incoming receipts STRICTLY to the pending command's idempotency_key (or active run_id)
  const reconcileReceipt = (rec: LiveReceipt | undefined | null) => {
    if (!rec || rec.vehicle_id !== "4109") return;
    const pendingKey = pendingKeyRef.current;
    if (pendingKey && rec.idempotency_key && rec.idempotency_key === pendingKey) {
      clearPendingTimer();
      pendingKeyRef.current = null;
      advisoryPendingRef.current = false;
      setAdvisoryPending4109(false);
      if (rec.status === "dispatched" || rec.status === "deduplicated") {
        setAdvisorySent4109(true);
        setDispatchError4109(null);
        if (cmdStartPerfRef.current !== null) {
          setClientCmdRttMs(Math.round(performance.now() - cmdStartPerfRef.current));
          cmdStartPerfRef.current = null;
        }
      } else {
        setAdvisorySent4109(false);
        setDispatchError4109(
          `Ledger rejected (${rec.status}): ${rec.reason || "command ineligible"}`
        );
      }
    }
  };

  // Load real recorded Condense capture for offline / disconnected read-only playback
  useEffect(() => {
    fetch("/captures/condense_run_capture.ndjson")
      .then((res) => (res.ok ? res.text() : ""))
      .then((txt) => {
        if (!txt) return;
        const parsed = parseRecordedCapture(txt);
        if (parsed.length > 0) setRecordedFrames(parsed);
      })
      .catch(() => {});
  }, []);

  // Live SSE subscription + automatic /api/state polling reconciliation
  useEffect(() => {
    if (!bridgeUrl) return;
    let unmounted = false;
    let es: EventSource | null = null;
    let pollTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let lastEventAt = 0;

    const applySnapshot = (data: {
      metrics?: LiveBridgeState["metrics"];
      vehicles?: LiveBridgeState["vehicles"];
      latest_receipts?: LiveBridgeState["receipts"];
    }) => {
      lastEventAt = Date.now();
      const v4109 = data.vehicles?.["4109"];
      if (v4109?.run_id && activeRunIdRef.current && v4109.run_id !== activeRunIdRef.current) {
        // Fresh scenario run started -> clear stale pending/sent/error UI state cleanly
        clearPendingTimer();
        pendingKeyRef.current = null;
        advisoryPendingRef.current = false;
        setAdvisoryPending4109(false);
        setDispatchError4109(null);
        setUserPinnedOption(false);
      }
      if (v4109?.run_id) activeRunIdRef.current = v4109.run_id;

      setLive((prev) => {
        // Prevent slower HTTP /api/state polls from overwriting newer SSE advisories
        const mergedVehicles: LiveBridgeState["vehicles"] = { ...prev.vehicles };
        for (const [k, incoming] of Object.entries(data.vehicles || {})) {
          if (!incoming) continue;
          const vid = k as VehicleId;
          const existing = prev.vehicles[vid];
          if (
            !existing ||
            existing.run_id !== incoming.run_id ||
            (incoming.event_time_ms ?? 0) >= (existing.event_time_ms ?? 0)
          ) {
            mergedVehicles[vid] = incoming;
          }
        }
        return {
          mode: "live",
          connected: Boolean(data.metrics?.connected),
          bridgeUrl,
          metrics: data.metrics || null,
          vehicles: mergedVehicles,
          receipts: data.latest_receipts || prev.receipts || {},
        };
      });
      if (data.vehicles?.["4088"]) {
        setTruck4088Reconnected(!data.vehicles["4088"].spn110_masked);
      }
      if (v4109) {
        const hasWo = Boolean(v4109.approved_work_order_id);
        setAdvisorySent4109(hasWo);
        if (hasWo && advisoryPendingRef.current) {
          clearPendingTimer();
          pendingKeyRef.current = null;
          advisoryPendingRef.current = false;
          setAdvisoryPending4109(false);
        }
      }
      reconcileReceipt(data.latest_receipts?.["4109"]);

      const ts = v4109?.event_time_ms ?? Date.now();
      const d = new Date(ts);
      setClockSeconds(
        (d.getUTCHours() * 3600 +
          d.getUTCMinutes() * 60 +
          d.getUTCSeconds() +
          19800) %
          86400
      );
    };

    const fetchStateOnce = async () => {
      try {
        const res = await fetch(`${bridgeUrl}/api/state`, { cache: "no-store" });
        if (res.ok) {
          applySnapshot(await res.json());
        } else {
          setLive((prev) => ({ ...prev, connected: false }));
        }
      } catch {
        setLive((prev) => ({ ...prev, connected: false }));
      }
    };

    void fetchStateOnce();

    const connectStream = () => {
      if (unmounted) return;
      if (es) {
        es.close();
        es = null;
      }
      try {
        const stream = new EventSource(`${bridgeUrl}/api/stream`);
        es = stream;
      stream.addEventListener("snapshot", (ev) => {
        try {
          applySnapshot(JSON.parse((ev as MessageEvent).data));
        } catch {
          // ignore
        }
      });
      stream.addEventListener("advisory", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          const v = data.vehicle as LiveVehicleAdvisory;
          if (!v?.vehicle_id) return;
          lastEventAt = Date.now();
          if (v.vehicle_id === "4109" && v.run_id && activeRunIdRef.current && v.run_id !== activeRunIdRef.current) {
            clearPendingTimer();
            pendingKeyRef.current = null;
            advisoryPendingRef.current = false;
            setAdvisoryPending4109(false);
            setDispatchError4109(null);
            setUserPinnedOption(false);
          }
          if (v.vehicle_id === "4109" && v.run_id) activeRunIdRef.current = v.run_id;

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
            const hasWo = Boolean(v.approved_work_order_id);
            setAdvisorySent4109(hasWo);
            if (hasWo) {
              clearPendingTimer();
              pendingKeyRef.current = null;
              advisoryPendingRef.current = false;
              setAdvisoryPending4109(false);
            }
          }
          const d = new Date(v.event_time_ms ?? Date.now());
          setClockSeconds(
            (d.getUTCHours() * 3600 +
              d.getUTCMinutes() * 60 +
              d.getUTCSeconds() +
              19800) %
              86400
          );
        } catch {
          // ignore
        }
      });
      stream.addEventListener("dlq", (ev) => {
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
      stream.addEventListener("receipt", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          const rec = data.receipt as LiveReceipt;
          if (!rec?.vehicle_id) return;
          lastEventAt = Date.now();
          setLive((prev) => ({
            ...prev,
            metrics: data.metrics || prev.metrics,
            receipts: { ...prev.receipts, [rec.vehicle_id]: rec },
          }));
          reconcileReceipt(rec);
        } catch {
          // ignore
        }
      });
      stream.onerror = () => {
        if (Date.now() - lastEventAt > 6000) {
          setLive((prev) => ({ ...prev, connected: false }));
        }
        if (!unmounted && stream.readyState === EventSource.CLOSED && reconnectTimer === null) {
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connectStream();
          }, 3000);
        }
      };
      } catch {
        // Fallback cleanly to polling / recorded playback
      }
    };

    connectStream();

    pollTimer = window.setInterval(() => {
      if (!unmounted && (!es || es.readyState === EventSource.CLOSED) && reconnectTimer === null) {
        connectStream();
      }
      if (Date.now() - lastEventAt > 2500 || pendingKeyRef.current) {
        void fetchStateOnce();
      }
    }, 1200);

    return () => {
      unmounted = true;
      clearPendingTimer();
      if (es) es.close();
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    };
  }, [bridgeUrl]);

  // Step through real recorded Condense NDJSON frames when disconnected
  const recordedActive = !live.connected && recordedFrames.length > 0;
  useEffect(() => {
    if (!recordedActive || simPaused) return;
    const id = window.setInterval(() => {
      setReplayIdx((idx) => (idx + 1) % recordedFrames.length);
    }, 1000);
    return () => window.clearInterval(id);
  }, [recordedActive, simPaused, recordedFrames.length]);

  const currentRecordedFrame = recordedActive
    ? recordedFrames[Math.min(replayIdx, recordedFrames.length - 1)]
    : null;

  useEffect(() => {
    if (!currentRecordedFrame) return;
    const d = new Date(currentRecordedFrame.tsMs);
    setClockSeconds(
      (d.getUTCHours() * 3600 +
        d.getUTCMinutes() * 60 +
        d.getUTCSeconds() +
        19800) %
        86400
    );
    const v4088 = currentRecordedFrame.vehicles["4088"];
    if (v4088) setTruck4088Reconnected(!v4088.spn110_masked);
    const v4109 = currentRecordedFrame.vehicles["4109"];
    if (v4109) setAdvisorySent4109(Boolean(v4109.approved_work_order_id));
  }, [currentRecordedFrame]);

  const activeVehiclesMap = live.connected
    ? live.vehicles
    : currentRecordedFrame
      ? currentRecordedFrame.vehicles
      : {};
  const activeReceiptsMap = live.connected
    ? live.receipts
    : currentRecordedFrame
      ? currentRecordedFrame.receipts
      : {};
  const activeMetrics = live.connected
    ? live.metrics
    : currentRecordedFrame
      ? {
          connected: false,
          messages_consumed: replayIdx + 1,
          dlq_total: currentRecordedFrame.dlqTotal,
          offsets: currentRecordedFrame.offsets,
          pipeline_latency: {
            n: 1,
            last_ms: currentRecordedFrame.vehicles["4109"]?.pipeline_e2e_ms ?? null,
            p50_ms: currentRecordedFrame.vehicles["4109"]?.pipeline_e2e_ms ?? null,
            p95_ms: currentRecordedFrame.vehicles["4109"]?.pipeline_e2e_ms ?? null,
            min_ms: null,
            max_ms: null,
          },
          command_latency: { n: 0, last_ms: null, p50_ms: null, p95_ms: null, min_ms: null, max_ms: null },
        }
      : null;

  // Automatically track C3's recommended eligible option unless user explicitly clicked another option
  const adv4109 = activeVehiclesMap["4109"] ?? null;
  useEffect(() => {
    const recOpt = adv4109?.forecast?.recommended_option_id;
    if (!userPinnedOption && (recOpt === "layby1" || recOpt === "gear3")) {
      setSelectedOption4109(recOpt);
    }
  }, [adv4109?.forecast?.recommended_option_id, userPinnedOption]);

  const mergedVehicles = useMemo(() => {
    const out: Record<VehicleId, VehiclePreviewState> = {
      "4109": { ...INITIAL_VEHICLES["4109"] },
      "4088": { ...INITIAL_VEHICLES["4088"] },
      "4012": { ...INITIAL_VEHICLES["4012"] },
    };
    for (const id of ["4109", "4088", "4012"] as VehicleId[]) {
      const lv = activeVehiclesMap[id];
      if (!lv) continue;
      out[id] = {
        ...out[id],
        corridorKm: lv.corridor_km ?? out[id].corridorKm,
        chainageLabel: lv.chainage_label ?? out[id].chainageLabel,
        lateralOffsetM: lv.lateral_offset_m ?? out[id].lateralOffsetM,
        speedKmh: lv.speed_kmh ?? out[id].speedKmh,
        gearLabel: lv.gear_label ?? out[id].gearLabel,
        gradeLabel: lv.grade_label ?? out[id].gradeLabel,
        coolantC: lv.coolant_c !== undefined ? lv.coolant_c : out[id].coolantC,
        oilC: lv.oil_c ?? out[id].oilC,
        staleSeconds: lv.stale_seconds ?? out[id].staleSeconds,
        statusKind: lv.status_kind ?? out[id].statusKind,
      };
    }
    return out;
  }, [activeVehiclesMap]);

  const handleSelectVehicle = (id: VehicleId) => {
    if (id === selectedId) {
      setCameraResetNonce((n) => n + 1);
    }
    setSelectedId(id);
    setHoveredKm(null);
    if (id === "4088") {
      setTraceOpen(true);
    } else if (id === "4109") {
      setTraceOpen(false);
    }
  };

  const handleSetViewMode = (mode: "3d" | "2d") => {
    setViewMode(mode);
    setCameraResetNonce((n) => n + 1);
  };

  const handleSelectOption4109 = (opt: Option4109Id) => {
    setSelectedOption4109(opt);
    setUserPinnedOption(true);
    setDispatchError4109(null);
  };

  const handleSendAdvisory4109 = () => {
    // Strictly disabled unless Condense Live is connected!
    if (!bridgeUrl || !live.connected) return;
    const runId = adv4109?.run_id || undefined;
    const key = `4109:${runId || "live"}:${selectedOption4109}:${Date.now()}`;
    pendingKeyRef.current = key;
    cmdStartPerfRef.current = performance.now();
    advisoryPendingRef.current = true;
    setAdvisoryPending4109(true);
    setDispatchError4109(null);

    clearPendingTimer();
    pendingTimeoutRef.current = window.setTimeout(() => {
      if (pendingKeyRef.current === key) {
        pendingKeyRef.current = null;
        advisoryPendingRef.current = false;
        setAdvisoryPending4109(false);
        setDispatchError4109("Timeout (8s) awaiting matching Condense ledger receipt");
      }
    }, 8000);

    postBridgeCommand(bridgeUrl, {
      type: "approve_advisory",
      vehicle_id: "4109",
      option_id: selectedOption4109,
      run_id: runId,
      idempotency_key: key,
    }).catch((err) => {
      clearPendingTimer();
      pendingKeyRef.current = null;
      advisoryPendingRef.current = false;
      setAdvisoryPending4109(false);
      setDispatchError4109(`Command failed: ${err instanceof Error ? err.message : "network error"}`);
    });
  };

  const handleSimulateBlackout = () => {
    setSelectedId("4088");
    setTraceOpen(true);
    if (bridgeUrl && live.connected) {
      postBridgeCommand(bridgeUrl, { type: "simulate_blackout_4088", vehicle_id: "4088" }).catch(() => {});
    }
  };

  const handleInjectFault = () => {
    const nextReconnected = !truck4088Reconnected;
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
      postBridgeCommand(bridgeUrl, { type: "inject_poison_frame", vehicle_id: "4088" }).catch(() => {});
    }
  };

  const handleResetScenario = () => {
    if (bridgeUrl && live.connected) {
      clearPendingTimer();
      pendingKeyRef.current = null;
      advisoryPendingRef.current = false;
      setAdvisoryPending4109(false);
      setAdvisorySent4109(false);
      setDispatchError4109(null);
      setUserPinnedOption(false);
      postBridgeCommand(bridgeUrl, { type: "reset_scenario", vehicle_id: "4109" }).catch(() => {});
    }
  };

  const handleRewind10s = () => {
    if (recordedActive && recordedFrames.length > 0) {
      setReplayIdx((idx) => Math.max(0, idx - 10));
    } else {
      setClockSeconds((s) => s - 10);
    }
  };

  const activeVehicle = mergedVehicles[selectedId];
  const liveAdvisory = activeVehiclesMap[selectedId] ?? null;
  const rawReceipt4109 = activeReceiptsMap["4109"] ?? null;
  // Only show a 4109 receipt if it matches the active run_id (never display stale receipts from old runs!)
  const liveReceipt4109 =
    rawReceipt4109 &&
    (!adv4109?.run_id || !rawReceipt4109.run_id || rawReceipt4109.run_id === adv4109.run_id)
      ? rawReceipt4109
      : null;

  const breachRelKm =
    !advisorySent4109 && adv4109?.forecast?.breachKm != null
      ? adv4109.forecast.breachKm
      : null;
  const breachCorridorKm =
    breachRelKm !== null
      ? Math.min(4.45, mergedVehicles["4109"].corridorKm + breachRelKm)
      : null;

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
        cameraResetNonce={cameraResetNonce}
        breachCorridorKm={breachCorridorKm}
        breachRelKm={breachRelKm}
      />

      {/* Quiet floating top-right corridor identity chip */}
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
          542 → 744 m
        </span>
        <span className="h-3.5 w-px bg-[#CBD5E1]" aria-hidden />
        <span className="inline-flex items-center gap-1.5 text-[11px] text-[#334155] tabular-nums">
          <span
            className={`h-[7px] w-[7px] rounded-full ${
              live.connected
                ? "bg-[#0D9488]"
                : recordedActive
                  ? "bg-[#D97706]"
                  : "bg-[#64748B]"
            }`}
          />
          {live.connected
            ? "Condense Live (3 sim)"
            : recordedActive
              ? `Recorded Run (${replayIdx + 1}/${recordedFrames.length})`
              : "Offline Preview"}
        </span>
      </div>

      <DecisionCard
        vehicle={activeVehicle}
        selectedOption4109={selectedOption4109}
        onSelectOption4109={handleSelectOption4109}
        advisorySent4109={advisorySent4109}
        advisoryPending4109={advisoryPending4109}
        dispatchError4109={dispatchError4109}
        clientCmdRttMs={clientCmdRttMs}
        onSendAdvisory4109={handleSendAdvisory4109}
        liveReceipt4109={liveReceipt4109}
        liveAdvisory={liveAdvisory}
        liveConnected={live.connected}
        recordedActive={recordedActive}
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
        liveMetrics={activeMetrics}
        liveAdvisory={liveAdvisory}
        liveConnected={live.connected}
        recordedActive={recordedActive}
      />

      <BottomDock
        selectedId={selectedId}
        onSelectVehicle={handleSelectVehicle}
        advisorySent4109={advisorySent4109}
        truck4088Reconnected={truck4088Reconnected}
        traceOpen={traceOpen}
        onToggleTrace={() => setTraceOpen((o) => !o)}
        viewMode={viewMode}
        onSetViewMode={handleSetViewMode}
        simPaused={simPaused}
        onTogglePause={() => setSimPaused((p) => !p)}
        onRewind10s={handleRewind10s}
        onInjectFault={handleInjectFault}
        onInjectPoison={live.connected ? handleInjectPoison : undefined}
        onSimulateBlackout={live.connected ? handleSimulateBlackout : undefined}
        onResetScenario={live.connected ? handleResetScenario : undefined}
        liveConnected={live.connected}
        recordedActive={recordedActive}
        replayProgressLabel={
          recordedActive ? `${replayIdx + 1}/${recordedFrames.length}` : null
        }
        liveLatencyP50Ms={activeMetrics?.pipeline_latency.p50_ms ?? null}
        coolantC4109={mergedVehicles["4109"].coolantC ?? 104}
        coolantC4088={mergedVehicles["4088"].coolantC}
      />
    </div>
  );
}
