# Production Scale, Timing Semantics & Bosch MPS Integration

This document defines the exact boundaries between what is currently running and measured in our Configure 2026 Condense sandbox (`3` simulated vehicles) and what is required for a `100x` (`300`-vehicle) production deployment.

All `100x` resource numbers below are **planning estimates and sizing hypotheses, not live load-test benchmarks**.

## 1. 100x capacity planning model (`3` -> `300` commercial vehicles)

| Dimension | Current Sandbox (Measured) | 100x Target (Planning Estimate, Untested) | Engineering Notes |
| :-- | :-- | :-- | :-- |
| Active vehicles | `3` simulated trucks | `300` live tractors | Keyed strictly by `vehicle_id` across all Kafka topics. |
| Raw gateway envelopes (`1 Hz`) | `3 msg/s` (`raw_telemetry_v1`) | `300 msg/s` | `2,100` constituent PGNs/s if 7 PGNs are bundled per 1 Hz snapshot (`~30,000` raw CAN frames/s before edge downsampling of 100 Hz `EEC1`). |
| Advisory payload bandwidth | `~14 KB/s` across 3 bundled vehicles (`6,032.5 B` median for `4109`, `4,176 B` for `4088`, `4,125 B` for `4012` in capture) | `~1.81 MB/s` median-based primary ingress estimate (`~3.62 MB/s` across `RF = 2`); `~2.53 MB/s` primary (`~5.05 MB/s` across `RF = 2`) at the captured `8,423 B` peak record | Median-based primary ingress estimate multiplies the `6,032.5 B` climbing-truck JSON median (`4109`, dominated by the 60-sample chart history array) across 300 active climbing trucks (for comparison, the largest single captured advisory is `8,423 B`, which implies `~2.53 MB/s` primary / `~5.05 MB/s` `RF = 2` if all 300 vehicles emitted peak records simultaneously). Delta-encoding or externalizing chart history substantially shrinks broker payload writes. |
| `C3` stateful history buffer (`61 s`) | `~183` samples in RAM (`~61` inclusive 1 Hz samples/truck) | `~18,300` samples in RAM | Bounded per-vehicle ring buffer (`WINDOW_MS = 61_000`). Memory footprint must be profiled under full 300-truck soak testing. |
| `C3` forward ODE compute | `3` rollouts/s (1 climbing truck + 2 vehicles monitored) | Up to `900` rollouts/s worst case | Hypothesis: partitioning `norm_telemetry_v1` across `12` to `16` partitions with **`4` to `6` partition-owned stateful `C3` workers** isolates hot corridors while keeping observer history partitioned cleanly (not stateless). Exact per-pod CPU and ODE runtime require load-test profiling. |
| `C5` edge SSE fan-out | Single-pod HTTP/SSE ingress | Horizontally scaled read-only SSE replicas + Redis/Kafka fan-out | Separate read-only dispatcher streams from authenticated `POST /api/command` write pods. |

## 2. Three distinct clocks & total cellular blackout behavior

A real telematics deployment cannot treat all timeouts as one clock. REACHLINE currently separates three timing mechanisms, and production adds a fourth:

1. **Invalid-coolant event-time lock (`C3`, `LOCK_SLA_SECONDS = 15`)**: Triggers at **`14 s` elapsed invalid event time** (`15` consecutive samples on a steady `1 Hz` stream) before latching `advisory_locked = true` on `4088`, while `C4` inhibits dispatch immediately on the first masked sample (`spn110_masked === true`).
2. **Dispatch ledger freshness gate (`C4`, `12 s` wall-clock ceiling)**: Checks both `event_time_ms` and `t_reach_ms` against current wall time (`<= 12 s`) before minting a work order. **During total cellular silence**, vehicle event time stops advancing so `C3` emits no new advisory, while `C4` automatically rejects any dispatch attempt once the cached advisory ages past `12 s`.
3. **Late-frame history cutoff (`C3`, `WINDOW_MS = 61_000`)**: Rejects frames older than `maxEventTimeMs - 61_000 ms` to `dlq_v1` (`late_beyond_watermark`). This `61 s` window is a **lateness tolerance and chart-history cutoff**, NOT a processing delay, which is why live streaming latency stayed at `p50 = 11 ms` / `p95 = 18 ms` (`C1 -> C3`) in our `19:16 IST` `final_health.json` snapshot (and `18 ms` p95 in the `12:49 IST` benchmark) while still accepting out-of-order cellular bursts up to `61 s` late.
4. **Required for production (not yet implemented in sandbox)**: An independent receive-time heartbeat watchdog in `C3` / `C5` that transitions a silent truck to `OFFLINE / STALE` after `15 s` of wall-clock silence plus clearing `C5`'s `connected` flag on consumer disconnect (currently `C5` sets `connected = true` at Kafka consumer startup without resetting on a subsequent disconnect, so `/api/health` and `Condense Live` reflect consumer startup rather than per-truck live telemetry liveness), plus bounded device clock-skew telemetry.

## 3. Dispatch durability, schema hardening & idempotency guarantee

- **What is proven today**: `C4: reachline-ledger` enforces single-key application idempotency by writing the receipt to `adelev8-labs_dispatch_ledger_v1` (`acks = -1`) before recording the `idempotency_key` in memory, and replays `dispatch_ledger_v1` from the earliest retained offset (which advances above `0` as retention expires) on startup before consuming live commands. While the console UI enforces one active work order per run (`advisorySent4109` + `acceptedReceiptRunRef` + `logicalKeyRef`), `C4` itself currently deduplicates by `idempotency_key` rather than maintaining an exclusive server-side `UNIQUE(vehicle_id, run_id)` maneuver lock across arbitrary distinct keys submitted directly to `POST /api/command`. We verified single-key restart durability across a live Kubernetes pod rollout retry on Condense Core (`Partition 1, Offset 12` committed `WO-RL-4109-0001`; `Offset 14` on the replacement pod returned `status: "deduplicated"` for the tested key).
- **What is NOT claimed**: This is **not** universal distributed exactly-once processing across arbitrary concurrent writers, cutover races while an old pod still writes, broker-accepted / ack-lost network splits, or retention expiry beyond 24 hours.
- **Production hardening path**:
  1. Enforce strict single-writer partition ownership per `vehicle_id` (`C4` consumer group keyed on `vehicle_id`, matching partition count, with coordinated rebalance fence tokens).
  2. Back command deduplication and per-climb exclusivity with a transactional store (`UNIQUE(vehicle_id, idempotency_key)` and an exclusive active-maneuver constraint per `(vehicle_id, run_id)` in PostgreSQL) rather than Kafka retention alone (`dispatch_ledger_v1` is currently keyed by `vehicle_id` rather than `(vehicle_id, idempotency_key)`, and `compact,delete` still deletes aged segments once retention expires).
  3. Require operator OIDC/JWT auth + RBAC on `C5` `POST /api/command`, require mandatory `run_id`, enforce strict option/vehicle validation (`400 Bad Request`, zero coercion), harden `C2` (`typeof === "number"` on `gps.grade_pct` before `Number()`, and explicit `DM1 CM` bit checks), and run concurrent-retry chaos tests.

## 4. Proposed Bosch Mobility Platforms & Solutions integration (FleetME / L.OS)

REACHLINE is **not** a generic predictive maintenance dashboard asking what component might wear out next month. It is a **real-time fleet intervention decision-support module** answering what operational maneuver remains feasible right now given live vehicle thermal state, upcoming road elevation, and CAN signal quality.

In a proposed Bosch MPS environment (**FleetME Control Tower / L.OS** + **Zeliot Condense**):
- **Input connector**: Replaces `C1` simulator with a read-only telematics gateway connector (e.g., iTriangle / OEM CAN feed) applying source-address filtering (`SA 0x00` for `CCVS1`) and `1 Hz` snapshot assembly (`docs/EXTERNAL_CAN_VALIDATION.md`).
- **Control Tower handoff**: Passes the recommended maneuver (`option_id`), modeled peak temperature & safety margin, expiry / freshness timestamp, sensor quality mask, and authoritative audit receipt (`work_order_id`) into **FleetME Control Tower / L.OS** across three proposed operational triage tiers:
  - *Immediate intervention* (`Option A` turnout or `Option B` Gear 2 de-load climb with named dispatcher owner + audit receipt)
  - *Inhibit & inspect sensor* (`4088` `SPN 110 = 0xFE` quarantined + `DM1` corroborated; oil temp preserved for operator context)
  - *Suppress & retain* (`4012` stationary hot-soak excluded from climb dispatch)
- **Safety boundary**: Dispatcher advisory and radio/TMS workflow integration only; never issues automated CAN actuation commands to a vehicle ECU.
