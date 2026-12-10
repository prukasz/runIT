# Build, configure, flash, test

This machine: ESP-IDF **v6.1**, target **esp32s3**, installed by the Espressif Installation Manager (EIM). Commands are PowerShell.

## 1. Toolchain

| Item | Path |
|---|---|
| ESP-IDF | `C:\esp\v6.1\esp-idf` (also the default in `runit-esp/runit.cmake`) |
| Tools | `C:\Espressif\tools` |
| Python venv | `C:\Espressif\tools\python\v6.1\venv` |
| Activation script | `C:\Espressif\tools\Microsoft.v6.1.PowerShell_profile.ps1` |

**Activate with the EIM profile script, not `export.ps1`.** `C:\esp\v6.1\esp-idf\export.ps1` fails on this install ("Python virtual environment ... not found") because EIM keeps the venv under `C:\Espressif\tools`.

## 2. Commands

Activation lasts only for one shell call, so prefix every command with it. Always pass `-C <project>`, because the shell's working directory may not be the project (`_SOFTWARE\runit-esp`, the firmware project, whose `build.ps1` does all of this: its `sdkconfig.esp32s3` and `sdkconfig.esp32` (in git), `runit.config` (in git), `sdkconfig.defaults*` and `build/` sit there, and the relative paths below are from it).

```powershell
. C:\Espressif\tools\Microsoft.v6.1.PowerShell_profile.ps1 | Out-Null; idf.py -C C:\Users\lukasz\Documents\runIT\_SOFTWARE\runit-esp build
```

**On any machine: `runit-esp/idf.ps1`** runs `idf.py` with ESP-IDF v6.1 found where it is (a shell where it is active; an EIM install, its activation script in `IDF_TOOLS_PATH` or `C:\Espressif\tools`; `IDF_PATH`'s `export.ps1`), for one target: `-Target esp32s3` (default; `build/`, `runit-esp/sdkconfig.esp32s3`) or `-Target esp32` (the WROVER; `build_esp32/`, `runit-esp/sdkconfig.esp32`), `-Port COM5` or `auto` (default: `idf.py` finds the board), then the actions (default `build`): `.\idf.ps1 -Target esp32 build flash monitor`. `build.ps1` runs it for the ESP32-S3. The VS Code tasks of `_SOFTWARE/.vscode/tasks.json` (in git, the rest of `.vscode/` not) run it through `powershell.exe -ExecutionPolicy Bypass`: **build flash monitor ESP32-S3** and **ESP32 (WROVER)**, each asking for the port (`auto`), and a build-only task for each target (ESP32-S3 the default build task); the monitor ends with `Ctrl+]`.

| Task | Command (after activation) | Time |
|---|---|---|
| Build | `idf.py -C <proj> build` | full ~200 s, incremental no-op ~2 s |
| Re-run CMake / pick up ESP-IDF Kconfig changes | `idf.py -C <proj> reconfigure` | ~26 s |
| A new component folder (`components/<layer>/<name>/`) | `idf.py -C <proj> reconfigure build`: a plain `build` succeeds without compiling it (check `build/compile_commands.json`) | ~1 min |
| A new or changed `idf_component.yml` (LVGL in `sys_render`) | `idf.py -C <proj> reconfigure`: the component manager downloads into `managed_components/` and writes `dependencies.lock` (both not committed; needs the network once) | ~1 min |
| Apply changed ESP-IDF Kconfig **defaults** | `idf.py -C <proj> refresh-config --policy=kconfig` | ~2.5 s, non-interactive |
| Edit the runIT components' options | `python tools/runit_config.py menuconfig` (interactive, for the user), then `build` | §3 |
| Flash | `idf.py -C <proj> -p <PORT> flash` | ~10 s |
| Monitor (agent) | `& C:\Espressif\tools\python\v6.1\venv\Scripts\python.exe .claude\skills\runit-esp\scripts\serial_capture.py <PORT> 15` | captures N seconds; see §2a |
| Monitor (user, interactive) | `idf.py -C <proj> -p <PORT> monitor` (exit `Ctrl+]`) | needs a real terminal |
| Size report | `idf.py -C <proj> size` | — |

Rules for running from the agent:
- Don't nest it in `powershell -Command "..."`. PowerShell turns native stderr lines into error records and can report a false failure. Use `2>$null` to hide CMake noise, and check `$LASTEXITCODE`.
- The output is long. Filter it with `| Select-Object -Last 20` or `| Select-String "error|warning:|Project build complete"`.
- A full build takes over 2 minutes, so use a 600000 ms timeout.
- **Flashing writes to real hardware:** only flash when the user asks. Pick the port as described in §2a.

Success looks like `Project build complete`.

**Partition table & PSRAM:** `PARTITION_TABLE_CUSTOM` with `runit-esp/partitions.csv` (a single 2 MB app partition; `nvs` 24 KB: PHY calibration, the board's id and name, the VM's retained values; `runit` 512 KB after the app, the project's: the records of `sys_actions` and the board's JSON, `CONFIG_SYS_ACTIONS_PARTITION`; NVS's RAM index in PSRAM, `NVS_ALLOCATE_CACHE_IN_SPIRAM`) on 8 MB of flash (`ESPTOOLPY_FLASHSIZE_8MB`; a 16 MB chip uses its first 8 MB), and 8 MB Octal PSRAM at 80 MHz (`CONFIG_SPIRAM=y`, `SPIRAM_MODE_OCT`, `SPIRAM_USE_CAPS_ALLOC`, `sdkconfig.defaults.esp32s3`). The classic ESP32 build (`sdkconfig.defaults.esp32`, 4 MB flash) needs PSRAM (a WROVER, the WROVER-KIT's gives the heap 4 MB; a WROOM without it stops at start): `CONFIG_SPIRAM=y` and `SPIRAM_USE_CAPS_ALLOC`. Its internal heap before the scheduler starts is what static DRAM leaves below the startup stacks, and the tasks the constructors make, `esp_timer`'s too, come from it: with runIT's and ESP-IDF's static tables in internal RAM `esp_timer` finds no room and the start aborts. On both targets the static tables only tasks touch go to PSRAM (`SPIRAM_ALLOW_BSS_SEG_EXTERNAL_MEMORY`: runIT's `U_PSRAM_BSS`, conventions.md, and the `.bss` of ESP-IDF's Wi-Fi, lwIP and WPA libraries), and Wi-Fi, lwIP and NimBLE take their buffers from PSRAM (`SPIRAM_TRY_ALLOCATE_WIFI_LWIP`, `BT_NIMBLE_MEM_ALLOC_MODE_EXTERNAL`; on the ESP32-S3 no Wi-Fi IRAM optimisation either): in internal RAM they leave too little for the NimBLE host task, which then is never made and the board does not advertise. On both, regular `malloc()` stays in internal RAM; `sys_render` puts its LVGL pool in PSRAM (internal RAM without it) and its draw buffers in fast internal DMA SRAM (PSRAM DMA when that is short, never on the ESP32, whose DMA cannot read PSRAM). Both targets run at 240 MHz CPU and 80 MHz flash (`sdkconfig.defaults`).

## 2a. Flash and monitor

**Two boards.** Bare devkit: USB-UART bridge on UART0 (GPIO 43/44). runIT PCB: "USB Serial Device", the ESP32-S3's native USB-Serial-JTAG; the console reaches the PC as the *secondary* output (`CONFIG_ESP_CONSOLE_SECONDARY_USB_SERIAL_JTAG=y`) and `provider_console` reads and writes its frames on both (PROVIDER_CONSOLE.MD), so a client session works on either port. An RTS reset re-enumerates the PCB's port: use [scripts/usb_capture.py](scripts/usb_capture.py) for boot logs (serial_capture.py loses the port). If `idf.py flash` fails with access denied right after a reset, run it again.

**Choosing the port:** COM numbers change between sessions. List ports with `[System.IO.Ports.SerialPort]::GetPortNames()`. If exactly one exists, use it and say which. If there are several, or the user named one, confirm with the user. Never guess between multiple ports.

**Closing a serial port can reset the board** (the auto-reset circuit sees DTR fall before RTS). `scripts/router_link.py` `Link` opens with DTR / RTS low and closes RTS first, so a script can end without restarting the board. Any other tool (idf monitor, a terminal) still resets it when it opens or closes the port.

**Port busy** (`PermissionError(13, 'Access is denied.')`, or flash failing right after `Serial port COMx:`): another program holds it, usually a VS Code `idf.py monitor` terminal. Find it with `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'idf_monitor|esp_idf_monitor' }` and close it (ask the user unless they gave free access to the port).

**Flash:** `idf.py -C <proj> -p <PORT> flash 2>$null | Select-String "Chip type|Wrote|Hash of data|Hard resetting|rror|failed"`. Success is `Hash of data verified` followed by `Hard resetting via RTS pin`. Chip: ESP32-S3 (QFN56) rev v0.2.

**Monitor from the agent:** `idf.py monitor` is interactive and doesn't work without a TTY. Use [scripts/serial_capture.py](scripts/serial_capture.py), run with the IDF venv Python (it has pyserial). By default it resets the board through RTS/DTR, so the capture starts from the ROM boot log, and reads N seconds at the console's 921600 baud (`CONFIG_ESP_CONSOLE_UART_BAUDRATE`; the ROM's own boot lines, at 115200, show as noise). `--no-reset` attaches to a running board. Args: `<PORT> [seconds] [baud] [--no-reset]`.

**Healthy boot:** ROM → `ESP-IDF v6.1 2nd stage bootloader` → partition table → the boot steps of RUNIT.MD "Boot order" → `runIT rework: up, uptime N ms`. On the PCB the status LED (TCA6424A pin 23) lights once the board's profile has set it. A failing step is logged with its name and the boot goes on.

**Open findings from the boot log:** `BLE Advertising started ...` is logged twice (a restart to apply the device name set after sync; cosmetic).

## 3. Configuration: ESP-IDF's sdkconfig and the runIT options

Two configurations, each with its own tree and values:

| | ESP-IDF (the chip, FreeRTOS, NimBLE, LVGL) | The runIT components |
|---|---|---|
| Options | ESP-IDF's and the managed components' `Kconfig` | each component's `Kconfig.runit`, sourced by `runit-esp/Kconfig.runit` (the folders of `runit.cmake`) |
| Values | `sdkconfig.esp32s3`, `sdkconfig.esp32` (one per target, in git; made from `sdkconfig.defaults*`) | `runit.config` (in git) |
| C header | `sdkconfig.h`, one for everything: a changed option rebuilds the whole firmware | `kconfig/<component>.h` in `build/runit_config/`, one per component (named after its folder): a changed option rebuilds only the files that include its component's header |
| Edit | `idf.py menuconfig` | `python tools/runit_config.py menuconfig` |

**The runIT options** (`tools/runit_config.py`, run with ESP-IDF's Python: its `esp_kconfiglib` and menuconfig). The build runs `gen` at configure and again whenever `runit.config`, a `Kconfig.runit` or the tool changes: it writes `runit.config` (made from the Kconfig defaults when it is missing) and the headers, each rewritten only when its text changes. So:
- An added, removed or changed option, or a changed `default`, needs nothing but `build`. A new `Kconfig.runit` file is found by the build too (a glob it checks).
- A value marked `# default:` in `runit.config` follows its Kconfig default (the policy `kconfig`); a value without the marker is the user's and stays. Edited by hand, a value needs its `# default:` line deleted, or the next build puts the default back; menuconfig does this itself.
- A bool is `1` or `0`, always defined: test it with `#if CONFIG_X` or `if (CONFIG_X)`, never `#ifdef`.
- A file that names an option includes `kconfig/<component>.h` of the component that owns it (the option's own or another's: `vm_blocks` includes `kconfig/vm_core.h`). A missing include would leave `#if CONFIG_X` reading 0, so the pre-commit check (`tools/check_change.py`) refuses a staged firmware file that names an option without it.
- The options reach C only, not a component's CMake (the headers are made after the components are processed): a switch that drops code wraps the file in `#if CONFIG_X` (`device_testdev`). LVGL's `lv_conf.h` reads `kconfig/sys_render.h` (its pool sizes): `runit.cmake` gives the LVGL component the headers' folder.
- `runit.config` is in git, so everyone builds the same options: commit it when menuconfig or a changed Kconfig default changes it.

**ESP-IDF's options.** Editing an ESP-IDF `Kconfig` or `sdkconfig.defaults` does not reconfigure on `idf.py build`:

| You changed | Run | Why |
|---|---|---|
| `sdkconfig.defaults*`, an option or a menu | `idf.py reconfigure`, then `build` | Regenerates `sdkconfig`, `build/config/sdkconfig.h` and `sdkconfig.cmake` |
| **The `default` of an existing option** | `idf.py refresh-config --policy=kconfig`, then `build` | ESP-IDF keeps the value already in `sdkconfig` ("Kconfig defaults policy: use sdkconfig"). Plain `reconfigure` will **not** apply the new default |
| A value through menuconfig | nothing extra | `idf.py menuconfig` is interactive and meant for the user |

`--policy=kconfig` only updates options still marked `# default:` in `sdkconfig`; values set by the user are kept. The two `sdkconfig.<target>` are **in git**, so everyone builds the same configuration: commit them when a build changes them. A setting the firmware needs goes in `sdkconfig.defaults` (both targets) or `sdkconfig.defaults.<target>` (with a comment on why), then `idf.py reconfigure` for each target (`idf.ps1 -Target ... reconfigure`); a value already in a `sdkconfig.<target>` stays until `refresh-config --policy=kconfig` or it is edited. `sdkconfig.<target>.old` is not tracked.

## 4. Known build noise (not errors)

- Kconfig `NOTE:` lines from IDF's own Kconfig files (`BT_NIMBLE_MESH_PROVISIONER`, `FATFS_PRINT_*`, duplicate BT rename mappings), plus "user-set value ... not visible" for `PARTITION_TABLE_CUSTOM_FILENAME` and `ESP_CONSOLE_UART_BAUDRATE`.
- CMake warnings about private include dirs between `esp_wifi` and `wpa_supplicant` (inside IDF).
- The project itself has no warnings: any project warning is new and must be fixed.

## 5. VS Code: the ESP-IDF extension and clangd (per machine)

**The ESP-IDF extension** takes a workspace folder as its project. Open `runit.code-workspace` (in `_SOFTWARE`): its folders are the repo `_SOFTWARE`, the extension's project, and `runit-esp` beside it (the firmware's folder, for browsing; the extension's project stays `_SOFTWARE`). `_SOFTWARE/CMakeLists.txt` builds the firmware of `runit-esp/` into `_SOFTWARE/build` (gitignored, beside `runit-esp/build` of `build.ps1`); both `CMakeLists.txt` include `runit-esp/runit.cmake`, which sets the components, `runit-esp/sdkconfig.esp32s3` and its defaults from its own folder, adds `runit-esp/main` when the project is `_SOFTWARE`, and makes the runIT options' headers in the build folder (§3). The extension's SDK configuration editor shows ESP-IDF's options only. The extension's settings (`idf.currentSetup`, `idf.sdkconfigFilePath`, `idf.port`, `idf.flashType`) are in `runit.code-workspace`, with `idf.extensionActivationMode: always`: the extension activates by itself only when a folder's own `CMakeLists.txt` includes `project.cmake`, and ours include it through `runit.cmake`. CMake Tools stays idle there (no kit, no configure on open or edit): the ESP-IDF extension configures and builds.

**clangd** settings are window-wide, so in the workspace only `runit.code-workspace` sets them (a folder's `.vscode/settings.json` is ignored there): `clangd.path` (the EIM's esp-clangd) and `clangd.arguments` with `--query-driver=C:/Espressif/tools/**`. The compile commands come from `runit-esp/.clangd` (`CompilationDatabase: build`). `_SOFTWARE/.clangd`, which clangd merges into every folder under it, removes the GCC flags clangd does not know (`-f*`, `-m*`: `-mlongcalls` and the like) from those commands. Opening `runit-esp` alone instead, put the same two settings in its `.vscode/settings.json`. Check a file from the shell: `clangd.exe --query-driver="C:/Espressif/tools/**" --check=<file>` in `runit-esp` (`All checks completed, 0 errors`).

Without the driver, clangd parses headers for the host (MSVC) target instead of `xtensa-esp32s3-elf-gcc`. That produces fake errors such as `Unknown type name '__always_inline'` or undeclared `uint8_t`. Reload clangd afterwards.

**clangd for Claude Code** runs as the MCP server `clangd` (`.mcp.json`: `cclsp`, configured in `.claude/cclsp.json` with the same esp-clangd and `--query-driver`, root `runit-esp`). It answers symbol questions on the real AST (macros expanded): `find_definition`, `find_references`, `get_diagnostics`, `rename_symbol`. It needs `runit-esp/build/compile_commands.json` (a build) and Node (`npx`).

**Include cleaner**: `python tools/include_cleaner.py [--missing] [--fix] [path filter …]` runs clang-tidy's `misc-include-cleaner` (esp-clang) over the firmware's own files of `compile_commands.json` and lists the includes a file does not use (`--missing`: also the symbols whose declaring header is included only indirectly, strict; `--fix` applies the fixes). `FreeRTOS.h` and `lvgl.h` are never reported. The compile errors it meets are printed as `error:` lines: an empty report with errors means the flags broke, not that the includes are clean.

## 6. Tests

**Open: the suites on the former keys.** `router_link.py`, `router_send.py`, `board_diag.py` and the captures speak the current frame; the suites (`router_tests.py`, `board_tests.py`, `vm_suite.py` and its parts, `tree_tests.py`) still import the former constants (`KEY_SYS`, `STREAM_TELEMETRY`, …) and stop at the import: each moves to `KEY[...]`, `by_name()` and `link.call()`. `remote_tests.py` and `forward_tests.py` test connector mirrors and FORWARD, which the board no longer has. Until they follow, the session, the streams and the watches are tested on a board by the app's suite (`npm run test:hw`: `a-link`, `h-watches`, `i-streams`).

**Host tests** (no board): a component's real code built with `gcc` and Unity on the PC, from its `host/host_test.json` and `test_*.c`. `python test_host/run.py` (from `runit-esp/`) runs every component that has one, `python test_host/run.py sys_device` one; output in `runit-esp/build_host/`, exit code 1 when a test fails (`runit-esp/test_host/HOST_TESTS.MD`). Needs `gcc` and Python, not the IDF environment. The VM (`vm_core`, the logic blocks of `vm_blocks`) has host suites too, built for the PC's 8-byte pointers (VM_CORE.MD "Tests").

The suites below run on the board (or QEMU):

All suites run on the board over the command link, with the IDF venv Python (`C:\Espressif\tools\python\v6.1\venv\Scripts\python.exe`), and import [scripts/router_link.py](scripts/router_link.py): a client session on the console (SYS_SESSION.MD): the line's COBS + CRC16, the 5-byte header (CMD.MD "The header") with the client's own id as `src`, HELLO, PINGs, a new session after a restart (`wait_reopen`), the streams (they need no subscription), error records. Every number in it (kinds, flags, client id, module keys, the commands' ops and sides, error tags and severities, the layout of each answer) comes from [runit_defs.py](../../../runit-esp/tools/runit_defs.py), which regenerates `runit-app/generated/` from the firmware's sources at its first use (the generators of `templates/`, about a second): a renumbered command or a new one needs no edit of a script. `link.call("SYS", "TASKS").value` is a command by its names, the answer decoded by its descriptor's `returns` (a struct as a dict, rows after a lead count as a list, enums and choices by their labels); a service with a `contract_id` (PROVIDER) and the device router take `[key][dir][id u8][op u16]`. Text on the line that is no frame (the ROM, a panic, `mirror_serial`) is kept as console lines (`console_since`) and as log lines with the LOGS stream's (`logs_since`, `wait_log`). A test passes the keys without the direction byte: `frame()` adds the side the command has in `runit-app/generated/` (a command with both sides takes `dir=READ` / `dir=WRITE`); a frame stored in a record is built with `frame()` too. The Python suites test the firmware over the console; the BLE link and the app's protocol are tested by the app's own suite on the board (`runit-app/tests/hardware`, below). Run them without `-I` (they import from their own folder). Flash the current firmware first. After a flash or `esptool … hard-reset`, wait ~4 s before starting a suite. No other client of the board while a suite runs (the app over BLE, `npm run app`): its session subscribes the streams too, which changes the timing (the 1 ms PERIODIC of `vm_suite`), and a short dead-man ends its session as well.

| Script | Covers |
|---|---|
| [router_tests.py](scripts/router_tests.py) | sys (ping, urgent, dead-man, bye, stop, restart), router errors (record, route nodes, frame length), errors stream, i2c, streams, ble, devices, actions (record, upload, read, rename, list, nested run, depth, errors, survives restart), events. `--target qemu` skips what QEMU can't do. It finds out from device 0 whether the board has its onboard devices (the PCB): then the sections that create devices from an empty table (gpio, power mux, device create / remove) and the checks that need a devkit's missing input monitor are `SKIP`ped, not failed; the PCB is covered by `board_tests.py` |
| [vm_suite.py](scripts/vm_suite.py) | the VM: wire, loader, supervisor modes (stepping moves program time, block mode sends per stop, `next_block`) and STATUS, runtime writes, telemetry, retained values, every block (VM_CORE.MD "Tests", VM_BLOCKS.MD "Tests"). `--only expr,for`, `--list`, `--skip-hw`; ~4.5 min. Parts: `vm_lib.py` (program builder, telemetry reader), `vm_t_core.py`, `vm_t_blocks.py`, `vm_t_runtime.py`, `vm_t_hw.py` |
| [board_tests.py](scripts/board_tests.py) | the runIT PCB's onboard chips, a servo and a DC motor (on DRV8962 #1 channel 0: ramps, dead zone, through stop on reversing, stop, brake, settings, safe state, one way; the motor supply off, nothing turns); `--energise` switches the muxes and rails on with nothing connected |
| [runit-app/tests/hardware](../../../runit-app/tests/hardware) (`npm run test:hw` in `runit-app/`) | the app's TypeScript backend itself against the PCB over BLE (bleak behind `bleak_bridge.py`): link, services, errors and what they point at (blocks, variables, devices, pins), dead-man and safe state, program and telemetry, records and the stored project. Suites and what they change: [BACKEND.md](../../../runit-app/src/backend/BACKEND.md) "Tests". `HW_NAME`, `HW_ADDRESS`. `npm run test:browser` runs the app's `WebBluetoothPlatform` in Chrome / Edge against the board (the chooser answered through the DevTools protocol), including reloading the tab |
| [router_send.py](scripts/router_send.py) | single requests by hand over a client session: `python router_send.py --port COMx "SYS TASKS" "u SYS PING" "LOG ERRORS 00" "26 00 09"` (by the descriptors' module and command names, a payload in hex after them, or `[key][dir][op…]` + args all in hex; `u ` = urgent); prints the answer decoded by its descriptor (an error as its record) and the PUSH frames and log lines meanwhile (`--wait` seconds); `--list` prints every module's commands and sides |
| [board_diag.py](scripts/board_diag.py) | a board's state at a glance: `python board_diag.py --port COMx [MODULE …]` prints the hello (board id, boot, build), the kept error records (LOG ERRORS) and every read without arguments the descriptors name (tasks and their free stack, providers, sessions, Wi-Fi, MQTT, power, VM, …), each decoded, rows as a table; a module not started answers with its error record |
| [serial_capture.py](scripts/serial_capture.py), [usb_capture.py](scripts/usb_capture.py) | boot log / serial capture (§2a): the text on the line as it is, each frame as one `<kind src module …>` line (a CONTROL with its op, a LOG push as text, an ERRORS push as its record); they open no session, so after the boot the log lines reach them only as text with `mirror_serial` on (LOG CONFIG): the logs of a running board come with `router_send.py` or `board_diag.py`; `usb_capture.py` resets, reopens the re-enumerated native USB port, reads N s |

**`vm_suite.py`** drives GPIO 12 of device 0 (`VM_SUITE_PIN` changes it) and only reads the INA3221; it never starts a motor, servo or regulator block, and clears the retained values it made. Most tests step the VM one pass at a time (scan mode, ONCE) and read the result from the telemetry of that pass, so they don't depend on timing; the time blocks use wide margins and watch only objects that change rarely (an object that changes every pass floods the link).

**One build for every board.** `sdkconfig.esp32s3` is for 8 MB of flash, so the same image runs on an N8R8 and an N16R8 (the PCB, a devkit): `idf.py -p <PORT> flash`. A devkit in the app is a board profile (`runit-app/profiles/esp32s3-devkit.runit-board.json`) chosen in its Board profile tab.

**Two boards on a cable.** Both run the same build. The link is a UART device (`device_esp32s3_uart`, FRAMED) bridged by `provider_uart`, with a session attached over it: all of it frames of the board's record (SYS_BOARD.MD, SYS_SESSION.MD). The root flashing the child and OTA through the root are not moved into the rework yet. Not run on hardware yet; `tree_tests.py` and `remote_tests.py` belong to the former session and do not run.

**QEMU:** the project has no `sdkconfig.qemu.defaults` now, so there is no QEMU build; `scripts/qemu_skip_adc_cal.gdb` is left from one.

**Opening the port resets a USB-Serial-JTAG board** (pyserial toggles DTR / RTS), so the first command of a run reaches a board that is booting. `router_link.py` sends its HELLO again every 0.5 s until the board answers, and takes a board's HELLO with a new `boot_id` as a restart (it says hello again: a new session). A frame starts with a 0x00 too, so text before it never spoils it. The boot's own log lines come before the session opens: a suite sees the board up by its session (`wait_boot`), not by `runIT up`.

Test pins on the devkit: GPIO 4–7 and 1 (ADC); nothing wired. Keep reads back-to-back when sampling a toggling pin: a ~200 ms spacing equals a 100 ms toggle's cycle and aliases.

**Unit tests:** there is no firmware unit-test target; the suites above are the regression net.
