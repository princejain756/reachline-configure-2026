# REACHLINE

Real-time thermal reach triage for heavy commercial vehicles climbing NH-75 Shiradi Ghat (Western Ghats, Karnataka, India), built for Configure 2026 (Zeliot Condense x Bosch Mobility Platforms & Solutions) by Team Adelev8 Labs (`CFG-44CH`).

- Live 3D console: https://reachline.prince.sh
- Live Condense Core edge health: https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/health
- Jury verification & Condense access guide: [docs/JURY_ACCESS.md](docs/JURY_ACCESS.md)
- Condense workspace: `Adelev8 Labs` (`centralindia`, Release v3.0.0, `5/10` connectors, `6/10` Kafka topics, `0/5` leftover drafts)
- License: [MIT](LICENSE) for application code; OpenStreetMap road geometry under ODbL

## Why static coolant alarms fail on ghat climbs

Legacy fleet telematics fire the exact same red alarm whenever coolant crosses `104 °C`. On steep Western Ghats climbs like NH-75 Shiradi Ghat (simulated climb segment rising to `744 m` with grades up to `+7.8%`; the full OSM corridor in `nh75_shiradi_real.json` spans `40.69 km`, with its steepest real segment climbing `473 m` to `748 m` over `3.94 km` at `6.99%` average grade), that rule gets three simultaneous trucks wrong in three opposite ways:

1. **KA-19-AC-4109 (Climbing at 15 km/h in Gear 3, +7.8% grade, degraded radiator `0.68` hidden health)**: Coolant is climbing toward the `110 °C` ECU derate threshold. Dispatch needs to know whether the truck can physically reach Ghat Turnout (`KM 243.4`) before derate, or whether downshifting to Gear 2 (`1,525 rpm`, `<= 11 km/h`) keeps the full climb to Sakleshpur Bay (`KM 241.0`) below `110 °C` with a `1.5 °C` safety margin.
2. **KA-19-AC-4088 (Climbing with SAE J1939 SPN 110 = `0xFE` error indicator)**: Naive `raw - 40` decoding reports `0xFE` as `214 °C`, causing a false emergency pull-over on a narrow mountain hairpin. Dropping the entire `PGN 65262 (ET1)` frame throws away healthy Fuel (`SPN 174`) and Engine Oil (`SPN 175`) temperatures. REACHLINE masks only `SPN 110`, cross-checks `DM1 SPN 110 FMI 3` using strict 2-bit lamp fields, keeps live oil streaming, and locks climb advisories fail-closed after `15 s` of event-time invalid coolant.
3. **KA-19-AC-4012 (Parked idling in Neutral at Gundya Bay, 104 to 105 °C hot-soak)**: A parked diesel truck idling at `0 km/h`, `680 rpm` sits above `104 °C` with zero climb load. REACHLINE suppresses climb advisories (`0` work orders created).

## System architecture (100% backend on Zeliot Condense Core)

![REACHLINE System Architecture](docs/architecture.png)

Every streaming service runs natively as a custom Dockerized connector inside Zeliot Condense Core (`Adelev8 Labs`, `centralindia`), with active native Condense status alerts configured across all 5 connectors (`C1` through `C5`) and zero external backend servers.

![Zeliot Condense Core Live Pipeline Canvas](docs/condense_pipeline.png)

| Connector | Version | Role | Source Path | Responsibility |
| :-- | :-- | :-- | :-- | :-- |
| `C1: reachline-sim 2.0` | `2.0.0` | Input | `pipeline/apps/reachline-sim` | 1 Hz moving NH-75 elevation ODE plant (`nh75_shiradi_real.json`), 7-PGN SAE J1939-71/73 encoder (`ET1`, `EEC1`, `CCVS1`, `ETC2`, `FD1`, `AMB`, `DM1`), cellular blackout burst & poison-hex fault triggers, and closed-loop consumer of `dispatch_ledger_v1`. |
| `C2: reachline-gate 2.0` | `2.0.0` | Transform | `pipeline/apps/reachline-gate` | Strict hex guard (`/^[0-9A-Fa-f]{2}$/`), full 1-byte J1939 indicator classification (`0x00..0xFA` valid, `0xFB..0xFD` reserved, `0xFE` error, `0xFF` N/A), 2-bit DM1 lamp parsing, SPN-level masking to `dlq_v1`, and write-after-ack deduplication. |
| `C3: reachline-reach 2.1` | `2.1.0` | Transform | `pipeline/apps/reachline-reach` | Integral-form sliding-window RLS cooling observer + CAN-power GVW estimator (zero shared hidden plant parameters), `1.5 °C` safety guard band (options must peak `< 108.5 °C`), per-run critical latch, lower-peak option ranking, 60-second event-time watermark reorder buffer, pure event-time `15 s` lock SLA, one-shot startup 90s Kafka timestamp seek, and authoritative 3-branch forward ODE rollout. |
| `C4: reachline-ledger 2.0` | `2.0.0` | Output | `pipeline/apps/reachline-ledger` | Fail-closed dispatch ledger. Checks both `event_time_ms` and `t_reach_ms` freshness (`<= 12 s`), `run_id` binding, per-option `eligible === true`, parked suppression, and sensor lock. Commits idempotency keys only after `acks=-1` Kafka ack and replays `dispatch_ledger_v1` from offset `0` to high-water marks on startup. |
| `C5: reachline-edge 2.1` | `2.1.0` | Output (`Expose HTTPs Server`) | `bridge/` | Unbuffered HTTP/2 SSE (`/api/stream`), snapshot (`/api/state`), health & separated latency telemetry (`/api/health`), and rate-limited whitelisted command proxy (`/api/command`) exposed natively via Condense Core HTTPS ingress (`portNumber=8080`). |

### Kafka topics (`6` of `10` limit, `3` partitions, `RF = 2`, `SCRAM-SHA-512`)

- `adelev8-labs_raw_telemetry_v1` (raw 7-PGN J1939 + GPS envelopes from `C1`)
- `adelev8-labs_norm_telemetry_v1` (validated SPNs and signal quality flags from `C2`)
- `adelev8-labs_dlq_v1` (both `rejected_frame` malformed hex and `spn_quarantine` `0xFE` audit records)
- `adelev8-labs_reach_advisories_v1` (online observer state, 3-branch forecast eligibility, and `60 s` history samples from `C3`)
- `adelev8-labs_dispatch_commands_v1` (human-approved cab advisories and sandbox controls from `C5`)
- `adelev8-labs_dispatch_ledger_v1` (authoritative work-order receipts from `C4`, consumed by both `C1` and `C5`, and replayed from offset `0` by `C4` on pod restart)

## Verified live performance & physics accuracy

### Live Condense Core telemetry

Measured live on Condense Core (`https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/health`, rolling `n = 300` sample window):

- Streaming pipeline latency (`C1 -> C3`): `p50 = 11 ms`, `p95 = 17 ms`
- End-to-end edge latency (`C1 -> C5` HTTPS ingress): `p50 = 13 ms`, `p95 = 21 ms`
- Closed-loop dispatch ledger latency (`C5 -> C4 -> dispatch_ledger_v1`): `p50 = 6 ms` (`2 to 5 ms` per receipt)
- Fail-closed command verification on `adelev8-labs_dispatch_ledger_v1` (`Partition 1`):
  - `Offset 10`: `4088` (`SPN 110 = 0xFE` masked) -> `rejected_locked` (`3 ms`, `work_order_id: null`)
  - `Offset 11`: `4012` (stationary in Neutral) -> `rejected_suppressed` (`3 ms`, `work_order_id: null`)
  - `Offset 12`: `4109` (`idempotency_key: proof_restart_4109_1795906622680`) -> `dispatched` (`WO-RL-4109-0001`, `4 ms`), shifting `4109` live into Gear 2 (`1,525 rpm`, `11 km/h`) and cooling from `105 °C` down to `100 °C`
  - `Offset 13`: duplicate retry with same key -> `deduplicated` (`WO-RL-4109-0001`, `3 ms`)
  - `Offsets 15 and 16`: live verification against `C3 2.1` minted `WO-RL-4109-0002` (`e2e 2 ms`) and `WO-RL-4109-0003` (`e2e 3 ms`, option `gear3`), with `Offset 16` shifting `4109` live to `G2 (1,525 rpm)` at `11 km/h`
- Malformed hex quarantine verification on `adelev8-labs_dlq_v1`: bad-hex poison frame (`"6G"`) routed to `Partition 1, Offset 100139` (`error_class: pgn_65262_hex_invalid`).
- Live verdict stability (`130 s` `/api/state` poll against `C3 2.1`): `3` headline transitions total, `0` false green ticks at or above `108.5 °C`.

### Live Kubernetes pod-restart zero-duplicate proof (`C4: reachline-ledger 2.0`)

To verify durable idempotency across a real container crash/rollout on Condense Core:

1. Original pod `reachline-ledger-mam6i4-67b857968c-nj5nr` committed `WO-RL-4109-0001` (`idempotency_key: proof_restart_4109_1795906622680`) at `adelev8-labs_dispatch_ledger_v1`, `Partition 1, Offset 12`.
2. Triggered a live Kubernetes RollingUpdate on `C4` via Condense Core (`Edit -> CPU Request 50m -> 60m -> Save`).
3. New pod `reachline-ledger-mam6i4-668dcd84cd-zcb5d` booted, replayed `dispatch_ledger_v1` from offset `0` through partition high-water marks before opening live command consumption.
4. Re-sent the exact same `idempotency_key` (`proof_restart_4109_1795906622680`) against the new pod: `Partition 1, Offset 14` returned `status: "deduplicated"`, `work_order_id: "WO-RL-4109-0001"`, `e2e_cmd_ms: 5 ms`, `total_dispatched: 1`, `total_deduplicated: 1` (`0` duplicate work orders minted).

### 9-case physics observer validation matrix (`t = 30 s`, quantized `1 °C/bit` CAN only)

`C3: reachline-reach` never reads `trueMassKg` or `radiatorHealth` from `C1`. It estimates both strictly from 1 Hz quantized SAE J1939 bytes (`EEC1`, `CCVS1`, `ET1`, `FD1`, `AMB`). Across all 9 hidden `(GVW x Radiator Health)` scenarios:

| True GVW (`t`) | True Rad Health | Est. GVW (`t`) | Est. Eff. UA | Opt A Pred / True (`°C`) | Opt B Pred / True (`°C`) |
| :-- | :-- | :-- | :-- | :-- | :-- |
| `32.0` | `0.60` | `32.0` | `0.555` | `108.5 / 107.0` | `105.2 / 104.8` |
| `32.0` | `0.68` | `32.0` | `0.688` | `104.0 / 104.3` | `104.0 / 104.1` |
| `32.0` | `0.95` | `32.0` | `0.967` | `102.0 / 101.9` | `102.0 / 101.9` |
| `39.2` | `0.60` | `39.1` | `0.567` | `113.0 / 110.3` | `108.1 / 106.6` |
| `39.2` | `0.68` | `39.1` | `0.691` | `108.6 / 109.2` | `105.2 / 105.5` |
| `39.2` | `0.95` | `39.1` | `0.973` | `103.0 / 103.1` | `103.0 / 103.1` |
| `45.0` | `0.60` | `45.0` | `0.554` | `110.6 / 109.4` | `113.8 / 110.0` |
| `45.0` | `0.68` | `45.0` | `0.733` | `104.0 / 106.1` | `104.0 / 105.6` |
| `45.0` | `0.95` | `45.0` | `0.950` | `103.0 / 102.8` | `103.0 / 102.8` |

- GVW estimation max error across all 9 cases: `<= 0.1 t`
- Effective UA monotonicity: strictly monotonic across all three radiator-health levels at every mass
- Whole-maneuver peak temperature MAE: **Option A `0.96 °C`**, **Option B `0.89 °C`**

### Safety sweep (`npm run validate`)

- 210-case hidden-parameter safety sweep: `falseSafeCount = 0` (`126` critical cases, `15` Option A eligible, `107` Option B eligible)
- 240 s default scenario replay: `statusHeadlineChanges = 3` (down from `26`), `greenAtOrAbove108_5 = 0`, `gear2` dispatch window `13 to 120 s`

## Reproducing locally without credentials

Run the automated test suite and 210-case safety validation sweep (independent golden SAE J1939 byte vectors, `0xFB..0xFD` reserved / `0xFE` error / `0xFF` N/A handling, 2-bit DM1 lamps, passed-turnout & infeasible-branch ledger rejection, event-time stale replay blocking, write-after-ack safety, pure event-time `15 s` lock SLA, and closed-loop Gear 2 cooling):

```bash
npm test
npm run validate
```

Run the frontend locally in offline Recorded Condense Run mode (zero Kafka credentials needed; replays the bundled `154`-record single-run Condense capture in `web/public/captures/condense_run_capture.ndjson` with Play, Pause, and `-10s` controls):

```bash
npm --prefix web install
npm run demo
```

Open `http://localhost:3030`. To connect a local frontend directly to our live Condense Core edge API, set `NEXT_PUBLIC_BRIDGE_URL=https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6` in `web/.env.local`.

To provision the 6 prefixed Kafka topics on a fresh Condense sandbox cluster, copy `.env.example` to `.env.local`, enter your Kafka SASL `SCRAM-SHA-512` credentials, and run:

```bash
npm --prefix pipeline install
npm run setup-topics
```

## Real vs. simulated scope & disclosures

- **Real & live**: Real OpenStreetMap/SRTM NH-75 Shiradi Ghat elevation corridor (`web/public/geo/nh75_shiradi_real.json`, ODbL), real SAE J1939-71/73 8-byte CAN decoding, real 5-connector Kubernetes deployment & 6 managed Kafka topics on Zeliot Condense Core, live HTTP/2 SSE delivery, and real Kubernetes pod-restart replay testing.
- **Simulated**: Fleet vehicles (`KA-19-AC-4109`, `KA-19-AC-4088`, `KA-19-AC-4012`), 1 Hz moving thermal plant telemetry, fault injections, and cab radio voice ACKs (`VHF-CH-04 / CAB-*`) are generated synthetically by `C1: reachline-sim 2.0`. REACHLINE is a dispatcher advisory console only and never sends automated CAN actuation commands to a vehicle ECU.
- **Pre-midnight baseline (committed 27 Nov 2026 before 00:00 IST, commit `ec18f9d`)**, per Configure 2026 Kickoff disclosure guidance:
  - Static Next.js 15 / React 19 / MapLibre GL JS v5 / Three.js frontend shell wired only to static preview fixtures.
  - Low-poly 3D commercial truck mesh (`web/public/models/reachline_truck.glb`, `392 KB (392,188 bytes)`, Blender 4.5.3 LTS) and OSM NH-75 corridor JSON.
- **Built strictly inside the 48-hour hackathon window (28 to 29 Nov 2026)**:
  - All 5 Condense Core connectors (`reachline-sim`, `reachline-gate`, `reachline-reach`, `reachline-ledger`, `reachline-edge-api`), Dockerfiles, Kafka topic setup, 7-PGN J1939 codec, integral-form RLS thermal observer, CAN-power GVW estimator, authoritative 3-branch forward ODE, fail-closed replay ledger, Condense HTTPS SSE bridge, live UI integration, tests, and observability alerts.
- **AI-assisted development**: AI coding, audit, and diagram generation tools (Gemini, Codex, Claude, DeepSeek, ChatGPT) were used for prototyping, adversarial physics/code review, architecture visualization, and documentation. All architecture decisions, code edits, verification runs, and live Condense deployments were reviewed and executed by Prince Jain.
