export interface KafkaTopicOffset {
  p: number | null | undefined;
  o: string | number | null | undefined;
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
  pipeline_latency: {
    n: number;
    last_ms: number | null;
    p50_ms: number | null;
    p95_ms: number | null;
    min_ms: number | null;
    max_ms: number | null;
  };
  command_latency: {
    n: number;
    last_ms: number | null;
    p50_ms: number | null;
    p95_ms: number | null;
  };
}

export interface LiveReceipt {
  status: "dispatched" | "deduplicated" | "rejected_locked";
  work_order_id: string | null;
  vehicle_id: string;
  option_id: string;
  e2e_cmd_ms: number;
  reason?: string;
  ledger_partition?: number;
  ledger_offset?: string;
}

export interface LiveForecastOption {
  id: string;
  title: string;
  total_min: number;
  whole_maneuver_peak_c: number;
  arrival_temp_c: number;
  summary: string;
  cab_preview: string;
}

export interface LiveForecastData {
  breachKm: number;
  breachEtaSec: number;
  turnoutEtaSec: number;
  marginSec: number;
  current18Kmh: { km: number; tempC: number }[];
  layby1Approach: { km: number; tempC: number }[];
  layby1PostCool: { km: number; tempC: number }[];
  gear3Alt: { km: number; tempC: number }[];
  options?: LiveForecastOption[];
}

export interface LiveVehicleAdvisory {
  vehicle_id: "4109" | "4088" | "4012";
  corridor_km?: number;
  chainage_label?: string;
  lateral_offset_m?: number;
  speed_kmh?: number;
  gear_label?: string;
  grade_label?: string;
  coolant_c: number;
  oil_c: number;
  fuel_c: number;
  spn110_masked: boolean;
  stale_seconds: number;
  advisory_locked: boolean;
  advisory_suppressed?: boolean;
  status_kind: "critical" | "locked" | "bay";
  maneuver_phase?: string;
  approved_work_order_id?: string | null;
  pipeline_e2e_ms: number;
  forecast?: LiveForecastData | null;
  observer_state?: {
    ua_scale_est: number;
    mass_est_t: number;
    uncertainty_c: number;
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
  j1939?: {
    bytes_hex: string[];
  };
  gate_metrics?: {
    dlq_count_vehicle: number;
    duplicates_dropped: number;
    total_rejected_dlq?: number;
    total_spn_quarantine?: number;
  };
}

export interface LiveBridgeState {
  mode: "live" | "offline";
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
    idempotency_key?: string;
  }
): Promise<{ ok: boolean; trace_id?: string; t_click_ms?: number }> {
  const res = await fetch(`${bridgeUrl}/api/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}
