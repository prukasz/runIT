# TODO

## Simplify runit-app

What a review of `runit-app/src` found: bugs, fallbacks the rules forbid, dead code and logic written more than once. Hooks and screens have no unit tests: a change there is checked by the type check and by looking at the screen.

### Bugs

- `src/app/display/DisplayScreen.tsx`: `HEALTH_LABELS` swaps NO_ANSWER and RESTARTED; take the labels from `sys_display_health_e`.
- `src/app/boards/useBoards.ts`: `programRuns` reads a `running` field VM STATUS has not (it has `mode`), so `BoardIdQuestion` never shows. One `statusRuns()` beside `useVm.ts`'s run modes, used by both.
- `src/backend/catalog/services.ts`: `byTypeId` gives the ESP32 variant of a type id the ESP32 and the ESP32-S3 share, so `src/app/boards/boards.ts` reads an S3 board's devices as ESP32 types; no caller passes `platform` to `catalog.device`.
- `src/app/boards/useBoards.ts` and the aliases effect in `src/app/App.tsx`: what the board reports (its id, BLE address and name) is written with `edit`, so Ctrl+Z undoes it; `editQuiet`.
- `src/engine/compiler/compile.ts` `slotOf`: a block-level field pin of a device block gets index -1 and is dropped without a diagnostic (no descriptor has one yet).

### Fallbacks the rules forbid

- `src/engine/catalog/fromGenerated.ts`: `derivedLength` for a block without `state_len` (the schema requires it).
- `src/app/devices/devices.ts`: `SINGLE_TYPES` (the GPIO descriptors carry `builtin`) and `I2C_BUS_DESCRIPTOR` (the `_i2c` suffix test covers it).
- `src/app/interfaces/interfaces.ts`: the type constants, the type-id fallbacks of `isInterfaceType` / `controllerKindOf`, the `PORT_FIELD` map; every controller has `controller{kind, port_field}`.
- `src/app/project/projectFile.ts`: `PROJECT_VERSION` and its "saved by a newer app" check; the `format` marker is enough.
- `src/app/display/DisplayScreen.tsx`: the catch for a firmware without RENDER.
- `src/backend/catalog/services.ts`: array `config` / `args` and `label ?? alias` spellings no descriptor uses; tighten `templates/contract.schema.json` and `templates/device.schema.json` with them.

### Dead code

- The bridge tunnel: `link.tunnel()` / `closeTunnels`, `BleChannel.write`'s characteristic, `BridgePlatform.open` and the rest only tests reach; the app goes through `ProxyPlatform`. Decide whether it stays planned; if not, the UART methods move into `ProxyPlatform`.
- `src/backend/session/deadman.ts`: `DeadMan` has no app user and runs a second heartbeat beside the link's PINGs, writing DEADMAN past `link.setDeadman`. Delete it, or keep only arm-on-connect through `setDeadman` (the browser and hardware suites use it).
- Read / Auto read: `readFromBoard` in `src/app/devices/boardSync.ts` only returns a note; `autoSync`, its timer and the "Read the board when it connects" switch feed nothing. Decide: Read goes, or stays with the note; `runit-app/AGENTS.md` describes it as working.
- `parsePath` in `src/engine/model/paths/paths.ts`: a second parser of the grammar `parseDraft` parses; only tests use it.
- `WatchDetail`: `watchPlan` never reads `detail`.
- Unused: `useRouting`'s `error` / `note` / `live` / `services`, `useVm`'s `error` / `loaded`, `useDevices`' `refreshOps` / `clearNote`, `sectionCatalog`, `onBoardValue`, the view placeholders and `SCREENS` in `App.tsx`, `updateMany`, `pinVariable`, `vmPublished`, `inExecutionOrder`, the engine's `concat`, `ByteWriter.i32` / `f32` / `text`, `errorSeverities`, `Services.createProvider`; in the UI kit `usePersistEffect`, `FieldLabel`, the `TreeSlab` props nobody passes with their CSS. Exports used only by tests or their own file go private.

### Written more than once

- `bundledServiceCatalog()` parses every descriptor on each call and is the default of about eight constructors: build it once; `Services` takes `link.catalog`.
- Catalog lookups by hand: the lifecycle contract of a device (two `lifecycleOf`), a command by op (keep the `ops` map `ServiceCatalog.add` builds), four `enumValue`; the stored-frame header parsed in three places (`readProviderFrame`, `readDeviceFrame`, `interpret.ts`).
- `src/backend/session/bridge.ts`: op numbers typed by hand and FORWARD built byte by byte; take them from the catalog. `ProxyPlatform.open` / `forwardRequest` have no unit test: the test first.
- `link.ts`: `disconnect()` and `lost()` repeat the same teardown.
- Output keys `<block>:out<n>` / `:eno` built as text in `compile.ts` and parsed back in `watch.ts` and `src/backend/errors/program.ts`: a typed map instead.
- Engine: the little-endian switches of `wire/format/codec.ts` and `compiler/block/values.ts` as a table; variant field pins made in `fromGenerated.ts` and again in `shape.ts`; the data-record frame loop in `wire/load/frames.ts` and `wire/load/runtime.ts`; the expression language rebuilt per block outside the Engine's cache; `utf8Length` three times.
- Screens: busy / try / error toast / finally, "REMOVE if present, then CREATE" and `live.get(id)?.state === 'present'` in Display, Interfaces, I2C, Serial, Power, DeviceTestPanel and DevicesScreen: one `useBusy` and `install` / `uninstall` / `isPresent` on `DevicesState`. Device presets copied into three screens (they differ already); hex parsing in about eight places (`I2cTransfer` could use `HexField`); integer ranges declared again beside the engine's `RAW`.
- `DisplayScreen.tsx` types rotations, pool and refresh limits, the backlight maximum and "no device" by hand: they are in the RENDER / DISPLAY descriptors.
- `PowerDisplayScreen.tsx` rebuilds `FieldsForm`; `PowerLive`'s `board` prop is unused.
- Undo: `useBoardProfile` and `useBoardView` hold the same mirrored history; the undo timeline in `App.tsx` (about 110 lines) as one `useUndoTimeline`, with the same fallback for undo and redo.
- `App.tsx`: the remote-device lookup also in `useDevices`; `setView` + `select` / `setProjectTab` repeated as `openDevice` / `openTab`; `refreshSettingsRef` only works around hook order.
- `useDevices` takes 12 positional parameters, `ConnectionPanel` 17 props; theme and zoom go through every `Workspace` (`AppPrefsProvider` holds them).
- Canvas: the pin picker copies `LinkWindows`' window and rows; a block's rectangle computed in about seven places; the viewport held in `useBlocks` state and in `CanvasSurface`; drag written in `CanvasBlockView` and `FreeChip`; three selections that are one union.
- Code editors: the group stepper and `dropVariable` handlers twice in `BlockDetails.tsx`; "compile, then needed inputs" four times in `ExpressionEditor.tsx`; suggestion ranking beside the kit's `searchScore`; `blockLabel` in the backend and `useCode` beside `blockName`.

## Keep the project on the board

A board holds its project's tag and its board profile, not the project: an app that does not have it can only start an empty one under that name.

- Firmware: a partition table of our own with a data partition `project` (1 MB; the flash is 8 MB), and commands that write and read it in chunks, with length and CRC. A new partition table needs a flash over the cable and may erase what the board stores.
- Write: the whole project with its board profiles, compressed (deflate), on every board of it, so any one of them connected brings all of it back.
- Connect: a project the app lacks is opened from the board; the same one opens as it is; one that differs from the app's copy is asked about, nothing overwritten by itself.

Measured, compressed: a small project (up to 14 blocks) about 1 KB, a board profile 0.5 to 1.5 KB. Estimated for about 1000 blocks (not measured): 40 to 80 KB.
