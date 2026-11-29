export interface KafkaTopicOffset {
  p: number | null | undefined;
  o: string | number | null | undefined;
}

export interface LatencySummary {
  n: number;
  last_ms: number | null;
  p50_ms: number | null;
  p95_ms: number | null;
  min_ms: number | null;
  max_ms: number | null;
}

export interface LiveMetrics {
  connected: boolean;
  messages_consumed: number;
  dlq_total: number;
  offsets: {
    raw: KafkaTopicOffset | null;
    norm: KafkaTopicOffset | null;
    reach: KafkaTopicOffset | null;
    dlq: KafkaTopicOffset | null;
    ledger: KafkaTopicOffset | null;
  };
  pipeline_latency: LatencySummary;
  c1_to_c5_latency?: LatencySummary;
  command_latency: LatencySummary;
}

export interface LiveReceipt {
  status:
    | "dispatched"
    | "deduplicated"
    | "rejected_locked"
    | "rejected_suppressed"
    | "rejected_stale"
    | "rejected_cold_state"
    | "rejected_not_critical"
    | "rejected_option_ineligible"
    | "rejected_run_mismatch";
  work_order_id: string | null;
  idempotency_key?: string;
  run_id?: string | null;
  vehicle_id: string;
  option_id: string;
  e2e_cmd_ms: number;
  reason?: string;
  t_click_ms?: number;
  t_ledger_ms?: number;
  t_bridge_ms?: number;
  ledger_partition?: number;
  ledger_offset?: string;
}

export interface LiveForecastOption {
  id: string;
  title: string;
  eligible: boolean;
  ineligible_reason?: string | null;
  total_min: number | null;
  cooldown_min?: number | null;
  target_rpm?: number;
  target_speed_kmh?: number;
  fan_speed_pct?: number;
  fan_delta_pct?: number;
  whole_maneuver_peak_c: number;
  arrival_temp_c: number;
  summary: string;
  cab_preview: string;
}

export interface LiveForecastData {
  baseline_outcome?: "breaches_derate" | "reaches_bay_below_limit" | "horizon_exhausted";
  baseline_peak_c?: number;
  breachKm: number | null;
  breachEtaSec: number | null;
  turnoutPassed?: boolean;
  turnoutDistKm?: number;
  destDistKm?: number;
  turnoutEtaSec: number | null;
  cooldownSec?: number | null;
  marginSec: number | null;
  recommended_option_id?: "layby1" | "gear3" | null;
  current18Kmh: { km: number; tempC: number }[];
  layby1Approach: { km: number; tempC: number }[];
  layby1PostCool: { km: number; tempC: number }[];
  gear3Alt: { km: number; tempC: number }[];
  options?: LiveForecastOption[];
}

export interface LiveHistorySample {
  t_ms: number;
  coolant_c: number | null;
  oil_c: number | null;
  masked: boolean;
  replayed?: boolean;
}

export interface LiveVehicleAdvisory {
  run_id?: string;
  event_id?: string;
  event_time_ms?: number;
  vehicle_id: "4109" | "4088" | "4012";
  corridor_km?: number;
  chainage_label?: string;
  lateral_offset_m?: number;
  speed_kmh?: number;
  gear_label?: string;
  grade_label?: string;
  coolant_c: number | null;
  oil_c: number;
  fuel_c: number;
  spn110_masked: boolean;
  stale_seconds: number;
  advisory_locked: boolean;
  advisory_suppressed?: boolean;
  status_kind: "critical" | "locked" | "bay";
  headline?: string;
  maneuver_phase?: string;
  approved_work_order_id?: string | null;
  approved_option?: string | null;
  pipeline_e2e_ms: number;
  forecast?: LiveForecastData | null;
  history_samples?: LiveHistorySample[];
  observer_state?: {
    ua_scale_est: number;
    mass_est_t: number;
    mass_is_prior?: boolean;
    residual_c?: number | null;
    rmse_c: number;
    reordered_frames: number;
    recovered_burst_frames: number;
  };
  kafka_trace?: {
    raw_partition: number;
    raw_offset: string;
    norm_partition: number;
    norm_offset: string;
  };
  reach_partition?: number;
  reach_offset?: string;
  signal_quality?: {
    spn110: string;
    naive_legacy_coolant_c: number;
    dm1_confirmed?: boolean;
  };
  j1939?: {
    bytes_hex: string[];
    dm1?: {
      active: boolean;
      spn: number;
      fmi: number;
      oc: number;
      amberLamp: boolean;
      redLamp: boolean;
    };
  };
  gate_metrics?: {
    dlq_count_vehicle: number;
    duplicates_dropped: number;
    total_rejected_dlq?: number;
    total_spn_quarantine?: number;
  };
}

export interface LiveBridgeState {
  mode: "live" | "recorded" | "offline";
  connected: boolean;
  bridgeUrl: string | null;
  metrics: LiveMetrics | null;
  vehicles: Partial<Record<"4109" | "4088" | "4012", LiveVehicleAdvisory>>;
  receipts: Partial<Record<"4109" | "4088" | "4012", LiveReceipt>>;
}

export function getConfiguredBridgeUrl(): string | null {
  const url = process.env.NEXT_PUBLIC_BRIDGE_URL?.trim();
  if (!url) return null;
  return url.replace(/\/+$/, "");
}

export async function postBridgeCommand(
  bridgeUrl: string,
  payload: {
    type:
      | "approve_advisory"
      | "inject_fault_4088"
      | "restore_4088"
      | "simulate_blackout_4088"
      | "inject_poison_frame"
      | "reset_scenario";
    vehicle_id?: string;
    option_id?: string;
    run_id?: string;
    idempotency_key?: string;
  }
): Promise<{ ok: boolean; trace_id?: string; idempotency_key?: string; t_click_ms?: number; error?: string }> {
  const res = await fetch(`${bridgeUrl}/api/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  let data: { ok?: boolean; trace_id?: string; idempotency_key?: string; t_click_ms?: number; error?: string } = {};
  try {
    data = await res.json();
  } catch {
    // non-JSON response
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return { ok: true, ...data };
}
