# Configure 2026 Jury Access & Verification Guide

- **Team**: Adelev8 Labs (`CFG-44CH`)
- **Project**: REACHLINE (Real-time thermal reach triage for heavy commercial vehicles climbing NH-75 Shiradi Ghat)
- **Condense Core Workspace**: `Adelev8 Labs` (`centralindia`, Release v3.0.0)
- **Live Console**: https://reachline.prince.sh
- **Live Condense Core Edge API**: https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/health
- **License**: MIT (`LICENSE`) for application code; OpenStreetMap road geometry under ODbL (`https://www.openstreetmap.org/copyright`)

## 1. Fast Verification Without Credentials (< 45 seconds)

1. **Check live Condense Core edge health and latency metrics**:
   ```bash
   curl -s https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/health | jq .
   ```
   Verify `"ok": true`, `"connected": true`, `messages_consumed`, `pipeline_latency` (`C1 -> C3`), and `c1_to_c5_latency` (`C1 -> C5`).

2. **Inspect live per-vehicle advisories, J1939 bytes, and forecast branch eligibility (read-only GET)**:
   ```bash
   curl -s https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/state | jq '.vehicles | {
     v4109: ."4109" | {coolant_c, status_kind, headline, maneuver_phase, recommended: .forecast.recommended_option_id, options: (.forecast.options | map({id, eligible, peak: .whole_maneuver_peak_c, reason: .ineligible_reason}))},
     v4088: ."4088" | {spn110_masked, stale_seconds, advisory_locked, oil_c, dm1_confirmed: .signal_quality.dm1_confirmed, bytes_hex: .j1939.bytes_hex},
     v4012: ."4012" | {coolant_c, speed_kmh, advisory_suppressed}
   }'
   ```

   Inspect live `4088` raw J1939 `bytes_hex` alongside `4109` forecast options directly:
   ```bash
   curl -s https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/state | jq '{
     v4088_bytes_hex: .vehicles."4088".j1939.bytes_hex,
     v4109_options: .vehicles."4109".forecast.options
   }'
   ```

3. **Open the live 3D console**: https://reachline.prince.sh
   - Top-right status pill reads `Condense Live (3 sim)` with live 1 Hz Server-Sent Events (`/api/stream`) and automatic `/api/state` polling reconciliation.
   - Switch between **`4109`** (active climb with authoritative Option A/B eligibility), **`4088`** (`SPN 110 = 0xFE` masked, live `SPN 175` oil backup, 15s event-time fail-closed lock), and **`4012`** (stationary in Neutral at Gundya Bay, hot-soak suppressed).
   - Click **`Stream Trace`** to inspect the live 8-byte `PGN 65262 (ET1)` hex frame, Kafka partitions/offsets (`Show Topics`), and online RLS cooling / GVW observer state.
   - Hold **`Hold to Send Turnout Advisory`** (or **`Hold to Send Gear 2 Advisory`**) for `0.8 s` on `4109` to send a real command through `C5 -> dispatch_commands_v1 -> C4 (idempotent ledger) -> dispatch_ledger_v1 -> C1 (sim plant)`, and watch the matching `WO-RL-4109-xxxx` work-order receipt and simulated truck response live.

## 2. Inspecting the Native Condense Core Pipeline (`Adelev8 Labs`)

Organizers and jury accounts assigned to the Configure 2026 hackathon workspace `Adelev8 Labs` (`centralindia`) can inspect the running backend directly in Condense Core:

1. Open **https://app.condense.io/pipelines** and select workspace **`Adelev8 Labs`**.
2. Confirm all 5 connectors are **`Running`** (`5` of `10` limit, `0/5` leftover drafts):
   - `C1: reachline-sim` (Input Connector): Moving NH-75 ODE plant + 7-PGN SAE J1939 encoder + closed-loop `dispatch_ledger_v1` consumer.
   - `C2: reachline-gate` (Transform): Byte-strict J1939 decoder, `0xFB..0xFD`/`0xFE`/`0xFF` separation, DM1 corroboration, `dlq_v1` split.
   - `C3: reachline-reach` (Transform): Integral-form online RLS cooling observer + CAN-power GVW estimator + authoritative 3-policy forward ODE + 61s watermark reorder buffer.
   - `C4: reachline-ledger` (Output Connector): Fail-closed safety & option-eligibility ledger with per-partition high-water offset replay on startup and write-after-ack commits.
   - `C5: reachline-edge-api` (Output Connector, `Expose HTTPs Server` on `portNumber=8080`): Unbuffered HTTP/2 SSE + snapshot/health + rate-limited command ingress.
3. Click any connector to inspect **Observability** (CPU, RAM, Network I/O), **Alerts**, and **Logs** (structured JSON per-stage traces showing offsets, `ua_est`, `mass_est_t`, `work_order_id`, and `hydrated_ledger`).
4. Inspect the 6 prefixed Kafka topics (`6` of `10` limit, `3` partitions each, `RF=2`, `SASL_PLAINTEXT` + `SCRAM-SHA-512`):
   - `adelev8-labs_raw_telemetry_v1`
   - `adelev8-labs_norm_telemetry_v1`
   - `adelev8-labs_dlq_v1`
   - `adelev8-labs_reach_advisories_v1`
   - `adelev8-labs_dispatch_commands_v1`
   - `adelev8-labs_dispatch_ledger_v1`

## 3. Verifying Fail-Closed Rejections via `curl`

Note: these `POST` commands write rejection receipts to the live `dispatch_ledger_v1` topic, so run them only if you want to observe fail-closed rejections live.

```bash
# Locked 4088 (SPN 110 masked) -> rejected_locked
curl -s -X POST https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/command \
  -H "Content-Type: application/json" \
  -d '{"type":"approve_advisory","vehicle_id":"4088","option_id":"layby1"}'

# Stationary parked 4012 -> rejected_suppressed
curl -s -X POST https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/command \
  -H "Content-Type: application/json" \
  -d '{"type":"approve_advisory","vehicle_id":"4012","option_id":"layby1"}'
```

## 4. Reproducing Locally Offline (Zero Credentials Required)

```bash
npm test                 # Runs full J1939 golden vector, eligibility, replay & ODE tests
npm run validate         # Runs 9-case accuracy matrix, 210-case safety sweep & 240s replay
npm --prefix web install
npm run demo             # Starts local console on http://localhost:3030 in Recorded Condense Run mode
```

When disconnected from the live Condense ingress, the console automatically plays back the bundled single-run Condense capture (`web/public/captures/condense_run_capture.ndjson`) in read-only mode with working Play, Pause, and `-10s` rewind controls.
