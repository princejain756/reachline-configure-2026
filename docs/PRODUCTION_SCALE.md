# Production Scale, Timing Semantics & Bosch MPS Integration

This document defines the exact boundaries between what is currently running and measured in our Configure 2026 Condense sandbox (`3` simulated vehicles) and what is required for a `100x` (`300`-vehicle) production deployment.

All `100x` numbers below are **engineering capacity estimates, not live load-test benchmarks**.

## 1. 100x capacity model (`3` -> `300` commercial vehicles)

| Dimension | Current Sandbox (Measured) | 100x Target (Estimated, Untested) | Engineering Notes |
| :-- | :-- | :-- | :-- |
| Active vehicles | `3` simulated trucks | `300` live tractors | Keyed strictly by `vehicle_id` across all Kafka topics. |
| Raw gateway envelopes (`1 Hz`) | `3 msg/s` (`raw_telemetry_v1`) | `300 msg/s` | `2,100` constituent PGNs/s if 7 PGNs are bundled per 1 Hz snapshot (`~30,000` raw CAN frames/s before edge downsampling of 100 Hz `EEC1`). |
| Advisory payload bandwidth | `~18 KB/s` (`6,089 B` median `4109` payload in capture) | `~1.83 MB/s` raw (`~2.4 MB/s` incl. Kafka headers/replication) | Measured median JSON size of `4109` advisory in `condense_run_capture.ndjson` is `6,089 bytes` (dominated by the 60-sample chart history array). Compressing or delta-encoding chart history cuts this by `> 75%`. |
| `C3` stateful history buffer (`61 s`) | `183` samples in RAM | `18,300` samples in RAM | Bounded per-vehicle ring buffer (`WINDOW_MS = 61_000`). Memory footprint stays under `~60 MB` across 300 trucks. |
| `C3` forward ODE compute | `3` rollouts/s (1 truck climbing) | Up to `900` rollouts/s (worst case: all 300 trucks climbing simultaneously) | Each 3-branch forward ODE rollout takes `< 0.5 ms` in V8; partitioning `norm_telemetry_v1` across `12` to `16` partitions with `4` to `6` stateless-per-key `C3` pods keeps CPU utilization `< 30%` and isolates hot corridors. |
| `C5` edge SSE fan-out | Single-pod HTTP/SSE ingress | Horizontally scaled read-only SSE replicas + Redis/Kafka fan-out | Separate read-only dispatcher streams from authenticated `POST /api/command` write pods. |

## 2. Three distinct clocks & total cellular blackout behavior

A real telematics deployment cannot treat all timeouts as one clock. REACHLINE currently separates three timing mechanisms, and production adds a fourth:

1. **Invalid-coolant event-time lock (`C3`, `LOCK_SLA_SECONDS = 15`)**: Counts `15` invalid `1 Hz` samples (`14 s` elapsed event time on a `1 Hz` stream) before latching `advisory_locked = true` on `4088`, while `C4` inhibits dispatch immediately on the first masked sample (`spn110_masked === true`).
2. **Dispatch ledger freshness gate (`C4`, `12 s` wall-clock ceiling)**: Checks both `event_time_ms` and `t_reach_ms` against current wall time (`<= 12 s`) before minting a work order. **During total cellular silence**, vehicle event time stops advancing so `C3` emits no new advisory, while `C4` automatically rejects any dispatch attempt once the cached advisory ages past `12 s`.
3. **Late-frame history cutoff (`C3`, `WINDOW_MS = 61_000`)**: Rejects frames older than `maxEventTimeMs - 61_000 ms` to `dlq_v1` (`late_beyond_watermark`). This `61 s` window is a **lateness tolerance and chart-history cutoff**, NOT a processing delay, which is why live streaming latency stays at `p95 = 18 ms` (`C1 -> C3`) while still accepting out-of-order cellular bursts up to `61 s` late.
4. **Required for production (not yet implemented in sandbox)**: An independent receive-time heartbeat watchdog in `C3` / `C5` that transitions a silent truck to `OFFLINE / STALE` after `15 s` of wall-clock silence (preventing `/api/health` from looking nominal when Kafka is connected but telemetry stops), plus bounded device clock-skew telemetry.

## 3. Dispatch durability & idempotency guarantee

- **What is proven today**: `C4: reachline-ledger` enforces application-level idempotency by writing the receipt to `adelev8-labs_dispatch_ledger_v1` (`acks = -1`) before recording the `idempotency_key` in memory, and replays `dispatch_ledger_v1` from the earliest retained offset (`0` within the `24 h` retention window) on startup before consuming live commands. We verified this across a live Kubernetes pod rollout on Condense Core (`Partition 1, Offset 12` committed `WO-RL-4109-0001`; `Offset 14` on the replacement pod returned `status: "deduplicated"` with `0` duplicate work orders).
- **What is NOT claimed**: This is **not** universal distributed exactly-once processing across arbitrary concurrent writers, broker-accepted / ack-lost network splits, or retention expiry beyond 24 hours.
- **Production hardening path**:
  1. Enforce single-writer partition ownership per `vehicle_id` (`C4` consumer group keyed on `vehicle_id`, matching partition count).
  2. Switch `dispatch_ledger_v1` to `cleanup.policy=compact,delete` or back it with a durable transactional store (PostgreSQL `UNIQUE(vehicle_id, idempotency_key)`) so idempotency survives beyond 24-hour topic retention and bounds startup replay latency.
  3. Require operator OIDC/JWT auth + RBAC on `C5` `POST /api/command`, require mandatory `run_id` and strict option/vehicle validation (`400 Bad Request`, zero coercion), and run concurrent-retry chaos tests.

## 4. Bosch Mobility Platforms & Solutions integration boundary

REACHLINE is **not** a generic predictive maintenance dashboard asking what component might wear out next month. It is a **real-time fleet intervention decision-support module** answering what operational maneuver remains feasible right now given live vehicle thermal state, upcoming road elevation, and CAN signal quality.

In a Bosch MPS environment (**FleetME / L.OS** + **Zeliot Condense**):
- **Input connector**: Replaces `C1` simulator with a read-only telematics gateway connector (e.g., iTriangle / OEM CAN feed) applying source-address filtering (`SA 0x00` for `CCVS1`) and `1 Hz` snapshot assembly (`docs/EXTERNAL_CAN_VALIDATION.md`).
- **Triage tiers**: Maps directly to Bosch MPS standing fault-triage tiers:
  - *Immediate intervention* (`Option A` turnout or `Option B` Gear 2 de-load climb with named dispatcher owner + audit receipt)
  - *Inhibit & inspect sensor* (`4088` `SPN 110 = 0xFE` quarantined + `DM1` corroborated; oil temp preserved for context)
  - *Suppress & retain* (`4012` stationary hot-soak excluded from climb dispatch)
- **Safety boundary**: Dispatcher advisory and radio/TMS workflow integration only; never issues automated CAN actuation commands to a vehicle ECU.
