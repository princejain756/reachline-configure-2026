# Configure 2026 Jury Access & Verification Guide

- **Team**: Adelev8 Labs (`CFG-44CH`)
- **Project**: REACHLINE (Real-time fleet intervention decision support for heavy commercial vehicles climbing NH-75 Shiradi Ghat)
- **Condense Core Workspace**: `Adelev8 Labs` (`centralindia`, Release v3.0.0)
- **Live Console**: https://reachline.prince.sh
- **Live Condense Core Edge API**: https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/health
- **Additional technical proof**: [docs/EXTERNAL_CAN_VALIDATION.md](EXTERNAL_CAN_VALIDATION.md) · [docs/PRODUCTION_SCALE.md](PRODUCTION_SCALE.md) · [docs/evidence/](evidence/)
- **License**: MIT (`LICENSE`) for application code and synthetic tests; OpenStreetMap road geometry under ODbL (`https://www.openstreetmap.org/copyright`) with NASA SRTM elevation profiles (public domain) and Mapzen Terrain Tiles (`AWS Open Data`, runtime elevation/contours); Esri World Imagery runtime basemap tiles (`Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community`, subject to ArcGIS Online terms, streamed at runtime only and not bundled in this repo). The previously checked-in 8-window CSU sample file was deleted from the submitted `HEAD` tree in commit `f763b30` (retained in pre-cleanup Git history, commits `8021203` through `994b6e4`, and excluded from MIT).

## 1. Fast Read-Only Verification Without Credentials (< 45 seconds)

All commands and read-only console steps in Section 1 will not alter shared sandbox state for other jurors. Note that the `Condense Live` pill indicates live Kafka/SSE connectivity to `C5` (not independent per-truck cellular liveness, which is documented as a production watchdog item in [docs/PRODUCTION_SCALE.md](PRODUCTION_SCALE.md)).

1. **Check live Condense Core edge health and latency metrics**:
   ```bash
   curl -s https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/health | jq .
   ```
   Verify `"ok": true`, `"connected": true`, `messages_consumed`, `pipeline_latency` (`C1 -> C3` processing), and `c1_to_c5_latency` (`C1 -> C5` Kafka arrival inside `C5`). Note that `dlq_total` increments by `1/s` (~25% of consumed records) by design because Truck `4088`'s continuous `SPN 110 = 0xFE` fault emits `1 Hz` `spn_quarantine` audit records to `adelev8-labs_dlq_v1` (alongside malformed-frame test records) while healthy oil and fuel signals keep streaming.

2. **Inspect live per-vehicle advisories, raw J1939 bytes, and forecast branch eligibility (null-safe read-only GET)**:
   ```bash
   curl -s https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/state | jq '{
     v4109: (.vehicles."4109" | {coolant_c, status_kind, headline, maneuver_phase, recommended: .forecast.recommended_option_id, options: ((.forecast.options // []) | map({id, eligible, peak: .whole_maneuver_peak_c, reason: .ineligible_reason}))}),
     v4088: (.vehicles."4088" | {spn110_masked, stale_seconds, advisory_locked, oil_c, dm1_confirmed: .signal_quality.dm1_confirmed, bytes_hex: .j1939.bytes_hex}),
     v4012: (.vehicles."4012" | {coolant_c, speed_kmh, advisory_suppressed}),
     receipt_keys: ((.latest_receipts // {}) | keys)
   }'
   ```

   Inspect live `4088` raw `ET1` J1939 `bytes_hex` alongside `4109` forecast options directly:
   ```bash
   curl -s https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/state | jq '{
     v4088_bytes_hex: .vehicles."4088".j1939.bytes_hex,
     v4109_options: (.vehicles."4109".forecast.options // []),
     latest_receipts: .latest_receipts
   }'
   ```

3. **Open the live 3D console (shared sandbox)**: https://reachline.prince.sh
   - Top-right status pill reads `Condense Live (3 sim)` with live 1 Hz Server-Sent Events (`/api/stream`) and `/api/state` reconciliation. All fleet vehicles and interventions are simulated; no real truck is connected.
   - Switch between **`4109`** (active climb with authoritative Option A/B eligibility; wire ID `"gear3"` maps to the Gear 2 downshift maneuver), **`4088`** (`SPN 110 = 0xFE` masked, live `SPN 175` oil preserved for operator context, `14 s` elapsed invalid event-time lock, i.e., `15` consecutive samples on a steady `1 Hz` stream), and **`4012`** (stationary idling at `680 rpm` in Neutral at Gundya Bay, hot-soak suppressed).
   - Click **`Stream Trace`** to inspect the live 8-byte `PGN 65262 (ET1)` hex frame, Kafka partitions/offsets (`Show Topics`), and online RLS cooling / GVW observer state.

## 2. Optional Interactive Sandbox Actions (Mutates Shared Simulator State)

`Reset` and `Hold to Send` alter the shared simulation state across open viewers (no physical vehicle is affected).

1. Wait for `Condense Live` in the bottom dock, select **`4109`**, and check Option B (**`Downshift Gear 2`**). When `4109` is inside its critical Gear 2 window (`t = 13 to 120 s`), hold **`Hold to Send Gear 2 Advisory`** for `0.8 s` to send a closed-loop command through `C5 -> dispatch_commands_v1 -> C4 (idempotent ledger) -> dispatch_ledger_v1 -> C1 (sim plant)` and watch the matching `WO-RL-4109-xxxx` receipt and simulated shift into Gear 2 (`1,525 rpm`, `<= 11 km/h`) live.
2. If `4109` has already passed its dispatch window from a prior juror's run, click **`Condense Live -> Reset`** (`Live -> Reset` on narrow mobile screens) in the bottom dock to reset the shared simulator back to `KM 244.0` (`~13 to 120 s` window), or use the fallback [4:04 Demo Video](https://youtu.be/Goedkk9zhSo) and offline recorded replay (`npm run demo`).

## 3. Inspecting the Native Condense Core Pipeline (`Adelev8 Labs`)

Organizers and jury accounts assigned to the Configure 2026 hackathon workspace `Adelev8 Labs` (`centralindia`) can inspect the running backend directly in Condense Core:

1. Open https://app.condense.io/pipelines and select workspace **`Adelev8 Labs`**.
2. Confirm all 5 connectors are **`Running`** (`5` of `10` limit, `0/5` leftover drafts):
   - `C1: reachline-sim 2.0` (Input): Moving NH-75 ODE plant + 7-PGN SAE J1939 encoder + closed-loop `dispatch_ledger_v1` consumer.
   - `C2: reachline-gate 2.0` (Transform): Byte-strict J1939 decoder (recognizes `0xFB` parameter-specific and `0xFC..0xFD` reserved bytes grouped conservatively as `reserved_indicator`, plus `0xFE` error and `0xFF` N/A), single-frame `DM1` 2-bit lamp extraction and `SPN/FMI` corroboration (`CM = 0`), `dlq_v1` split.
   - `C3: reachline-reach 2.1` (Transform): Integral-form online RLS cooling observer + CAN-power GVW estimator + authoritative 3-policy forward ODE (`1.5 °C` safety guard band) + `61 s` (`WINDOW_MS = 61_000`) late-frame history cutoff.
   - `C4: reachline-ledger 2.0` (Output): Fail-closed safety & option-eligibility ledger (`12 s` freshness gate) with startup replay from earliest retained offset and write-before-commit idempotency.
   - `C5: reachline-edge 2.1` (Output, `Expose HTTPs Server` on `portNumber = 8080`): Live SSE + snapshot/health + rate-limited command proxy.
3. Click any connector to inspect **Observability** (CPU, RAM, Network I/O), **Alerts** (`Status == Error`), and **Logs** (structured JSON traces showing offsets, `ua_est`, `mass_est_t`, `work_order_id`, and `hydrated_ledger`).
4. Inspect the 6 prefixed Kafka topics (`6` of `10` limit, `3` partitions each, `RF = 2`, `SASL_PLAINTEXT` + `SCRAM-SHA-512`, `24 h` retention):
   - `adelev8-labs_raw_telemetry_v1`
   - `adelev8-labs_norm_telemetry_v1`
   - `adelev8-labs_dlq_v1`
   - `adelev8-labs_reach_advisories_v1`
   - `adelev8-labs_dispatch_commands_v1`
   - `adelev8-labs_dispatch_ledger_v1`

## 4. Optional Write Verification: Fail-Closed Rejections via `curl`

Note: `POST /api/command` returns a Kafka queue acknowledgment (`200 OK` confirms `C5` enqueued the command onto `adelev8-labs_dispatch_commands_v1` with a `trace_id`, NOT final ledger approval). The authoritative `C4` ledger verdict (`rejected_locked`, `rejected_suppressed`, `dispatched`, or `deduplicated`) arrives asynchronously on `adelev8-labs_dispatch_ledger_v1` and appears in `GET /api/state` under `.latest_receipts`. Wait at least `1 s` between commands to avoid `C5`'s `400 ms` rate limiter (or inspect `.latest_receipts["4088"]` and `.latest_receipts["4012"]` read-only in Section 1 Step 2):

```bash
# Locked 4088 (SPN 110 masked) -> C4 emits rejected_locked on dispatch_ledger_v1
curl -s -X POST https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/command \
  -H "Content-Type: application/json" \
  -d '{"type":"approve_advisory","vehicle_id":"4088","option_id":"layby1"}' | jq .

sleep 1

# Stationary parked 4012 -> C4 emits rejected_suppressed on dispatch_ledger_v1
curl -s -X POST https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/command \
  -H "Content-Type: application/json" \
  -d '{"type":"approve_advisory","vehicle_id":"4012","option_id":"layby1"}' | jq .

sleep 1

# Verify fresh receipts correlated in /api/state
curl -s https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/state | jq '.latest_receipts'
```

## 5. Reproducing Locally Offline (Zero Credentials Required)

Requires Node.js `>= 20`:

```bash
npm --prefix pipeline install
npm test                 # 7/7 tests: original synthetic SAE J1939 vectors & boundaries, ledger & ODE gates
npm run validate         # 9-case matrix, 210-case t=30s sweep, 240s all-tick default check & off-nominal diagnostics
npm --prefix web install
npm run demo             # Starts local console on http://localhost:3030 in Recorded Condense Run mode
```

To independently reproduce the `411 / 411` real-truck offline decoding check (`0` mismatches) with zero third-party bytes in the submitted `HEAD` tree, download `candump_kw_drive.zip` directly from Colorado State University (`docs/EXTERNAL_CAN_VALIDATION.md`) and run `node pipeline/scripts/verify-csu-candump.mjs <path-to-candump_kw_drive.txt> --min-windows 411`.

When disconnected from the live Condense ingress, the console automatically replays the bundled `154`-record historical `C3 2.0` Condense capture (`web/public/captures/condense_run_capture.ndjson`, containing `Partition 1, Offsets 10 to 13` for locked, suppressed, dispatched, and deduplicated receipts) in read-only mode with Play, Pause, and `-10s` controls. Note that the historical capture predates `C3 2.1`'s `1.5 °C` guard band; live verification runs on `C3 2.1` (`Offsets 15 & 16`) are documented separately in `README.md`.
