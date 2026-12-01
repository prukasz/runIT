# runIT — _SOFTWARE

Plug-and-play framework for hobbyists: ESP32-S3 firmware (ESP-IDF, FreeRTOS), a PLC-style VM uploaded over BLE, and an app (remote, debugger, configurator, block IDE). `_SOFTWARE` holds two projects, each in its own folder: the firmware in `runit-esp/` (the ESP-IDF project: `components/`, `main/`, `CMakeLists.txt`, `sdkconfig`, `build.ps1`) and the app in `runit-app/`; the host tests' runner is `runit-esp/test_host/` (`HOST_TESTS.MD`: a component's `host/` tests built with `gcc` and Unity on the PC); what they share stays here (`templates/`, `tools/`, `.claude/`, `graphify-out/`). The app is being written in `runit-app/` (so far the VM engine, the BLE link, the UI kit, the app's frame, the Project screen, the Devices view and the Code view (variables, blocks, the canvas), in a browser or as the Electron desktop app; read its `AGENTS.md`); it reads what the firmware publishes in `runit-app/generated/`.

## Start of session

Load the `runit-root` skill first. It holds the vision, hardware and repo map. Then load the skill for the task:

| Task touches | Skill | Code root |
|---|---|---|
| Firmware (C, devices, VM, BLE, errors, build/flash) | `runit-esp` | `runit-esp/components/`, `runit-esp/main/` |
| Descriptors, schemas and their generators | `runit-templates` | `templates/` |
| The app (VM engine, BLE link, UI kit) | none yet: `runit-app/AGENTS.md`, `runit-app/src/engine/ENGINE.md`, `runit-app/src/backend/BACKEND.md` | `runit-app/` |

Durable notes and gotchas: `.claude/memory.md`.

API reference: `API.html` lists every router and device op (opcode, sides, purpose); `python tools/gen_api_html.py` regenerates it from `runit-app/generated/` (after `templates/sync.sh`), never by hand.

Code graph: `graphify-out/` (firmware C with preprocessed headers, the app's TypeScript, plus the docs of both). For structure questions (callers, module links, impact of a change) query it first: `graphify query "…"`, `explain "X"`, `path "A" "B"`, `affected "X"`. Grep is for exact strings. Rebuild: `$(cat graphify-out/.graphify_python) tools/graphify_pp.py` (about 30 s; needs `runit-esp/build/compile_commands.json`). The post-commit hook (`tools/git-hooks/post-commit`) runs it after commits that touch `runit-esp/components/`, `runit-esp/main/`, the app's `src/`, `electron/`, `tools/` or the docs; new or changed docs have no semantic results until `/graphify . --update`. Never run plain `graphify update` or `graphify hook install` here: they drop the preprocessed headers.

Firmware symbols: the MCP server `clangd` (`.mcp.json`, `.claude/cclsp.json`) gives the exact definition and references of one C symbol, macros expanded (`find_definition`, `find_references`, `get_diagnostics`). Host tests are unit tests: they never sleep or wait on the clock; a component's tasks run on `host_idle()` and time moves on `host_ms()` (fake-freertos, `runit-esp/test_host/HOST_TESTS.MD`). Unused includes: `python tools/include_cleaner.py` (`runit-esp` build.md §5). Both need `runit-esp/build/compile_commands.json`.

## Rules

- **Docs follow every change.** Any change to code, wire format, descriptors, build or layout is followed, in the same change and without being asked, by an edit of every document it makes stale: the component's `*.MD` and `AGENTS.md`, the skills in `.claude/skills/` (`runit-root`, `runit-esp`, `runit-templates`), `templates/AGENTS.md`, this file and `.claude/memory.md`. Docs describe the current state only: no history, no changelog, no references to code that is gone. The git pre-commit hook (`tools/git-hooks/pre-commit`, `tools/check_change.py`) stops a commit while a doc names a path that does not exist, while an added doc line gives a firmware `#define`'s value beside its name or speaks of history (`--content` lists every such line), or while staged code has none of its docs, or none of its tests (a component's `host/`, an app area's `runit-app/tests/<area>/`), staged: read the docs it lists, edit and stage what is stale, add or change the tests the change calls for, or, when nothing needs it, run `python tools/check_change.py --ack` (it records the staged contents) and commit again. Never skip it with `--no-verify`. The hooks are in `tools/git-hooks/` (pre-commit, post-commit); a clone turns them on with `git config core.hooksPath _SOFTWARE/tools/git-hooks`.
- **Design in progress.** Nothing is released or deployed: firmware, app and wire format change together, in one change. No backward compatibility: no old formats, aliases or fallbacks kept, no version number (`SYS_SESSION_VERSION` and the like) bumped for a format change, no warnings about old firmware or old app builds.
- Layers: `core` → `sys` → `devices` → `vm`; `runit-esp/components/app/runit` composes them. A component depends only on earlier layers.
- Build the firmware with `runit-esp/build.ps1`; the details for this machine are in `runit-esp` (`build.md`), the generic ESP-IDF command fails here.
- An app UI shows names, never `obj-…` IDs, and builds from the shared parts in `runit-app/src/ui/components` (`npm run check:ui`; a hook reports raw markup after each edit).
- Descriptors (`device_*.json`, `contract_*.json`, `errors.json`, the `errors_<module>.json` messages) follow `templates/*.schema.json`. What the generators make (`runit-app/generated/`, `errors.json`) is not in git: the app's `npm run sync` makes it, by itself before `dev`, `build`, `test` and `app`. `runit-esp/build/` and `graphify-out/` are not edited by hand.
- Match the surrounding code style. C is formatted by hand (`runit-esp/.clang-format` has formatting off): 120 columns, `#define` values aligned in a column, the arguments of an X table (`X(NAME, 0x00, args_t)`) and the backslashes of a multi-line macro too, no `// clang-format` markers.
