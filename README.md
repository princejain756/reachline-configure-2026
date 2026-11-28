# REACHLINE

Real-time thermal reach triage for heavy commercial vehicles climbing NH-75 Shiradi Ghat (Western Ghats, Karnataka, India), built for Configure 2026 (Zeliot Condense x Bosch Mobility Platforms & Solutions) by Team Adelev8 Labs (`CFG-44CH`).

- Live console: https://reachline.prince.sh
- Live Condense Core edge API: https://app.condense.io/bd0c7171-c7de-48e0-a74e-29b315479fc6/api/health
- Workspace: `Adelev8 Labs` (`centralindia`, Release v3.0.0)

## What breaks on mountain climbs today

Legacy fleet telematics systems fire the same red alarm whenever coolant crosses `104 °C`. On Shiradi Ghat (grades up to `+7.8%`, `542 m` to `740 m` elevation), that rule produces three opposite errors at the same time:

1. **KA-19-AC-4109 (Climbing at 18 km/h, +7.8% grade, degraded viscous fan clutch)**: Coolant is rising toward the `110 °C` ECU derate wall. Dispatch needs to know whether the truck can physically reach Ghat Turnout (`KM 243.4`) before derate, or whether the driver should downshift two ratios to Gear 2 (`1,780 rpm`, `<= 12 km/h`) for a `+39%` fan airflow surge.
2. **KA-19-AC-4088 (Climbing with SPN 110 = `0xFE` error indicator)**: Naive `raw - 40` decoding turns `0xFE` into `214 °C`, triggering a false emergency pull-over on a narrow ghat hairpin. Dropping the entire PGN throws away healthy Fuel (`SPN 174`) and Engine Oil (`SPN 175`) sensors. REACHLINE masks only `SPN 110`, cross-checks `DM1 SPN 110 FMI 3`, keeps `SPN 175` oil live, and locks automated advisories fail-closed after `15 s` of invalid coolant.
3. **KA-19-AC-4012 (Parked in Neutral at Gundya Bay, 104 to 105 °C hot-soak)**: A freshly parked diesel truck experiences heat soak above `104 °C` with zero climb load. REACHLINE suppresses climb advisories (`0` work orders minted).

## Architecture (100% Backend on Zeliot Condense Core)

All five streaming microservices run natively as Dockerized custom connectors inside Zeliot Condense Core (`Adelev8 Labs`, `5/5 Running`, `0` drafts left idle), exchanging JSON events over 6 prefixed Kafka topics (`3` partitions, `RF = 2`, `SASL_PLAINTEXT` + `SCRAM-SHA-512`).

| Connector | Role | Source Path | What it does |
| :--- | :--- | :--- | :--- |
| `C1: reachline-sim` | Input | `pipeline/apps/reachline-sim` | 1 Hz moving ODE plant on real OSM/SRTM NH-75 elevation knots (`nh75_shiradi_real.json`), 7-PGN SAE J1939-71/73 encoder (`ET1`, `EEC1`, `CCVS1`, `ETC2`, `FD1`, `AMB`, `DM1`), cellular blackout burst generator, and closed-loop consumer of `dispatch_ledger_v1`. |
| `C2: reachline-gate` | Transform | `pipeline/apps/reachline-gate` | Byte-strict `/^[0-9A-Fa-f]{2}$/` J1939 decoder, separates `0xFE` (error indicator) from `0xFF` (not available), cross-checks `DM1`, deduplicates after Kafka ack, routes malformed frames to `dlq_v1` while forwarding live `SPN 174`/`175` on `norm_telemetry_v1`. |
| `C3: reachline-reach` | Transform | `pipeline/apps/reachline-reach` | Online 1-parameter RLS cooling observer (`uaScaleEst`) + unsaturated-torque GVW estimator (no shared hidden plant constants), 61-second event-time watermark reorder buffer, stale-safe lock guard, boot-time 90s Kafka timestamp seek, and 3-policy forward ODE rollout. |
| `C4: reachline-ledger` | Output | `pipeline/apps/reachline-ledger` | Fail-closed idempotent dispatch ledger. Rejects cold start, parked hot-soak (`4012`), stale advisories (`> 12 s`), and locked vehicles (`4088`). Replays `dispatch_ledger_v1` from offset `0` on startup so pod restarts produce `0` duplicate work orders. |
| `C5: reachline-edge-api` | Output (`Expose HTTPs Server`) | `bridge/` | Read-only HTTP/2 SSE stream (`/api/stream`), snapshot endpoint (`/api/state`), health endpoint (`/api/health`), and rate-limited whitelisted command proxy (`/api/command`) exposed directly via Condense Core HTTPS ingress (`portNumber=8080`). |

### Kafka Topics (6 of 10 limit)

- `adelev8-labs_raw_telemetry_v1` (`3` partitions: `4109 -> P0`, `4088 -> P1`, `4012 -> P2`)
- `adelev8-labs_norm_telemetry_v1` (`3` partitions)
- `adelev8-labs_dlq_v1` (`3` partitions, carries both `rejected_frame` and `spn_quarantine` audit events)
- `adelev8-labs_reach_advisories_v1` (`3` partitions)
- `adelev8-labs_dispatch_commands_v1` (`3` partitions)
- `adelev8-labs_dispatch_ledger_v1` (`3` partitions, replayed from offset `0` by `C4` on restart)

## Observed Live Performance on Condense Core

Measured after 16+ hours of continuous execution on Condense Core (`235,996` messages consumed by `C5`, zero restarts):

- End-to-end streaming latency (`C1 -> C2 -> C3 -> C5`): `p50 = 10 ms`, `p95 = 17 ms` (`n = 300` rolling window)
- Online RLS thermal observer convergence on `4109`: `uaScaleEst = 0.728` (true hidden plant `0.74`), `RMSE = 0.21 °C`
- Fail-closed and idempotent ledger verification:
  - `4088` command -> `rejected_locked` (`null` work order)
  - `4012` command -> `rejected_suppressed` (`null` work order)
  - `4109` command -> `dispatched` (`WO-RL-4109-0001`), duplicate retry with same `idempotency_key` -> `deduplicated` in `54 ms` (`0` duplicate work orders), followed by `C1` transitioning `4109` live into `approaching_turnout` and `cooling_at_turnout`.

## Running Locally & Reproducing Without Broker Credentials

Run the pipeline unit test suite (covers byte-strict J1939 decoding, `0xFE` vs `0xFF`, fail-closed ledger rejection, pod-restart offset-0 replay, moving ODE closed-loop cooling, and out-of-order lock safety):

```bash
npm test
```

Run the frontend locally in offline replay mode (no Kafka credentials required; uses bundled preview fixtures and includes a 60-line live Condense capture sample in `pipeline/fixtures/live_capture_sample.ndjson`):

```bash
npm --prefix web install
npm run demo
```

Then open `http://localhost:3030`. To point the local frontend at the live Condense Core edge API, set `NEXT_PUBLIC_BRIDGE_URL=https://app.condense.io/bd0c7171-c7de-48e0-a74e-29b315479fc6` in `web/.env.local`.

To create the 6 prefixed Kafka topics against a Condense sandbox cluster, copy `.env.example` to `.env.local`, fill in your Kafka SASL SCRAM-SHA-512 credentials, and run:

```bash
npm --prefix pipeline install
npm run setup-topics
```

## Disclosures (Configure 2026 Rules v1.1 & Kickoff Briefing)

Per the 27 Nov 2026 Kickoff guidance ("Pre-built front end is completely fine. Please disclose it in your submission"):

- **Pre-midnight baseline (committed 27 Nov 2026 before 00:00 IST, commit `ec18f9d`)**:
  - Static frontend shell (`web/`, built with Next.js 15, React 19, Tailwind CSS v4, MapLibre GL JS v5, Three.js, Lucide icons) wired only to static preview fixtures (`web/src/lib/previewFixtures.ts`).
  - Low-poly 3D commercial truck mesh (`web/public/models/reachline_truck.glb`, `38 KB`, modeled in Blender 4.5.3 LTS).
  - Public OpenStreetMap NH-75 Shiradi Ghat corridor polyline (`web/public/geo/nh75_shiradi_real.json`, ODbL) and MapLibre public terrain tiles.
- **Built strictly inside the 48-hour build window (28 Nov 2026, 00:00 IST onward)**:
  - All five Condense Core streaming connectors (`reachline-sim`, `reachline-gate`, `reachline-reach`, `reachline-ledger`, `reachline-edge-api`), Dockerfiles, Kafka topic setup, 7-PGN J1939 codec, online RLS thermal observer, 3-policy ODE forward integrator, fail-closed replay ledger, SSE/polling live bridge wiring, unit tests, and live UI polish.
- **General-purpose libraries**: Next.js, React, Tailwind CSS, MapLibre GL JS, Three.js, Lucide React, KafkaJS, and Node.js standard library modules.
- **AI-assisted development**: AI coding, research, and visual critique tools (Gemini, Codex, Claude, DeepSeek, ChatGPT mockups) were used for prototyping, design review, physics auditing, and documentation. All architecture decisions, code changes, tests, and live deployments were reviewed and verified by Prince Jain.
