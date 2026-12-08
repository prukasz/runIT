# runIT — durable project notes

Index of knowledge that is not obvious from the code. Detail lives in the linked files; keep this short and update it when a note goes stale.

## Where things are written down

- Vision, hardware, repo map: `.claude/skills/runit-root/` (`VISION.md`, `HARDWARE.md`)
- Firmware map (links every component's `*.MD` / `AGENTS.md`), architecture, conventions, errors, build and tests: `.claude/skills/runit-esp/`
- The app (`runit-app/`): `AGENTS.md` (the frame, the shared UI parts, the project, the desktop app), `src/engine/ENGINE.md` (VM engine), `src/backend/BACKEND.md` (the BLE link, the stored project)
- Descriptors, schemas and generators: `templates/AGENTS.md`
- Per-module design notes: the `*.MD` next to each component

## Gotchas

- **ESP-IDF build on the author's machine:** the generic `export.ps1; idf.py build` from the docs fails. IDF is split across `C:\esp\v6.1\esp-idf` and `C:\Espressif\tools`; the build activates the EIM profile script first (`runit-esp/build.ps1`, `.claude/skills/runit-esp/build.md`).
- **Two configurations:** ESP-IDF's in `runit-esp/sdkconfig.esp32s3` and `sdkconfig.esp32` (in git; one `sdkconfig.h`: a change rebuilds everything; a changed ESP-IDF default does not reach an existing one until `refresh-config --policy=kconfig`), the runIT components' in `Kconfig.runit` and `runit-esp/runit.config` (in git; `tools/runit_config.py`: one `kconfig/<component>.h` each, a changed default followed at the next build). A value edited by hand in `runit.config` loses its `# default:` line, or the build puts the default back. A file naming an option includes its component's `kconfig/<component>.h`, or `#if` on it reads 0 (the pre-commit check refuses it).
- **CMake warnings:** only IDF's own (`esp_wifi` / `wpa_supplicant` private include dirs). Any project warning is new and must be fixed.
- **Layering:** `core` → `sys` → `devices` → `vm`; `runit-esp/components/app/runit` composes them. Components are found via `EXTRA_COMPONENT_DIRS` in `runit-esp/runit.cmake`.
- **Stored actions:** IDs 3 to 6 are the firmware's (resume, suspend, reset, hard reset); nothing replays by itself (SYS_ACTIONS.MD).
- **Hardware tests over BLE** are the app's (`runit-app/tests/hardware`, `build.md` §6): after a GATT change Windows reports no disconnect and every write fails until the link is reopened; opening the console port can reset the board. The board takes one BLE client: with the app (or a phone) connected, nothing else finds it.
- **The app's backend on the board:** `npm run test:hw` in `runit-app/` (BACKEND.md "Tests"; the devkit advertising `runit`, no other BLE client; a failing vitest default pool is fixed by `pool: 'vmThreads'` in the configs). Windows reuses a closed client's GATT connection, so `dropFromHost` is no lost link to the board: the dead-man's link-lost path is held by `npm run test:browser`.
- **App UI** shows names, never `obj-…` IDs, and is built from `runit-app/src/ui/components` only: `tools/check-ui.mjs` fails a raw `<input>`, `<select>`, text `<button>` or a component's class in a screen (in `npm test`, and a PostToolUse hook in `.claude/settings.json` after each edit); `ui-raw: <reason>` excuses one line.
- **The board takes one BLE client:** while the user's `npm run app` (or a browser tab) is connected, a second app window cannot connect. Opening the console port resets the board, so the app's link drops and comes back.
- **Electron from a VS Code terminal:** `ELECTRON_RUN_AS_NODE=1` is set there, so a bare `electron .` starts as Node; `electron/start.mjs` drops it. One instance per profile (two would lose localStorage); the dev app has its own profile. `npm run app:dist` can fail with `EPERM … rename win-unpacked.tmp` under `Documents` (Controlled folder access): build with `-- -c.directories.output=<path elsewhere>`.
- **Is the program running:** `VM STATUS` (op `0x0A`) answers the run mode, whether a program is loaded and complete, the fault latch and the passes. `next_block` names the block the next `NEXT` runs in block mode. The program clock holds still while the VM is stepped, so each pass asked for adds SPEED's `step_ms` (default 10) or timing blocks never fire. After a requested pass (`ONCE`) the mode is `VM_RUN_FROZEN` with the scan mode still selected, so a client keeps the stepping it selected. Nothing reports whether the devices are suspended after a safe state.
- **App and descriptors:** the app's dev server caches the imported `runit-app/generated/` JSON: after `sync.sh` changes it, `touch` the changed files (or restart `npm run dev`) and reload the page, or the old descriptor stays on screen.
- **Two boards on a UART (the app's Create remote):** the main board's UART goes to a devkit's RX / TX (its console, UART0). A devkit's USB-UART bridge (CH343) drives that RX pin too: with its UART USB plugged in, the devkit is heard but hears nothing (power it another way). A host script on a board the app is connected to needs another client id than the app's (`0xF0`): else its hello is refused and only the board's own greeting comes.
- **App and the board after a hot reload:** `useLink` (`src/app/connection/`) keeps its connection in a ref, not a `useMemo` (Fast Refresh re-runs every `useMemo`, and a new link was an idle one under a screen still showing "connected"). A hot reload keeps the connected link; a change to a backend file takes effect at the next page reload.
- **Descriptors:** `templates/sync.sh` publishes them to `runit-app/generated/` (the bundle `templates/generate_bundle.py` copies from `runit-esp/components/`); the app (`runit-app/`) reads them. The firmware C in `runit-esp/components/` outranks any descriptor. Block descriptors publish `state_len` (compared with the C by `crosscheck.py`), every device variant names its `op`, and the Kconfig limits are in `runit-app/generated/common/limits.json` (`#@limit` markers, `generate_limits.py`). A device block's `op` on the wire is the full u16 `(contract_id << 8) | op` (`0xFF00 | op` for a device's own command), not the descriptor's bare `op`.

- `i2c_master_probe` (ESP-IDF v6.1) now and then reports an ack before its address is on the wire, after a NACKed probe: `device_esp_i2c` counts an ack only twice in a row. A transfer's result goes through the same driver events (not checked on a real chip).

## Decisions

Record new architecture decisions as short ADRs in `docs/adr/` (one file each: context, decision, consequence).
