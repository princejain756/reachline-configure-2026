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
  let lastLedgerTsMs = 0;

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
            lastLedgerTsMs = 0;
          }
        }
      } else if (topic.includes("dlq") || payload.schema_version === "reachline.dlq.v2") {
        dlqTotal += 1;
        curOffsets.dlq = { p: rec.partition ?? 1, o: rec.offset ?? null };
      } else if (topic.includes("dispatch_ledger") || payload.schema_version === "reachline.ledger.v2") {
        const vid = payload.vehicle_id as VehicleId;
        if (vid === "4109" || vid === "4088" || vid === "4012") {
          const prevRec = curReceipts[vid];
          const incomingReceipt: LiveReceipt = {
            ...payload,
            ledger_partition: rec.partition,
            ledger_offset: rec.offset,
          };
          // Preserve original dispatched latency/status when a subsequent deduplicated receipt has the same work_order_id
          if (
            !(
              prevRec &&
              prevRec.status === "dispatched" &&
              incomingReceipt.status === "deduplicated" &&
              prevRec.work_order_id &&
              prevRec.work_order_id === incomingReceipt.work_order_id
            )
          ) {
            curReceipts[vid] = incomingReceipt;
          }
          curOffsets.ledger = { p: rec.partition ?? 0, o: rec.offset ?? null };
          lastLedgerTsMs = Number(
            payload.t_ledger_ms || payload.t_click_ms || payload.event_time_ms || lastLedgerTsMs
          );
        }
      }
    } catch {
      // ignore malformed line
    }
  }
  if (lastLedgerTsMs > 0 && frames.length > 0) {
    const tail = frames[frames.length - 1];
    frames.push({
      ...tail,
      tsMs: Math.max(tail.tsMs, lastLedgerTsMs),
      receipts: { ...curReceipts },
      offsets: { ...curOffsets },
      dlqTotal,
    });
  }
  return frames;
}

function isNewerReceipt(
  cur: LiveReceipt | undefined,
  inc: LiveReceipt,
  activeRunId: string | null
): boolean {
  if (!cur) return true;
  if (activeRunId) {
    const curActive = cur.run_id === activeRunId;
    const incActive = inc.run_id === activeRunId;
    if (curActive && inc.run_id && !incActive) return false;
    if (!curActive && incActive) return true;
  }
  const curTs = Number(cur.t_ledger_ms ?? cur.t_click_ms ?? cur.t_bridge_ms ?? 0);
  const incTs = Number(inc.t_ledger_ms ?? inc.t_click_ms ?? inc.t_bridge_ms ?? 0);
  if (incTs !== curTs) return incTs > curTs;
  const curOff = cur.ledger_offset != null ? Number(cur.ledger_offset) : -1;
  const incOff = inc.ledger_offset != null ? Number(inc.ledger_offset) : -1;
  if (Number.isFinite(curOff) && Number.isFinite(incOff) && incOff !== curOff) {
    return incOff > curOff;
  }
  return true;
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
  const acceptedReceiptRunRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const logicalKeyRef = useRef<{ runId: string; optionId: Option4109Id; key: string } | null>(null);
  const latestAcceptedReceiptRef = useRef<Partial<Record<VehicleId, LiveReceipt>>>({});
  const pendingBaselineRef = useRef<{ runId: string; ts: number; offset: number } | null>(null);
  const pendingTimeoutRef = useRef<number | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const latestVehicleTsRef = useRef<Partial<Record<VehicleId, { runId?: string; ts: number }>>>({});
  const lastApprovedWoRef = useRef<string | null>(null);
  const [traceOpen, setTraceOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"3d" | "2d">("3d");
  const [cameraResetNonce, setCameraResetNonce] = useState(0);
  const [hoveredKm, setHoveredKm] = useState<number | null>(null);
  const [simPaused, setSimPaused] = useState(false);
  const [clockSeconds, setClockSeconds] = useState(CORRIDOR_META.baseClockSeconds);
  const [recordedFrames, setRecordedFrames] = useState<RecordedTickFrame[]>([]);
  const [captureLoadError, setCaptureLoadError] = useState<string | null>(null);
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

  // Correlate incoming receipts STRICTLY to the pending command's idempotency_key and active-run baseline
  const reconcileReceipt = (rec: LiveReceipt | undefined | null) => {
    if (!rec || rec.vehicle_id !== "4109") return;
    const base = pendingBaselineRef.current;
    if (base && (!rec.run_id || rec.run_id === base.runId)) {
      const recTs = Number(rec.t_ledger_ms ?? rec.t_click_ms ?? rec.t_bridge_ms ?? 0);
      const recOff = rec.ledger_offset != null ? Number(rec.ledger_offset) : -1;
      if (recTs < base.ts || (recTs === base.ts && base.offset >= 0 && recOff <= base.offset)) {
        return;
      }
    }
    const logical = logicalKeyRef.current;
    const recRun = rec.run_id || activeRunIdRef.current || "live";
    const trackedKey =
      pendingKeyRef.current ??
      (logical && logical.runId === recRun ? logical.key : null);
    if (trackedKey && rec.idempotency_key && rec.idempotency_key === trackedKey) {
      clearPendingTimer();
      pendingKeyRef.current = null;
      pendingBaselineRef.current = null;
      logicalKeyRef.current = null;
      advisoryPendingRef.current = false;
      setAdvisoryPending4109(false);
      if (rec.status === "dispatched" || rec.status === "deduplicated") {
        acceptedReceiptRunRef.current = recRun;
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

  // Single monotonic receipt gate shared by snapshot polling and SSE events
  const acceptIncomingReceipt = (rec: LiveReceipt | undefined | null): boolean => {
    if (!rec?.vehicle_id) return false;
    const vid = rec.vehicle_id as VehicleId;
    if (!isNewerReceipt(latestAcceptedReceiptRef.current[vid], rec, activeRunIdRef.current)) {
      return false;
    }
    latestAcceptedReceiptRef.current[vid] = rec;
    if (vid === "4109") reconcileReceipt(rec);
    return true;
  };

  // Load real recorded Condense capture for offline / disconnected read-only playback
  useEffect(() => {
    fetch("/captures/condense_run_capture.ndjson")
      .then((res) => {
        if (!res.ok) throw new Error(`Capture HTTP ${res.status}`);
        return res.text();
      })
      .then((txt) => {
        const parsed = parseRecordedCapture(txt);
        if (parsed.length > 0) {
          setRecordedFrames(parsed);
          setCaptureLoadError(null);
        } else {
          setCaptureLoadError("Capture file empty");
        }
      })
      .catch((err) => {
        setCaptureLoadError(err instanceof Error ? err.message : "Capture unavailable");
      });
  }, []);

  // Live SSE subscription + automatic /api/state polling reconciliation
  useEffect(() => {
    if (!bridgeUrl) return;
    let unmounted = false;
    let es: EventSource | null = null;
    let pollTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let lastEventAt = 0;

    const isFreshVehicle = (vid: VehicleId, incoming: LiveVehicleAdvisory) => {
      const meta = latestVehicleTsRef.current[vid];
      if (!meta) return true;
      return (incoming.event_time_ms ?? 0) >= meta.ts;
    };

    const applySnapshot = (data: {
      metrics?: LiveBridgeState["metrics"];
      vehicles?: LiveBridgeState["vehicles"];
      latest_receipts?: LiveBridgeState["receipts"];
    }) => {
      lastEventAt = Date.now();
      const raw4109 = data.vehicles?.["4109"];
      const v4109Fresh = raw4109 ? isFreshVehicle("4109", raw4109) : false;
      if (raw4109 && v4109Fresh && raw4109.run_id && activeRunIdRef.current && raw4109.run_id !== activeRunIdRef.current) {
        // Fresh scenario run started -> clear stale pending/sent/error UI state cleanly
        clearPendingTimer();
        requestSeqRef.current += 1;
        pendingKeyRef.current = null;
        pendingBaselineRef.current = null;
        logicalKeyRef.current = null;
        cmdStartPerfRef.current = null;
        advisoryPendingRef.current = false;
        acceptedReceiptRunRef.current = null;
        lastApprovedWoRef.current = null;
        setAdvisoryPending4109(false);
        setAdvisorySent4109(false);
        setDispatchError4109(null);
        setClientCmdRttMs(null);
        setUserPinnedOption(false);
      }
      if (raw4109 && v4109Fresh && raw4109.run_id) activeRunIdRef.current = raw4109.run_id;

      const freshVehicles: LiveBridgeState["vehicles"] = {};
      for (const [k, incoming] of Object.entries(data.vehicles || {})) {
        if (!incoming) continue;
        const vid = k as VehicleId;
        if (isFreshVehicle(vid, incoming)) {
          freshVehicles[vid] = incoming;
          latestVehicleTsRef.current[vid] = {
            runId: incoming.run_id,
            ts: incoming.event_time_ms ?? 0,
          };
        }
      }

      const acceptedReceipts: LiveBridgeState["receipts"] = {};
      for (const [vid, inc] of Object.entries(data.latest_receipts || {})) {
        if (inc && acceptIncomingReceipt(inc)) {
          acceptedReceipts[vid as VehicleId] = inc;
        }
      }

      setLive((prev) => ({
        mode: "live",
        connected: Boolean(data.metrics?.connected),
        bridgeUrl,
        metrics: data.metrics || null,
        vehicles: { ...prev.vehicles, ...freshVehicles },
        receipts: { ...(prev.receipts || {}), ...acceptedReceipts },
      }));
      if (freshVehicles["4088"]) {
        setTruck4088Reconnected(!freshVehicles["4088"].spn110_masked);
      }
      const v4109 = freshVehicles["4109"];
      if (v4109) {
        const hasWo = Boolean(v4109.approved_work_order_id);
        const runKey = v4109.run_id || activeRunIdRef.current || "live";
        if (hasWo) {
          clearPendingTimer();
          pendingKeyRef.current = null;
          pendingBaselineRef.current = null;
          logicalKeyRef.current = null;
          advisoryPendingRef.current = false;
          acceptedReceiptRunRef.current = runKey;
          setAdvisoryPending4109(false);
          setDispatchError4109(null);
        }
        const acceptedForRun =
          acceptedReceiptRunRef.current !== null &&
          acceptedReceiptRunRef.current === runKey;
        setAdvisorySent4109(hasWo || acceptedForRun);
      }

      if (v4109) {
        const ts = v4109.event_time_ms ?? Date.now();
        const d = new Date(ts);
        setClockSeconds(
          (d.getUTCHours() * 3600 +
            d.getUTCMinutes() * 60 +
            d.getUTCSeconds() +
            19800) %
            86400
        );
      }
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
          if (!isFreshVehicle(v.vehicle_id, v)) return;
          latestVehicleTsRef.current[v.vehicle_id] = {
            runId: v.run_id,
            ts: v.event_time_ms ?? 0,
          };
          if (v.vehicle_id === "4109" && v.run_id && activeRunIdRef.current && v.run_id !== activeRunIdRef.current) {
            clearPendingTimer();
            requestSeqRef.current += 1;
            pendingKeyRef.current = null;
            pendingBaselineRef.current = null;
            logicalKeyRef.current = null;
            cmdStartPerfRef.current = null;
            advisoryPendingRef.current = false;
            acceptedReceiptRunRef.current = null;
            lastApprovedWoRef.current = null;
            setAdvisoryPending4109(false);
            setAdvisorySent4109(false);
            setDispatchError4109(null);
            setClientCmdRttMs(null);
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
            const runKey = v.run_id || activeRunIdRef.current || "live";
            if (hasWo) {
              clearPendingTimer();
              pendingKeyRef.current = null;
              pendingBaselineRef.current = null;
              logicalKeyRef.current = null;
              advisoryPendingRef.current = false;
              acceptedReceiptRunRef.current = runKey;
              setAdvisoryPending4109(false);
              setDispatchError4109(null);
            }
            const acceptedForRun =
              acceptedReceiptRunRef.current !== null &&
              acceptedReceiptRunRef.current === runKey;
            setAdvisorySent4109(hasWo || acceptedForRun);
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
          if (!acceptIncomingReceipt(rec)) return;
          const vid = rec.vehicle_id as VehicleId;
          setLive((prev) => ({
            ...prev,
            metrics: data.metrics || prev.metrics,
            receipts: { ...(prev.receipts || {}), [vid]: rec },
          }));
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
    const rawRec4109 = currentRecordedFrame.receipts["4109"];
    const matchingRec4109 =
      rawRec4109 &&
      (!v4109?.run_id || !rawRec4109.run_id || rawRec4109.run_id === v4109.run_id)
        ? rawRec4109
        : null;
    if (v4109 || matchingRec4109) {
      const recDispatched =
        matchingRec4109?.status === "dispatched" ||
        matchingRec4109?.status === "deduplicated";
      setAdvisorySent4109(Boolean(v4109?.approved_work_order_id || recDispatched));
    }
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

  const adv4109 = activeVehiclesMap["4109"] ?? null;
  const rawReceipt4109Effect = activeReceiptsMap["4109"] ?? null;
  const matchedReceipt4109 =
    rawReceipt4109Effect &&
    (!adv4109?.run_id || !rawReceipt4109Effect.run_id || rawReceipt4109Effect.run_id === adv4109.run_id)
      ? rawReceipt4109Effect
      : null;

  // Track approved option cleanly when a work order is active; otherwise track C3's recommended option unless user clicked one
  useEffect(() => {
    const approvedWo = adv4109?.approved_work_order_id ?? matchedReceipt4109?.work_order_id ?? null;
    const rawOpt = adv4109?.approved_option ?? matchedReceipt4109?.option_id ?? null;
    const approvedOpt = rawOpt === "layby1" || rawOpt === "gear3" ? rawOpt : null;

    if (approvedWo && approvedWo !== lastApprovedWoRef.current) {
      lastApprovedWoRef.current = approvedWo;
      if (approvedOpt) {
        setSelectedOption4109(approvedOpt);
        setUserPinnedOption(false);
        return;
      }
    } else if (!approvedWo) {
      lastApprovedWoRef.current = null;
    }

    if (!userPinnedOption) {
      const targetOpt = approvedWo && approvedOpt ? approvedOpt : adv4109?.forecast?.recommended_option_id;
      if (targetOpt === "layby1" || targetOpt === "gear3") {
        setSelectedOption4109(targetOpt);
      }
    }
  }, [
    adv4109?.approved_work_order_id,
    adv4109?.approved_option,
    matchedReceipt4109?.work_order_id,
    matchedReceipt4109?.option_id,
    adv4109?.forecast?.recommended_option_id,
    userPinnedOption,
  ]);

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
    const runId = adv4109?.run_id || activeRunIdRef.current || "live";
    const unresolved = logicalKeyRef.current;
    if (unresolved && unresolved.runId === runId && unresolved.optionId !== opt) {
      const lockedLabel = unresolved.optionId === "layby1" ? "Ghat Turnout" : "Downshift Gear 2";
      setDispatchError4109(
        `Unresolved ${lockedLabel} dispatch in this run. Retry ${lockedLabel} or wait for ledger confirmation / scenario reset.`
      );
    } else {
      setDispatchError4109(null);
    }
  };

  const handleSendAdvisory4109 = () => {
    // Strictly disabled unless Condense Live is connected and C3 marks option eligible during critical climb!
    if (!bridgeUrl || !live.connected || advisorySent4109 || advisoryPendingRef.current) return;
    const optObj = adv4109?.forecast?.options?.find((o) => o.id === selectedOption4109);
    if (adv4109?.status_kind !== "critical" || !optObj?.eligible) return;
    const runId = adv4109?.run_id || undefined;
    const logicalRunId = runId || "live";
    const existingLogical = logicalKeyRef.current;
    if (
      existingLogical &&
      existingLogical.runId === logicalRunId &&
      existingLogical.optionId !== selectedOption4109
    ) {
      const lockedLabel = existingLogical.optionId === "layby1" ? "Ghat Turnout" : "Downshift Gear 2";
      setDispatchError4109(
        `Cannot switch maneuver while ${lockedLabel} dispatch is unresolved in this run. Retry ${lockedLabel} or wait for ledger confirmation / scenario reset.`
      );
      return;
    }
    const reqSeq = ++requestSeqRef.current;
    const prevRec = latestAcceptedReceiptRef.current["4109"];
    if (prevRec && (!prevRec.run_id || prevRec.run_id === logicalRunId)) {
      pendingBaselineRef.current = {
        runId: logicalRunId,
        ts: Number(prevRec.t_ledger_ms ?? prevRec.t_click_ms ?? prevRec.t_bridge_ms ?? 0),
        offset: prevRec.ledger_offset != null ? Number(prevRec.ledger_offset) : -1,
      };
    } else {
      pendingBaselineRef.current = null;
    }
    const key =
      existingLogical && existingLogical.runId === logicalRunId
        ? existingLogical.key
        : `4109:${logicalRunId}:${selectedOption4109}:${Date.now().toString(36)}`;
    logicalKeyRef.current = { runId: logicalRunId, optionId: selectedOption4109, key };
    pendingKeyRef.current = key;
    cmdStartPerfRef.current = performance.now();
    advisoryPendingRef.current = true;
    setAdvisoryPending4109(true);
    setDispatchError4109(null);

    clearPendingTimer();
    pendingTimeoutRef.current = window.setTimeout(() => {
      if (requestSeqRef.current === reqSeq && pendingKeyRef.current === key) {
        pendingKeyRef.current = null;
        pendingBaselineRef.current = null;
        cmdStartPerfRef.current = null;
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
      if (requestSeqRef.current !== reqSeq || pendingKeyRef.current !== key) return;
      clearPendingTimer();
      pendingKeyRef.current = null;
      pendingBaselineRef.current = null;
      cmdStartPerfRef.current = null;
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
      postBridgeCommand(bridgeUrl, { type: "reset_scenario", vehicle_id: "4109" }).catch((err) => {
        setDispatchError4109(`Reset failed: ${err instanceof Error ? err.message : "network error"}`);
      });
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

  const hasStreamData = live.connected || recordedActive;
  const availableVehicles: Record<VehicleId, boolean> = {
    "4109": !hasStreamData || Boolean(activeVehiclesMap["4109"]),
    "4088": !hasStreamData || Boolean(activeVehiclesMap["4088"]),
    "4012": !hasStreamData || Boolean(activeVehiclesMap["4012"]),
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#CFE4D3]">
      <CorridorMap
        vehicles={mergedVehicles}
        availableVehicles={availableVehicles}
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
      <div className="pointer-events-none absolute top-3 left-3 right-3 lg:top-5 lg:left-auto lg:right-5 z-20 h-[34px] rounded-full bg-[#FFFFFF]/92 backdrop-blur-md border border-[#FFFFFF]/90 rl-float-chip px-3 lg:px-3.5 flex lg:inline-flex items-center justify-between lg:justify-start gap-2 lg:gap-3 select-none">
        <div className="inline-flex items-center gap-2">
          <span className="h-[19px] w-[19px] rounded-[5px] bg-[#0F172A] text-[#FFFFFF] inline-flex items-center justify-center text-[10.5px] font-bold">
            R
          </span>
          <span className="text-[11.5px] font-semibold tracking-[0.08em] text-[#0F172A]">
            REACHLINE
          </span>
        </div>
        <span className="hidden sm:inline-block h-3.5 w-px bg-[#CBD5E1]" aria-hidden />
        <span className="hidden sm:inline text-[11.5px] font-medium text-[#1E293B]">
          NH-75 Shiradi Ghat
        </span>
        <span className="hidden md:inline font-mono-tech text-[11px] text-[#475569]">
          542 → 744 m
        </span>
        <span className="hidden sm:inline-block h-3.5 w-px bg-[#CBD5E1]" aria-hidden />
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
        captureLoadError={captureLoadError}
        replayProgressLabel={
          recordedActive ? `${replayIdx + 1}/${recordedFrames.length}` : null
        }
        liveLatencyP50Ms={activeMetrics?.pipeline_latency.p50_ms ?? null}
        coolantC4109={mergedVehicles["4109"].coolantC ?? 104}
        coolantC4088={mergedVehicles["4088"].coolantC}
        availableVehicles={availableVehicles}
      />
    </div>
  );
}
