# REACHLINE

Real-time fleet intervention decision support for thermally constrained heavy commercial vehicles climbing NH-75 Shiradi Ghat (Western Ghats, Karnataka, India), built for Configure 2026 (Zeliot Condense x Bosch Mobility Platforms & Solutions) by Team Adelev8 Labs (`CFG-44CH`).

## REACHLINE in 30 seconds

REACHLINE helps a heavy-vehicle fleet dispatcher decide, in real time, whether a thermally stressed climbing truck is predicted to remain below the modeled thermal limit to reach an upcoming turnout, should downshift to Gear 2 for a lower-load climb, or must have climb advisories withheld because its coolant sensor is unreliable. Rather than asking what component might wear out next month, it answers what operational maneuver remains feasible right now given live CAN telemetry, road elevation, and signal quality.

- **100% streaming backend on Zeliot Condense Core**: `5/10` running custom Dockerized connectors, `6/10` managed Kafka topics (`3` partitions, `RF = 2`), native Condense HTTPS ingress, `0/5` leftover drafts, zero external backend servers.
- **Verified live snapshot (`19:16 IST`, `2026-11-29T13:46:34Z`, `n = 300` rolling window, [docs/evidence/final_health.json](docs/evidence/final_health.json))**: `214,976` live messages consumed (sustained live processing, `5/5` Running connectors, monotonic offsets), `C1 -> C3` `p50 = 11 ms`, `p95 = 18 ms`; `C1 -> C5` Kafka arrival `p50 = 13 ms`, `p95 = 21 ms` (an earlier `12:49 IST` benchmark is archived in [docs/evidence/benchmark_health_1249ist.json](docs/evidence/benchmark_health_1249ist.json)); live Kubernetes pod-restart retry verified with `0` duplicate work orders on the tested retry (`Partition 1, Offsets 12 & 14`).
- **Real-world commercial truck CAN validation (offline)**: `411 / 411` consecutive 1-second assembled windows from the analyzed `137,309`-frame `candump_kw_drive.txt` slice of Colorado State University's `2015 Kenworth T660 (PACCAR MX-13)` road CAN trace decoded cleanly through `C2` with `0` field mismatches (the 8-window CSU fixture was deleted from the submitted `HEAD` tree in commit `f763b30` and remains in pre-cleanup Git history, commits `8021203` through `994b6e4`; `npm test` runs 100% original synthetic SAE J1939-71/73 vectors modeling those real-bus patterns, and `pipeline/scripts/verify-csu-candump.mjs` lets anyone verify a user-downloaded copy of `candump_kw_drive.txt`; [docs/EXTERNAL_CAN_VALIDATION.md](docs/EXTERNAL_CAN_VALIDATION.md)).
- **Verify without credentials**:
  - Demo video (4:04, 1080p Unlisted): https://youtu.be/Goedkk9zhSo
  - Live 3D console: https://reachline.prince.sh *(shared live sandbox: if `4109` has already completed a prior juror's climb, click `Condense Live -> Reset`, or `Live -> Reset` on narrow screens, in the bottom dock to reset the shared simulator to `KM 244.0`)*
  - Live Condense Core health: https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/health
  - Jury guide, 100x scale blueprint & evidence: [docs/JURY_ACCESS.md](docs/JURY_ACCESS.md) · [docs/PRODUCTION_SCALE.md](docs/PRODUCTION_SCALE.md) · [docs/evidence/](docs/evidence/)
  - Offline checks (zero credentials): `npm test && npm run validate`
- **Honest scope**: Condense deployment, Kafka processing, OSM/SRTM road geometry, SAE J1939 decoding, and pod-restart deduplication are real. Live fleet vehicles, thermal plant behavior, fault triggers, and cab voice acknowledgments are simulated. REACHLINE is a human-approved dispatcher advisory module and never actuates a vehicle ECU.
- **License**: [MIT](LICENSE) for application code and synthetic tests; OpenStreetMap road geometry under ODbL (`https://www.openstreetmap.org/copyright`) with NASA SRTM elevation profiles (public domain) and Mapzen Terrain Tiles (`AWS Open Data`, runtime elevation/contours); Esri World Imagery runtime basemap tiles (`Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community`, subject to ArcGIS Online terms, streamed at runtime only and not bundled in repo). Zero third-party CAN recordings exist in the submitted `HEAD` tree (pre-cleanup Git history commits `8021203` through `994b6e4` prior to `f763b30` are excluded from MIT).

## Why a fixed 104 °C reference coolant alarm fails on ghat climbs

Compared against a fixed `104 °C` reference coolant alarm on steep Western Ghats climbs like NH-75 Shiradi Ghat (modeled climb segment rising to `744 m` with grades up to `+7.8%`; the full OSM corridor in `web/public/geo/nh75_shiradi_real.json` spans `40.69 km`, with its steepest real segment climbing `473 m` to `748 m` over `3.94 km` at `6.99%` average grade), a static threshold gets three simultaneous trucks wrong in three opposite ways:

1. **KA-19-AC-4109 (Climbing at 15 km/h in Gear 3, +7.8% grade, degraded radiator `0.68` hidden health)**: Coolant is climbing toward the modeled `110 °C` ECU derate limit. Dispatch needs to know whether the truck is predicted to reach Ghat Turnout (`KM 243.4`) below `110 °C`, or whether downshifting to Gear 2 (`1,525 rpm`, `<= 11 km/h`) keeps the full climb to Sakleshpur Bay (`KM 241.0`) below `110 °C` with a `1.5 °C` forecast guard band (`< 108.5 °C`).
2. **KA-19-AC-4088 (Climbing with SAE J1939 SPN 110 = `0xFE` error indicator)**: Naive `raw - 40` decoding reports `0xFE` as `214 °C`, causing a false emergency pull-over on a narrow hairpin. Dropping the entire `PGN 65262 (ET1)` frame throws away healthy Fuel (`SPN 174`) and Engine Oil (`SPN 175`) temperatures. REACHLINE masks only `SPN 110`, extracts single-frame 2-bit `DM1` lamp states and corroborates `SPN 110 FMI 3` (`CM = 0` encoding), keeps oil temperature visible for operator context (never as a substitute for invalid coolant when authorizing advisories), inhibits dispatch immediately in `C4`, and latches `advisory_locked` in `C3` at **`14 s` elapsed invalid event time** (`15` consecutive samples on a steady `1 Hz` stream).
3. **KA-19-AC-4012 (Parked idling in Neutral at Gundya Bay, 104 to 105 °C hot-soak)**: A parked diesel truck idling at `0 km/h`, `680 rpm` sits above `104 °C` with zero climb load. REACHLINE suppresses climb advisories (`0` work orders created).

## System architecture (100% backend on Zeliot Condense Core)

![REACHLINE System Architecture](docs/architecture.png)

Every streaming service runs natively as a custom Dockerized connector inside Zeliot Condense Core (`Adelev8 Labs`, `centralindia`, Release v3.0.0), with native Condense status alerts configured across all 5 connectors (`C1` through `C5`) and zero external backend servers.

![Zeliot Condense Core Live Pipeline Canvas](docs/condense_pipeline.png)

| Connector | Version | Role | Source Path | Responsibility |
| :-- | :-- | :-- | :-- | :-- |
| `C1: reachline-sim 2.0` | `2.0.0` | Input | `pipeline/apps/reachline-sim` | 1 Hz moving NH-75 elevation ODE plant (embedded Shiradi Ghat spline knots matching `nh75_shiradi_real.json`), 7-PGN SAE J1939-71/73 encoder (`ET1`, `EEC1`, `CCVS1`, `ETC2`, `FD1`, `AMB`, `DM1`), cellular blackout burst & poison-hex fault triggers, and closed-loop consumer of `dispatch_ledger_v1`. |
| `C2: reachline-gate 2.0` | `2.0.0` | Transform | `pipeline/apps/reachline-gate` | Strict hex guard (`/^[0-9A-Fa-f]{2}$/`), full 1-byte J1939 signal classification (recognizes `0xFB` parameter-specific and `0xFC..0xFD` reserved bytes and conservatively groups them as `reserved_indicator`, alongside `0xFE` error and `0xFF` N/A), single-frame `DM1` 2-bit lamp extraction and `SPN/FMI` corroboration under `CM = 0` encoding, SPN-level masking to `dlq_v1`, and write-after-ack deduplication. |
| `C3: reachline-reach 2.1` | `2.1.0` | Transform | `pipeline/apps/reachline-reach` | Integral-form sliding-window RLS cooling observer + CAN-power GVW estimator (no access to `C1`'s hidden `trueMassKg` or `radiatorHealth`), `1.5 °C` forecast guard band (`< 108.5 °C`), per-run critical latch, lower-peak option ranking, `61 s` (`WINDOW_MS = 61_000`) late-frame history cutoff (not a processing delay), `14 s` elapsed invalid event-time lock (`15` consecutive samples at steady `1 Hz`), one-shot startup 90s Kafka timestamp seek, and authoritative 3-branch forward ODE rollout. |
| `C4: reachline-ledger 2.0` | `2.0.0` | Output | `pipeline/apps/reachline-ledger` | Fail-closed dispatch ledger. Checks both `event_time_ms` and `t_reach_ms` freshness (`<= 12 s`), optional `run_id` binding, per-option `eligible === true`, parked suppression, and sensor mask/lock. Writes receipt (`acks = -1`) before committing in-memory `idempotency_key` and replays `dispatch_ledger_v1` from earliest retained offset on startup. |
| `C5: reachline-edge 2.1` | `2.1.0` | Output (`Expose HTTPs Server`) | `bridge/` | Node HTTP server exposed behind Condense Core HTTPS ingress (`portNumber = 8080`) serving live SSE (`/api/stream`), snapshot (`/api/state`), health & separated latency telemetry (`/api/health`), and a sandbox rate-limited whitelisted command proxy (`/api/command`; public hackathon demo endpoint, not authenticated production RBAC). |

### Kafka topics (`6` of `10` limit, `3` partitions, `RF = 2`, `SCRAM-SHA-512`, `24 h` retention)

- `adelev8-labs_raw_telemetry_v1` (raw 7-PGN J1939 + GPS envelopes from `C1`)
- `adelev8-labs_norm_telemetry_v1` (validated SPNs and signal quality flags from `C2`)
- `adelev8-labs_dlq_v1` (both `rejected_frame` malformed hex and `spn_quarantine` `0xFE` audit records)
- `adelev8-labs_reach_advisories_v1` (online observer state, 3-branch forecast eligibility, and `61 s` retained history samples from `C3`)
- `adelev8-labs_dispatch_commands_v1` (human-approved cab advisories and sandbox controls from `C5`)
- `adelev8-labs_dispatch_ledger_v1` (authoritative work-order receipts from `C4`, consumed by both `C1` and `C5`, and replayed on `C4` startup)

## Verified live performance & reliability proof

### Live Condense Core telemetry

Measured live on Condense Core (`https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6/api/health`, rolling `n = 300` sample window captured at `19:16 IST` / `2026-11-29T13:46:34Z` in [docs/evidence/final_health.json](docs/evidence/final_health.json); earlier `12:49 IST` benchmark archived in [docs/evidence/benchmark_health_1249ist.json](docs/evidence/benchmark_health_1249ist.json)):

- **Total traffic (`C5` consumed)**: `214,976` messages (`dlq_total = 53,571`; `offsets`: `raw p0: 153029`, `norm p0: 152790`, `reach p0: 153391`, `dlq p1: 153562`, `ledger p1: 17`)
- **Streaming pipeline latency (`C1 -> C3` Kafka processing)**: `p50 = 11 ms`, `p95 = 18 ms`, `min = 5 ms`, `max = 33 ms` (`last = 16 ms`)
- **Edge consumption latency (`C1 -> C5` Kafka arrival inside `C5`, excluding client/browser RTT)**: `p50 = 13 ms`, `p95 = 21 ms`, `min = 8 ms`, `max = 36 ms` (`last = 19 ms`)
- **Closed-loop dispatch latency (`command_latency`, `n = 12`)**: `min = 5 ms`, `p50 = 6 ms`, `p95 = 1,246 ms` (includes a cold rollout outlier and C5 stored evaluation fallback for historical receipts), while `C4`'s internal `e2e_cmd_ms` stamp (command creation to ledger evaluation) measured `2 to 5 ms` on tested receipts
- **Note on `dlq_total` (`53,571` at `19:16 IST`)**: `dlq_total` increments by `1/s` by design because Truck `4088`'s continuous `SPN 110 = 0xFE` sensor fault emits `1 Hz` `spn_quarantine` audit records to `adelev8-labs_dlq_v1` (alongside intentional malformed-frame test records) while healthy `SPN 174`/`175` signals continue streaming live.
- **Fail-closed command verification on `adelev8-labs_dispatch_ledger_v1` (`Partition 1`)**:
  - `Offset 10`: `4088` (`SPN 110 = 0xFE` masked) -> `rejected_locked` (`3 ms`, `work_order_id: null`)
  - `Offset 11`: `4012` (stationary in Neutral) -> `rejected_suppressed` (`3 ms`, `work_order_id: null`)
  - `Offset 12`: `4109` (`idempotency_key: proof_restart_4109_1795906622680`) -> `dispatched` (`WO-RL-4109-0001`, `4 ms`), shifting `4109` live into Gear 2 (`1,525 rpm`, `11 km/h`) and cooling from `105 °C` down to `100 °C`
  - `Offset 13`: duplicate retry with same key -> `deduplicated` (`WO-RL-4109-0001`, `3 ms`)
  - `Offsets 15 and 16`: live verification against `C3 2.1` minted `WO-RL-4109-0002` (`2 ms`) and `WO-RL-4109-0003` (`3 ms`, wire schema `option_id: "gear3"`, which maps to the Gear 2 downshift maneuver in `C1`/`C3`/`C4`), shifting `4109` live to `G2 (1,525 rpm)` at `11 km/h`
- **Malformed hex quarantine verification on `adelev8-labs_dlq_v1`**: bad-hex poison frame (`"6G"`) routed to `Partition 1, Offset 100139` (`error_class: pgn_65262_hex_invalid`).
- **Live verdict stability (`130 s` `/api/state` poll against `C3 2.1`)**: `3` headline transitions total, `0` false green ticks at or above `108.5 °C`.

### Tested Kubernetes pod-restart retry proof (`C4: reachline-ledger 2.0`)

1. Original pod `reachline-ledger-mam6i4-67b857968c-nj5nr` committed `WO-RL-4109-0001` (`idempotency_key: proof_restart_4109_1795906622680`) at `adelev8-labs_dispatch_ledger_v1`, `Partition 1, Offset 12`.
2. Triggered a live Kubernetes RollingUpdate on `C4` via Condense Core (`Edit -> CPU Request 50m -> 60m -> Save`).
3. Replacement pod `reachline-ledger-mam6i4-668dcd84cd-zcb5d` booted and replayed `dispatch_ledger_v1` from the topic's earliest retained offset through partition high-water marks before opening live command consumption.
4. Re-sent the exact same `idempotency_key` against the new pod: `Partition 1, Offset 14` returned `status: "deduplicated"`, `work_order_id: "WO-RL-4109-0001"`, `e2e_cmd_ms: 5 ms` (`0` duplicate work orders on the tested retry).

**Durability boundary**: This proves single-key application idempotency across a Kubernetes pod replacement within the topic's 24-hour retention window for the tested `Partition 1, Offsets 12 & 14` retry. It does not claim universal distributed exactly-once semantics across concurrent multi-writer replicas, in-flight replacement cutovers before broker-write completion, or retention expiry beyond 24 hours; see [docs/PRODUCTION_SCALE.md](docs/PRODUCTION_SCALE.md) for the production hardening path.

## Real-world commercial truck CAN validation (offline)

To verify `C2: reachline-gate` on physical commercial vehicle CAN data outside our simulator, we ran `C2` offline against the unpacked `137,309`-frame `candump_kw_drive.txt` slice (`411.545 s`) from Colorado State University's public **2015 Kenworth T660 (PACCAR MX-13 diesel, manual transmission)** dataset (`candump_kw_drive.zip`; full provenance, SHA-256 checksums, and observed production adapter gaps in [docs/EXTERNAL_CAN_VALIDATION.md](docs/EXTERNAL_CAN_VALIDATION.md)):

- **`411 / 411`** consecutive 1-second assembled windows passed both `decodeJ1939Frames()` and full `evaluateRawMessage()` in the offline run with **`0` rejections** and **`0` field mismatches** against independent SAE J1939-71 bit decoding (`coolant 74 to 89 °C`, `oil 71.9 to 86.0 °C`, `RPM 593 to 1,707`, `speed 0.0 to 54.5 km/h`, `ambient 22.3 to 24.3 °C`).
- **Reproducible test & verification tooling (`HEAD` free of third-party CAN bytes)**: Because CSU publishes `candump_kw_drive.zip` without a redistribution license, the derived 8-window fixture was deleted from the submitted `HEAD` tree in commit `f763b30` (it remains in pre-cleanup Git history, commits `8021203` through `994b6e4`, prior to removal and is excluded from MIT). `npm test` (`pipeline/tests/external-can.test.mjs`) runs 100% original synthetic SAE J1939-71/73 vectors modeling those real-bus patterns, including multi-ECU `CCVS1` collision tests (`SA 0x31` `0xFFFF` N/A speed vs `SA 0x00` live wheel speed), OEM `FD1 B1 = 0xFF` N/A (`fanPct: null`), and manual-gearbox absent `ETC2` padded with SAE `0xFF` (`gearLabel: "N/A"`). Anyone who downloads `candump_kw_drive.zip` directly from CSU can reproduce the full `411 / 411` (`0` mismatches) run locally via `node pipeline/scripts/verify-csu-candump.mjs <path-to-candump_kw_drive.txt> --min-windows 411`.
- **Scope boundary**: External CAN decoding validates protocol parsing only; it does not validate thermal forecasting or cooling dynamics on physical vehicles.

## Synthetic physics observer validation & boundary honesty

### 9-case hidden-parameter matrix (`t = 30 s`, quantized `1 °C/bit` CAN only)

`C3: reachline-reach` never reads `trueMassKg` or `radiatorHealth` from `C1`. It estimates both from `1 Hz` quantized SAE J1939 signals plus GPS grade and reference torque. Across all 9 hidden `(GVW x Radiator Health)` scenarios (`npm run validate`):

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

- GVW estimation max error across all 9 cases: `<= 0.1 t` (at emitted `0.1 t` display precision)
- Whole-maneuver peak temperature MAE (calculated from emitted 1-decimal `C3` predictions): **Option A `0.96 °C` (max miss `2.65 °C`)**, **Option B `0.89 °C` (max miss `3.78 °C`)**

### Safety sweeps & model validity boundary (`npm run validate`)

1. **Default Shiradi Ghat scenario (exhaustive all-tick check, `t = 1..240 s`)**: `0 / 113` false-safe approvals (`statusHeadlineChanges = 3`, `greenAtOrAbove108_5 = 0`, Gear 2 dispatch window `13 to 120 s`).
2. **`210`-case hidden-parameter grid at the `t = 30 s` decision point (offline eligibility evaluation)**: `126` critical cases with **`0 / 122`** false-safe approvals (`15` Option A + `107` Option B eligible; distinct from live `C4` dispatches), where false-safe means `C4` approves an option under the `< 108.5 °C` eligibility rule and the simulated `C1` plant subsequently reaches `>= 110.0 °C`.
3. **Reproduced off-nominal boundary counterexamples**: Evaluating extreme off-nominal mass/radiator combinations at later ticks surfaces two documented false-safe turnout approvals in `npm run validate`: `41 t / 0.63` at `t = 32 s` (peaking at `110.092 °C`) and `42 t / 0.59` at `t = 34 s` (peaking at `110.506 °C`). We keep both counterexamples visible in the validator suite.
4. **Model validity boundary**: `C1` and `C3` share drivetrain and thermal modeling structure while keeping `trueMassKg` and `radiatorHealth` hidden from `C3`. The `104 °C` reference alarm, `110 °C` modeled derate limit, and `1.5 °C` guard band are scenario parameters rather than universal OEM specs; production use requires OEM threshold configuration, vehicle-specific calibration, and physical road validation.

## Reproducing locally without credentials

Requires Node.js `>= 20`. Full verification output is archived in [docs/evidence/validation_results.txt](docs/evidence/validation_results.txt).

```bash
npm --prefix pipeline install
npm test                 # Runs 7/7 tests: original synthetic SAE J1939 vectors & boundaries, ledger & ODE gates
npm run validate         # Runs 9-case matrix, 210-case t=30s sweep, 240s all-tick default check & boundary diagnostics
```

Run the frontend locally in offline Recorded Condense Run mode (zero Kafka credentials needed; replays the bundled `154`-record historical `C3 2.0` Condense capture `web/public/captures/condense_run_capture.ndjson` containing `offsets 10 to 13` with Play, Pause, and `-10s` controls; note that this historical capture predates `C3 2.1`'s `1.5 °C` guard band and 3-transition live stability, and base map tiles still load from MapLibre remote styles):

```bash
npm --prefix web install
npm run demo
```

Open `http://localhost:3030`. To point a local frontend directly at our live Condense Core edge API, set `NEXT_PUBLIC_BRIDGE_URL=https://app.condense.io/31c2b23a-a34b-40c6-8701-76778bdc2af6` in `web/.env.local`.

To provision the 6 prefixed Kafka topics on a fresh Condense sandbox cluster, copy `.env.example` to `.env.local`, enter your Kafka SASL `SCRAM-SHA-512` credentials, and run `npm run setup-topics`.

## Disclosures (Configure 2026 Kickoff compliance)

- **Pre-midnight baseline (committed 27 Nov 2026 at 23:06 IST, commit `ec18f9d`)**:
  - Static Next.js 15 / React 19 / MapLibre GL JS v5 / Three.js frontend shell wired only to static preview fixtures.
  - Low-poly 3D commercial truck mesh (`web/public/models/reachline_truck.glb`, `392 KB (392,188 bytes)`, authored in Blender 4.5.3 LTS) and processed OSM NH-75 corridor JSON (`web/public/geo/nh75_shiradi_real.json`).
- **Built strictly inside the 48-hour hackathon window (28 to 29 Nov 2026)**:
  - All 5 Condense Core connectors (`reachline-sim`, `reachline-gate`, `reachline-reach`, `reachline-ledger`, `reachline-edge-api`), Dockerfiles, Kafka topic setup, 7-PGN J1939 codec, integral-form RLS thermal observer, CAN-power GVW estimator, authoritative 3-branch forward ODE, fail-closed replay ledger, Condense HTTPS SSE bridge, live UI integration, external real-truck CAN validation test suite, tests, and observability alerts.
- **AI-assisted development**: AI coding, adversarial review, visual, and audio tools (Gemini, Codex, Claude, DeepSeek, ChatGPT, ElevenLabs) were used for prototyping, adversarial physics/code review, architecture diagrams, thumbnail art, voiceover synthesis, and documentation. All architecture decisions, code edits, verification runs, and live Condense deployments were reviewed and executed by Prince Jain.
