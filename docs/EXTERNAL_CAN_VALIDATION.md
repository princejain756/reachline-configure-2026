# External Real-World Heavy-Vehicle SAE J1939 CAN Validation

This document records an independent offline protocol decoding validation of REACHLINE's `C2: reachline-gate` decoder (`pipeline/apps/reachline-gate/logic.js`) against real SocketCAN frames recorded from a physical heavy-duty commercial tractor.

**Scope & licensing boundary**: This experiment validates SAE J1939-71/73 byte decoding, `0xFF` N/A handling, and gateway adapter requirements on real commercial-vehicle CAN frames. It does **not** validate REACHLINE's thermal observer or maneuver peak-temperature forecasts on a physical truck, and it was run strictly offline without injecting external data into the live Configure 2026 Condense pipeline. Because Colorado State University's download page publishes `candump_kw_drive.zip` without an explicit open-source redistribution license, the derived 8-window sample file was **removed from the submitted `HEAD` tree in commit `f763b30`** (it remains in pre-cleanup Git history, commits `8021203` through `994b6e4`, before removal and is excluded from MIT). The submitted `HEAD` tree contains only 100% original synthetic SAE J1939-71/73 test vectors (`npm test`) plus `pipeline/scripts/verify-csu-candump.mjs` so reviewers can verify the `411 / 411` (`0` mismatches) run locally after downloading `candump_kw_drive.zip` directly from CSU (pass `--min-windows 411` to require at least 411 assembled windows).

## 1. Source dataset & cryptographic provenance

- **Dataset**: Colorado State University Systems Cyber Heavy Vehicle CAN Data
- **Public URL**: https://systemscyber.engr.colostate.edu/research/HeavyVehicleCANData
- **Vehicle**: 2015 Kenworth T660 heavy-duty tractor (PACCAR MX-13 diesel engine, manual transmission)
- **Downloaded archive filename on CSU page**: `candump_kw_drive.zip` (`1,175 KB`; saved locally as `candump_kw_drive (1).zip`, `SHA-256: 2b5b59a7f6c79a60315b964b93e17239bee4e854321a9c207701e66cd03a003f`)
- **Analyzed SocketCAN file**: `candump_kw_drive.txt` (`SHA-256: 91cd0b7cacb9d2d37161b24058ea0b82bc8533d81df2fa9e8358b61cc5358fb6`) containing **`137,309` SocketCAN frames** over **`411.545 s`** (`6.86 min`) of real road driving *(Note: CSU's webpage summary figure of `3,442,568` messages spans the vehicle's full multi-file capture including cab recording / VSpy archives; our offline run analyzed the `candump_kw_drive.txt` candump log specifically)*
- **Local BYO-file verification script**: `node pipeline/scripts/verify-csu-candump.mjs <path-to-candump_kw_drive.txt> --min-windows 411` (verifies all `411 / 411` windows locally against any user-downloaded copy of `candump_kw_drive.txt`; zero CSU bytes in the submitted `HEAD` tree)
- **Automated CI-safe synthetic test suite**: `npm test` (executes `pipeline/tests/external-can.test.mjs` using 100% original synthetic SAE J1939-71/73 vectors plus multi-ECU `CCVS1` collision tests, OEM `FD1 B1 = 0xFF` N/A, absent `ETC2` padded `0xFF`, `0xFA..0xFF` boundaries, and 2-bit `DM1` lamp checks)

## 2. Full-drive offline verification results (`411 / 411` windows)

Aligning the `411.545 s` `candump_kw_drive.txt` capture onto every `1 Hz` `ET1 (PGN 65262)` engine frame after all present PGNs had reported yielded **`411` consecutive 1-second gateway windows** in the offline run (`npm test` exercises original synthetic J1939 vectors; use `pipeline/scripts/verify-csu-candump.mjs --min-windows 411` on your own download of `candump_kw_drive.txt` to reproduce all `411` real windows locally):

| Metric | Observed Result |
| :-- | :-- |
| Assembled 1 Hz windows from analyzed `candump_kw_drive.txt` | `411` (verified locally via `verify-csu-candump.mjs`; removed from `HEAD` tree in `f763b30`) |
| `C2` `decodeJ1939Frames()` passes | **`411 / 411`** (`0` failures in offline run) |
| Full `C2` `evaluateRawMessage()` passes | **`411 / 411`** (`0` rejections, `0` DLQ errors in offline run) |
| Field mismatches vs independent SAE J1939-71 bit decoding | **`0`** across coolant, fuel, oil, RPM, torque, speed, and ambient temp |
| Decoded coolant range (`PGN 65262`, `SPN 110`) | `74 °C` to `89 °C` |
| Decoded fuel range (`PGN 65262`, `SPN 174`) | `32 °C` to `36 °C` |
| Decoded engine oil range (`PGN 65262`, `SPN 175`) | `71.9 °C` to `86.0 °C` |
| Decoded engine speed range (`PGN 61444`, `SPN 190`) | `593 rpm` to `1,707 rpm` |
| Decoded engine torque range (`PGN 61444`, `SPN 513`) | `0%` to `94%` |
| Decoded wheel speed range (`PGN 65265`, `SPN 84`, `SA 0x00`) | `0.0 km/h` to `54.5 km/h` |
| Decoded ambient air range (`PGN 65269`, `SPN 171`) | `22.3 °C` to `24.3 °C` |
| Decoded fan speed (`PGN 65213`, `SPN 975`) | `null` (`B1 = 0xFF` N/A on all `412` frames; `B2` toggles `0xF0` / `0xF1`) |
| Decoded gear (`PGN 61445`, `SPN 523`) | `"N/A"` (manual gearbox; PGN absent on bus, adapter pads `0xFF`) |

## 3. Observed per-PGN bus rates & ECU source addresses

| PGN | Name | Bus Frames | Rate | ECU Source Addresses (`SA`) | Real-Bus Observation |
| :-- | :-- | --: | --: | :-- | :-- |
| `61444` (`0xF004`) | `EEC1` | `41,156` | `100.0 Hz` | `0x00` (Engine #1) | Arrives 100x faster than `ET1`; gateway must latch latest sample into 1 Hz envelope. |
| `65265` (`0xFEF1`) | `CCVS1` | `8,232` | `20.0 Hz` | `0x00` (`4,116`), `0x31` (`4,116`) | **Multi-ECU collision**: `SA 0x31` (Cab Controller) sends `0xFFFF` N/A in speed bytes on all `4,116` frames. Gateway must filter by `SA 0x00`. |
| `65262` (`0xFEEE`) | `ET1` | `412` | `1.0 Hz` | `0x00` (Engine #1) | Clean 1 Hz engine coolant, fuel, and oil telemetry. |
| `65269` (`0xFEF5`) | `AMB` | `412` | `1.0 Hz` | `0x00` (Engine #1) | Clean 1 Hz ambient air temperature (`SPN 171`). |
| `65213` (`0xFEBD`) | `FD1` | `412` | `1.0 Hz` | `0x00` (Engine #1) | Real OEM sends `B1 = 0xFF` (N/A) and `B2 = 0xF0`/`0xF1` (upper nibble all 1s, lower nibble fan state). `C2` outputs `fanPct: null` cleanly instead of `102.0%`. |
| `65226` (`0xFECA`) | `DM1` | `412` | `1.0 Hz` | `0x31` (Cab Controller) | `00FF00000000FFFF` across drive (`0` active DTCs). No `SA 0x00` DM1 present in this recording. |
| `61445` (`0xF005`) | `ETC2` | `0` | `0.0 Hz` | None | **Absent on manual-transmission truck**. Current `C2` requires all 7 PGN keys; adapter padded `FFFFFFFFFFFFFFFF` so `C2` decodes `gearLabel: "N/A"`. |

## 4. Production gateway adapter gaps surfaced by this trace

Testing against a real PACCAR MX-13 road capture proved four concrete requirements before deploying `C2` behind an edge telematics box (such as an iTriangle TS101/Bharat101 CAN gateway):

1. **Arbitration-ID & ECU Source Address filtering**: `C2` currently receives pre-assembled 7-PGN JSON envelopes without CAN arbitration IDs. On a real J1939 bus, filtering `CCVS1` by `SA 0x00` is mandatory or `SA 0x31` overwrites vehicle speed with `0xFFFF` at `10 Hz`.
2. **Optional / absent PGN tolerance for manual gearboxes**: Heavy Indian trucks with manual transmissions (and this manual Kenworth T660) do not broadcast `ETC2 (PGN 61445)`. Production `C2` should allow partial PGN maps without dropping healthy `ET1` frames, and `C3` should infer gear ratio from `RPM / speed` when `SPN 523` is absent.
3. **Fan-state fallback when `SPN 975` is `0xFF`**: Because PACCAR MX-13 reports `FD1 B1 = 0xFF` and toggles only `B2` (fan drive state `0`/`1`), `C3`'s cooling observer should accept either `SPN 975` percent speed or discrete `SPN 977` fan engagement state.
4. **Multi-frame `DM1` (`BAM` / `TP.CM` + `TP.DT`)**: Current `C2` decodes single-frame `DM1` (`<= 1` active DTC, `CM = 0` assumed). Production edge firmware or `C2` must explicitly check the `CM` bit and reassemble `PGN 60416`/`60160` transport frames whenever an ECU reports two or more active fault codes simultaneously.
