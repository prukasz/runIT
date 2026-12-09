---
name: runit-esp
description: Firmware skill for runIT-ESP32 (ESP-IDF v6.1, FreeRTOS, ESP32-S3) — contracts, devices (class, create frame, operations), sys_* modules, error chain, BLE, streams and VM. Load for any work under runit-esp/ (the firmware), and for building, configuring (Kconfig) or flashing the firmware.
---

# runIT-ESP32 — Firmware Skill

Session context and hardware: `runit-root` skill ([SKILL.md](../runit-root/SKILL.md), [HARDWARE.md](../runit-root/HARDWARE.md)).

**The component docs are the source of truth.** Every component has a `<NAME>.MD` (its API, wire format, behaviour), an `AGENTS.md` (the rules for changing it) and, once it has one, a `DECISIONS.md` (each decision with its reason, one line each) next to its code. Read them for the component you touch. This skill only holds the map, the rules that span components, and the recipes (build, tests).

**Every change updates the docs it makes stale, in the same change, without being asked:** the component's `*.MD`, `AGENTS.md` and `DECISIONS.md`, this skill (the component table, architecture.md, conventions.md, errors.md, build.md), `runit-root` (repo map, HARDWARE.md), `templates/AGENTS.md` for wire / descriptor changes, `CLAUDE.md` and `.claude/memory.md`. A new component adds its row here; a removed one removes it. Docs describe the current state only: no history, no dates of changes, no references to removed code.

## Skill files — read on demand

| File | Read when |
|---|---|
| [architecture.md](architecture.md) | How the components fit together: layers, boot, the command / stream / error / event flows, where each piece is wired |
| [conventions.md](conventions.md) | Writing or changing any firmware code: static RTOS objects (`utils.h`), constants vs Kconfig, no leftovers, validate once, naming, comments and docs |
| [errors.md](errors.md) | Raising, propagating, reporting errors; severities; adding tags |
| [build.md](build.md) | Building, the two configurations (ESP-IDF's `sdkconfig`, the components' `Kconfig.runit` and `runit.config`), flashing, serial capture, clangd, **test suites** (§6: router, VM, board, BLE) |

## Component docs

The firmware is `runit-esp/` (the ESP-IDF project built with its `build.ps1`). Paths below are under `runit-esp/components/`. Each component also holds its `AGENTS.md`.

| Layer | Component | Doc | Covers |
|---|---|---|---|
| core | `core/utils` | `utils.h`, `module_id.h`, `cmd_types.h`, `linker_set.h` | static RTOS objects (`U_*_DEFINE`), a large table in PSRAM (`U_PSRAM_BSS`), `MUST_USE`, `MSEC`, lists; the linker sets (`LINKER_SET_ITEM` / `_DEFINE` / `_FOREACH`: const entries gathered into flash by an `.lf` fragment, `.rdata$` groups on the host); one number per module (`MODULE_ID_DECLARE` in the module's `<module>_id.h`); the command's types every layer names (`cmd_req_t`, `cmd_in_t`, `cmd_out_t`) |
| core | `core/errors` | `ERRORS.MD` | the error chain (an opaque `err_h`: `err_tag`, `err_cause`, `err_data`, `err_find`), tags under the modules' numbers, severity, reporting and the sinks, the error record (`err_record`; a command's `err_record_cmd`, over `cmd_req_t` from `utils`) |
| core | `core/cmd` | `CMD.MD` | the handler type (`cmd_f`, `cmd_reply`, `ERR_CMD_*`), the direction (read / write sides, the mirror), the frame size, the op tables (`cmd_table.h`) |
| core | `core/router` | `ROUTER.MD` | the tree of module routers (`router_table.h`, `ROUTER_MODULE_REGISTER`), root keys = module numbers |
| core | `core/router_queue` | `ROUTER_QUEUE.MD` | the commands of this board in a queue: `cmd_req_t` (a command and its origin), the work and urgent tasks, answers to the callbacks |
| core | `core/timer` | `TIMER.MD` | the board's timers (`board_timer`) |
| core | `core/time` | `TIME.MD` | the board's clock (`board_time`: the system clock, "never set") |
| core | `core/crc` | `CRC.MD` | the board's CRCs: `crc32_ieee` (the ROM's on this chip), every CRC-32 of the firmware |
| core | `core/nvs_store` | `NVS_STORE.MD` | the non-volatile store: the API (`nvs_store.h`) with no type of an implementation, the interface an implementation fills (`nvs_store_iface.h`, `nvs_store_impl`), this chip's in `esp/` (`nvs_flash`); the partitions' start, the one place that erases them; a JSON file as chunks (`0x16`) |
| core | `core/board_id` | `BOARD_ID.MD` | the board's identity: its id and its name in the store (the header's `src`; the name Bluetooth advertises and the MQTT client names itself by), taken once saved, its boot id, its build; this chip's part in `esp/` |
| core | `core/data_matrix` | `DATA_MATRIX.MD` | the port (`data_matrix_port_t`: a module's, a provider's, a session's) and the switch of the ports (`MODULE_ID_DATA_MATRIX`): a port's output to the inputs of the ports linked from it (`data_matrix_send`, to one `_send_to`, to all but one `_send_except`), unchanged, synchronous; `CONNECT` / `DISCONNECT` / `LIST` |
| sys | `sys/sys_event` | `SYS_EVENT.MD` | events per module, lanes (`SYS_EVENT_LANES`: `SYS`, `DEVICE`), each a ring and a task; publish, C listeners |
| sys | `sys/sys_event_stream` | `SYS_EVENT_STREAM.MD` | the events as one port of the data matrix, `EVENTS`: the notify events and the ones a peer follows (FOLLOW, its router under `MODULE_ID_SYS_EVENT`) out, other boards' in (only passed on, never published here) |
| sys | `sys/sys_device` and `sys_device_event_contract`, `sys_device_timer`, `sys_device_router`, `sys_device_policy` | `SYS_DEVICE.MD`, `SYS_DEVICE_EVENT_CONTRACT.MD`, `SYS_DEVICE_TIMER.MD`, `SYS_DEVICE_ROUTER.MD`, `SYS_DEVICE_POLICY.MD` | the device registry (create / remove, ops, sweeps, dependencies, remote devices), a device that hears events, a device's timers, the registry's commands, the error policy |
| sys | `sys/sys_io_contract`, `sys/sys_power_contract`, `sys/sys_hbridge_contract`, `sys/sys_display_contract`, `sys/bus/sys_i2c_contract`, `sys/bus/sys_spi_contract`, `sys/bus/sys_uart_contract` | `SYS_IO_CONTRACT.MD`, `SYS_POWER_CONTRACT.MD`, `SYS_HBRIDGE_CONTRACT.MD`, `SYS_I2C_CONTRACT.MD`, `SYS_UART_CONTRACT.MD` | the contracts as u16 device ops: IO, I2C (a bus is a device), SPI (a bus is a device), DISPLAY, POWER_MONITOR / VREG / USB_PD / SUPPLY, HBRIDGE, UART (a port is a device made by CREATE) |
| sys | `sys/sys_power_manager` | `SYS_POWER_MANAGER.MD` | budget, sources, rail faults, the VREG guard as an interceptor of the registry |
| sys | `sys/sys_data_provider` | `SYS_DATA_PROVIDER.MD` | providers: the ways bytes go out and come in, by id, each a port of the data matrix; their lifecycle, one call into a driver at a time, their events |
| sys | `sys/sys_session` | `SYS_SESSION.MD` | a session is a framed provider with one peer: the hello, the dead-man, broadcast, calls with a wait, PUSH frames |
| sys | `sys/sys_watch` | `SYS_WATCH.MD` | watches: reads this board runs by a period or a change, sent out of the port `WATCH` to the session of the one who added them; the client's cache |
| sys | `sys/sys_device_remote` | `SYS_DEVICE_REMOTE.MD` | devices of other boards: the registry's remote hook, calls through the router to a board's session, reads from the watches, their events and errors through the port `REMOTE` |
| sys | `sys/wireless/sys_ble` | `SYS_BLE.MD` | the BLE peripheral: NimBLE, the run-time GATT table, the framing both ways |
| sys | `sys/sys_wifi` | `SYS_WIFI.MD` | the board's Wi-Fi station, a singleton: OFF / CONNECTING / CONNECTED, `sys_wifi_connect` returns at once and the board rejoins by itself while wanted (a `board_timer`); no socket (`sys_tcp`); router under `MODULE_ID_WIFI` (STATUS, CONFIG, CONNECT, DISCONNECT) |
| sys | `sys/sys_tcp` | `SYS_TCP.MD` | TCP client sockets over lwIP: a `sys_tcp_t` per user (the MQTT link's), open with a connect timeout, send all, receive with no wait; its connect errors (`MODULE_ID_TCP`) |
| sys | `sys/sys_system` | `SYS_SYSTEM.MD` | system commands: ping, stop, restart, clock, the tasks' free stack; the safe state (the event SAFE, then the registry's sweep), the dead-man |
| sys | `sys/sys_log` | `SYS_LOG.MD` | ESP_LOG hook, the error record history; the ports `LOGS` and `ERRORS` (this board's records out, other boards' in and passed on) |
| sys | `sys/sys_actions` | `SYS_ACTIONS.MD` | stored command lists: records under u32 IDs with classes, upload / readback / RUN / RUN_ALL |
| sys | `sys/sys_board` | `SYS_BOARD.MD` | the board's profile: the record run at boot, the JSON the app reads back |
| sys | `sys/sys_render` | `sys_render.h`, `router/sys_render_router.h` | the render adapter on LVGL 9.3 (`idf_component.yml`, `lvgl_impl/lv_conf.h` via `LV_CONF_PATH` + `LV_KCONFIG_IGNORE`, its limits, buffers and task in `Kconfig.runit` (`lv_conf.h` takes the pool's size from them), router under `MODULE_ID_RENDER`) |
| sys | `sys/sys_screen` | `SYS_SCREEN.MD` | LVGL screens and widgets made at run time on `sys_render`: objects by ID (a `u8` into a static table), a screen an object of type SCREEN with no parent, a widget one parent; the engine behind `sys_screen_driver` (`lvgl_impl/`); widgets CONTAINER, LABEL, BAR, ARC, LED, CHART, their properties (POS, SIZE, TEXT, VALUE, RANGE, a chart's POINTS, the colours of the text, the background, the border and the indicator, the font of `sys_screen_font_e`; a screen's look too) by a table, a number checked against its most; router under `MODULE_ID_SCREEN` (ADD, REMOVE, SET, SHOW) |
| devices | `devices/{soc,chips,virtual}/device_<chip>` | `device_<chip>.json`, the source's comments | one driver each, one source: ESP32-S3 GPIO, I2C, UART and SPI (`device_esp32_spi`) (soc); PCA9685, TCA6424A, TPS55289, INA3221, AP33772S, DAC53202, ADS7128, DRV8962, POWER_MUX, SPI_LCD (`device_spi_lcd`: ILI9341 and ST7789 behind the display contract) (chips); DC_MOTOR, SERVO (virtual): the descriptor and the comments at the top of the source are its doc |
| providers | `providers/provider_{uart,console,ble,mqtt}` | `PROVIDER_UART.MD`, `PROVIDER_CONSOLE.MD`, `PROVIDER_BLE.MD`, `PROVIDER_MQTT.MD` | the provider drivers (a struct with the base first, `in`, `remove`, the RX flags in their cfg; one public header: the CREATE cfg and the frames of its own ops): a UART device, the console (UART0 + USB-Serial-JTAG), BLE characteristics, MQTT topics (a channel of `sys_mqtt_link`) |
| vm | `vm/vm_core`, `vm/vm_blocks`, `vm/vm_screen_adapter` | `VM_CORE.MD`, `VM_BLOCKS.MD`, `VM_SCREEN_ADAPTER.MD` | the VM, built with the project and only partly ported: the errors (one map for the core and the blocks in `vm/errors/`, the core tags for the generic cases), the router (`MODULE_ID_VM`, its ops one table `VM_OPERATIONS`) and the events follow the rework, the telemetry goes out of the port `VM_STREAM` of the data matrix (`vm_sub.c`, linked to the app's sessions in `runit`); the device blocks (`vm_blocks/device-contract/`, `vm_blocks/device-custom-block/`) call the devices through `sys_device_call`; a data input is open (VM_CORE.MD "Open"); `vm_screen_adapter` holds which value of the program (an object, an element of an array) sets each property of a sys_screen widget; the only module that knows both: at the VM's sample hook it sends each changed value (the VM's window of a change) as sys_screen's `SET` command to the router of the screen's board (`router_inject` for this one, `sys_session_request` for another), at most one on its way per binding; its ops (`MODULE_ID_VM_SCREEN`) come with the program, after its `OPEN` (VM_SCREEN_ADAPTER.MD "Open"); the Show screen block (`vm_blocks/core/show_screen/`) shows a screen through it (`vm_screen_adapter_show`, sys_screen's `SHOW` to this board's router) |
| app | `app/runit` | `RUNIT.MD` | the composition: `runit_start` (the boot order), the data matrix's tables, the error sink, the board's profile |

**Not in the firmware yet:** touch, the project store, OTA and the flasher. The host tests' runner is `runit-esp/test_host/` (build.md §6).

Descriptors (`device_*.json`, `contract_*.json`, `block_*.json`, `errors.json`, `board.json`) live next to the code and follow `templates/*.schema.json`: [templates/AGENTS.md](../../../templates/AGENTS.md). `sh templates/sync.sh` regenerates and validates them into `runit-app/generated/`.

## Quick build

```powershell
cd C:\Users\Lukasz\Documents\runIT\_SOFTWARE\runit-esp; .\build.ps1   # .\build.ps1 reconfigure after sdkconfig.defaults or a new folder
```

A component's options are in its `Kconfig.runit` (values in `runit-esp/runit.config`, `python tools/runit_config.py menuconfig`): a change needs only a build, and rebuilds the files that include its `kconfig/<component>.h`. ESP-IDF's are in `sdkconfig.defaults`: `idf.py reconfigure` after a change. See [build.md](build.md) §3.
