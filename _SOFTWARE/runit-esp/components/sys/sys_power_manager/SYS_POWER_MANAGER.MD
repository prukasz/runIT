# sys_power_manager — power budget, source, battery, responses

Component `components/sys/sys_power_manager/`. It watches one board input, the power source behind it, and the regulator rails fed from it. It keeps the rails within the source's budget, asks the USB-PD charger for the voltage set, estimates the battery charge, and answers power faults with a response matrix. What the board has (rails, monitors, source pins, the sink) is fixed in the board config; what the user chooses is set remotely. The contracts it uses (POWER_MONITOR, POWER_VREG) are `sys_power_contract`'s (SYS_POWER_CONTRACT.MD).

| File | Contents |
|---|---|
| `sys_power_manager.h` | Enums, manager events (`PWRM_EV_*`), board description, settings and status structs, API |
| `errors/sys_power_manager_errors.h` | `ERR_SYS_POWER_MANAGER_MAP`, the module's error tags (included by `sys_power_manager.h`) |
| `errors/errors_power_manager.json` | The error messages |
| `sys_power_manager.c` | Periodic `board_timer` tick, budget, the POWER_VREG interceptor, source, battery, response matrix, settings. `WHOLE_ARCHIVE` (error tag registration) |
| `router/sys_power_manager_router.c/.h` | Remote interface, root key `MODULE_ID_PWRM` (also its error module and the module of its events). The header publishes every op (`SYS_PWRM_OP_*`, with its sides); the frames are the settings structs of `sys_power_manager.h` |
| `router/contract_power_manager.json` | The router's descriptor (`templates/`) |
| `Kconfig.runit` | Period (1 s), rails (4), budget step (250 mW), input warning (90 %), battery hysteresis (3 %) |
| `AGENTS.md` | Rules for changing this folder |

## Board description (`sys_power_board_t`)

From the project that turns it on (the app's Power tab; the values are the board's profile's, SYS_BOARD.MD), stored as the record `SYS_ACTIONS_ID_POWER_LAYOUT` and run before its settings: LAYOUT gives the limits, the input, the sink and the source pins, RAIL adds a rail. **The manager starts lazily:** it is stopped (no timer, no interceptor, no listeners) until the first LAYOUT starts it (on `board_timer`), and STOP stops it again; while it is stopped every other command answers `ERR_PWRM_NOT_READY`, so a board whose project has no power manager runs none. Nothing in `app/runit` starts it. The values below are the PCB's. Each power element is tied to its measurement here: a rail to its regulator and monitor channel, the board input to its monitor channel. The rails' own limits (voltage, current) are set by the user on the regulator itself (POWER_VREG frames, through the interceptor below).

| Field | Value | Meaning |
|---|---|---|
| `max_mV` / `max_mA` | 20 V / 5.5 A | Hardware trip of the input; the caps of the budget |
| `reserve_mW` | 3667 | Always taken by fixed loads (the 3.3 V buck) |
| `unknown_source_mA` | 1000 | Current assumed while the source's limit is unknown |
| `vreg_efficiency_pct` | 90 | Rail input power = output power × 100 / efficiency |
| `input` | INA3221 (id 12), channel 1 | Measures the board input |
| `consumers` | TPS55289 rail A (id 10, monitor channel 2), rail B (id 11, monitor channel 0) | The budgeted rails |
| `min_mA` | `TPS55289_MIN_CURRENT_MA` | The lowest limit a rail can be programmed to |
| `usb_pd` | AP33772S (id 13) | The USB-PD sink |
| `source_pins` | TCA6424A pins 3 (VUSB_OK) and 4 (VEXT_OK); devkit none | The eFuse power-good outputs; none: CONFIG says the source |
| `responses` | the defaults (below) | A rail takes the board's row when it is added |

The board's devices are created at boot and can't be removed (`ERR_DEV_SYSTEM`, SYS_DEVICE.MD), so a rail never disappears. The manager starts before them: a monitor is skipped until it answers once, a rail counts as off until it exists, and one whose creation failed stays off.

## Settings (records, SYS_ACTIONS.MD)

A write applies a setting at once and stores nothing. After a reset the manager starts from the defaults below. The app keeps each setting as a record that holds its write frame, `[MODULE_ID_PWRM][CMD_DIR_WRITE][op][args]`. Nothing replays by itself: the project runs the records when it starts.

| Record ID | Frame | Contents |
|---|---|---|
| `0x01000002` | CONFIG `sys_power_manager_cfg_t`, 4 B | `enabled` (0 / 1), `strict` (0 / 1), `soft_margin_pct` (0..100), `source` (`sys_power_source_e`: the source on a board without source pins, ignored with them) |
| `0x01000003` | PSU `sys_power_psu_t`, 8 B | `max_mV`, `max_mA` of an external supply; 0 / 0 removes it |
| `0x01000004` | BATTERY `sys_power_battery_t`, 4 B | `chemistry` (NONE / LIPO), `cells` (2 .. max_mV / 4200: the board does not run from one cell), `low_pct` (2..100), `critical_pct` (1..low − 1) |
| `0x01000005` | MATRIX, `sys_power_response_row_t[1 + rails]` | The response matrix (below) |
| `0x01000008` | PD `sys_power_pd_t`, 5 B | `mode` (`sys_power_pd_mode_e`: OFF, MAX, VOLTAGE), `voltage_mV` (VOLTAGE: 1 .. `max_mV`) |

Out of range: `ERR_PWRM_BAD_ARG {value, min, max}`. A change applies at once: the task is woken and recomputes the budget.

Defaults: enabled, strict, soft margin 20 %, source UNKNOWN, PD OFF (nothing asked until it is set), no PSU, no battery.

### Modes

| `enabled` | `strict` | Behaviour |
|---|---|---|
| 1 | 1 | **Strict**: the rails are held to the **budget** |
| 1 | 0 | **Soft**: held to **budget × (100 + soft_margin_pct) / 100**. The input's hardware alerts move up with it |
| 0 | – | **Measurement only**: input, source, battery and the status keep working, and the manager's own events are still published. No budget check. Automatic rails get `max_mA`. No input alerts are programmed. Every response is NOTIFY |

The interceptor keeps tracking the rails while the manager is disabled, so turning it back on starts from their real state.

### Source

The source is one of UNKNOWN, USB, PSU or BATTERY. Its current limit caps the budget.

- **The eFuse pins** (`source_pins`): the external input wins when it is live. The eFuse only says the input is live, so a configured battery (BATTERY) makes it BATTERY, else PSU. Otherwise USB-C live → USB. Neither live, or the pins cannot be read (the expander not created yet) → UNKNOWN. CONFIG's `source` is ignored.
- **No source pins** (the devkit): the source is CONFIG's `source` (default UNKNOWN).

Source current: PSU → its entered `max_mA`, or the board's `max_mA` when none is entered (the board's eFuse limits an external supply; enter the real limit with PSU). BATTERY → the board's `max_mA`. USB → the current of the USB-PD profile in use ("USB-PD request"), or `unknown_source_mA` while the sink is not created or offers nothing. UNKNOWN → `unknown_source_mA`. A change publishes `SOURCE_CHANGED`.

## Budget and rails

Every tick (`CONFIG_SYS_POWER_MANAGER_PERIOD_MS`, and at once after a setting):

- **Input over-voltage**: an input above `max_mV` + 500 mV (a source at the board's limit reads a step of the monitor over it) publishes `INPUT_OVP` once and takes its response; it is armed again when the input is back at or under that.
- **Budget** = measured input mV × source mA, both capped by the board. A board with no input monitor (the devkit) cannot measure the voltage: it uses the board's `max_mV` (its USB port's 5 V).
- **Limit** = the budget (strict), or the budget with the margin (soft).
- The input monitor's critical alert is set at the limit's current, and its warning at `CONFIG_SYS_POWER_MANAGER_INPUT_WARNING_PCT` of it.
- When the budget moves by at least `CONFIG_SYS_POWER_MANAGER_BUDGET_STEP_MW`, or a setting changed, the automatic rails are rebalanced.
- If the reserve and the fixed rails no longer fit, or an automatic rail's share is 0, the manager reports `ERR_PWRM_BELOW_ALLOCATION {allocated_mW, limit_mW}` and publishes `BUDGET_EXCEEDED`. The state stays latched until it fits again.

**The interceptor.** The manager is the POWER_VREG interceptor (`sys_device_set_interceptor`, SYS_DEVICE.MD "Interceptor"). Every ENABLE, VOLTAGE and CURRENT write of a budgeted rail goes through its first stage (`vreg_take`) before the device does, remote commands included: it checks and takes the budget, lowers the other automatic rails, and the registry then runs the rail's own op. The second stage (`vreg_settle`) is told how the op ended; a failure gives back what was taken (the rail as it was, the shares again).

- A rail's input power = mV × mA × 100 / efficiency.
- **Fixed rail** (CURRENT > 0): must fit `limit − reserve − the other fixed rails`. Otherwise `ERR_PWRM_BUDGET_EXCEEDED {id, requested_mW, available_mW}`, wrapped in `ERR_DEV_ID` and `ERR_DEV_OP` by the registry, so the device's error policy sees it.
- **Automatic rail** (CURRENT 0, the default): the rails without a user limit split what is left, equally, each capped at `max_mA`. A share below the regulator's `min_mA` refuses the change (`ERR_PWRM_BUDGET_EXCEEDED`, requested = the rail at `min_mA`) and rolls it back. An automatic rail cannot be turned on when nothing is left.
- Order: when a rail grows, the other automatic rails are lowered first. A hardware failure rolls the rail's state back.
- VOLTAGE above `max_mV` or CURRENT above `max_mA`: `ERR_DEV_RANGE`, never clamped. The device checks its own range after that.
- CURRENT 0 (back to the automatic share) reaches the device as the share the rail now has (the board's `max_mA` when none is programmed yet).
- A rail that is not created: the budget is checked first, then the registry answers `ERR_DEV_NOT_FOUND` and the second stage gives the budget back. A suspended or missing rail is skipped by the rebalance.
- Two writes to the same rail at once give back only the field their op changed; the next rebalance puts the shares right.

**A device's RESET** leaves it at its create state, and no interceptor sees it (it is the device contract's op), so the manager listens to the registry's `RESET`, **inline**: the state is right before any write that comes after the reset's call. A rail is forgotten (off, no voltage, automatic current, as a rail just added) and the automatic rails are rebalanced at once. The input monitor has lost its alerts: the task is woken and programs them again. A sweep's `RESET` (source `SYS_DEVICE_ID_NONE`) is every rail's and the input's.

## Battery

LiPo per-cell curve (4.20 V = 100 %, 3.84 V = 50 %, 3.27 V = 0 %; 21 points, linear between them). The estimate uses the measured input voltage, and only while the source is BATTERY. `BATTERY_LOW` and `BATTERY_CRITICAL` are published once at or below their threshold, and re-armed `CONFIG_SYS_POWER_MANAGER_BATTERY_HYSTERESIS_PCT` above it.

## Events and the response matrix

The manager's own events (`MODULE_ID_PWRM`, **source `SYS_DEVICE_ID_NONE`**, channel `0`, all `SYS_EVENT_NOTIFY`):

| Event | Value | Kind |
|---|---|---|
| `SOURCE_CHANGED` | `u8 source` (the new source) | SOURCE_CHANGED |
| `BATTERY_LOW` | `u8 pct` | BATTERY_LOW |
| `BATTERY_CRITICAL` | `u8 pct` | BATTERY_CRITICAL |
| `BUDGET_EXCEEDED` | `i32 limit_mW` | BUDGET_EXCEEDED |
| `INPUT_OVP` | `i32 mV` (input mV) | OVP |
| `PD_FIXED` | `i32 mV` (the voltage in use) | – (information: no response) |

The manager also listens (queued) to the `VREG` and `PMON` events and maps them to a kind:

| Device event | Kind |
|---|---|
| VREG `OVP` | OVP |
| VREG `UVP` | UVP |
| VREG `OCP` | OCP_CRITICAL |
| VREG `SCP` | SPC |
| VREG `OTP` | OTP |
| monitor `OCP_WARNING` / `OCP_CRITICAL` | OCP_WARNING / OCP_CRITICAL |

A rail's own events, and the alerts of its monitor channel, get **that rail's row** of the matrix and act on that rail. The input channel's alerts, the USB-PD sink's faults (`usb_pd`: the board's supply) and the manager's own events get the **board row** and act on every rail. A `VREG` or `PMON` event of any other device is not the manager's: no response. Each fault is also reported as `ERR_PWRM_FAULT {source, channel, kind, response, value}` (MEDIUM), so it reaches the errors stream with the response taken.

| Response | Rail | Board |
|---|---|---|
| `0` NOTIFY | event only | event only |
| `1` DISABLE | SUSPEND that rail | SUSPEND every rail |
| `2` RESET | RESET that rail | RESET every rail |
| `3` SAFE_STATE | the board's safe state, `sys_system_enter_safe_state(SYS_SAFE_POWER, the rail's regulator)` (SYS_SYSTEM.MD: SAFE stops the VM, then every device is suspended) | the same, device `SYS_DEVICE_ID_NONE` |

Kinds (the matrix index, also on the wire): 1 OVP, 2 UVP, 3 SPC, 4 OCP warning, 5 OCP critical, 6 OTP, 7 battery low, 8 battery critical, 9 budget exceeded, 10 source changed. UVP and OTP come from a regulator's events (the AP33772S publishes them). OVP, UVP, SPC, OTP and the two OCP kinds can reach a rail's row. The other kinds are board events.

Defaults (`k_default_responses`, every rail the same): OVP, SPC and budget exceeded → DISABLE; OTP and battery critical → SAFE_STATE; the rest NOTIFY. OCP critical stays NOTIFY: a TPS55289 at its OCP limit holds its current by itself.

**Per target.** One row for the board and one per rail, so rail A can keep running in its limit while rail B is cut. MATRIX reads the rows with their targets (`SYS_POWER_TARGET_BOARD` = `SYS_DEVICE_ID_NONE`, else the rail's device ID; the board first, then the rails in the board config's order) and writes rows in the same form: matched by target, in any order, a target left out keeps its row. Every row is checked before anything changes. The change applies at once. The app saves it as the record `SYS_ACTIONS_ID_POWER_RESPONSES`. How the chip protects itself (OCP delay, hiccup, which faults it reports) is the device's own setting.

## USB-PD request

PD says what to ask the charger for. Every tick on a USB source the manager reads the sink's offers (`OPTIONS`), picks one and, when it differs from the last request, sends it (the `SETTINGS` write). A sent request is checked against the measured input (with an input monitor): when the input is still off by more than a tenth of it (half a volt at least) two seconds after it was sent (`PD_SETTLE_MS`), it is sent again, at each tick until the input gets there (a charger that took none, a sink back on another profile after the ESP restarted). PD is OFF until it is set, so a start (LAYOUT) asks nothing: the project's start records bring the PD setting right after it (the app always writes one while the project runs the manager on a board with a sink), and the charger is never asked for another profile before the project's. A new charger is asked again: the sink's `PD_EV_OPTIONS_CHANGED` drops the last request and wakes the task, so the profile is asked at once, also when the new offer reads like the old one (a sink with no INT pin: only a different offer is noticed, at the next tick).

| `mode` | Voltage asked |
|---|---|
| `0` OFF (default) | nothing is asked: the sink keeps the profile it has (the charger's 5 V after power-up) |
| `1` MAX | the highest voltage offered |
| `2` VOLTAGE | `voltage_mV` |

- The voltage is capped by the board's `max_mV`. A range profile (PPS, then AVS) that holds it gives the voltage itself; otherwise the highest fixed profile at or below it is taken, the same choice the sink makes.
- The current is the most the chosen profile offers, capped by `max_mA`. It is also the USB source's current for the budget.
- VOLTAGE answered by a lower fixed profile publishes `PD_FIXED` (value: the voltage in use), once per request (not again when it is sent again).
- STATUS shows the profile asked: `pd_mV`, `pd_mA`, `pd_type` (0 fixed, 1 PPS, 2 AVS, 0xFF none).
- A refused request is reported once (the sink's error), not every tick.

## Remote (root key `MODULE_ID_PWRM`)

Requests are `[MODULE_ID_PWRM][dir][op][args]` (`dir` 0 read, 1 write; ROUTER.MD). An RW op reads with no arguments and answers what its write takes; the write answers nothing. So the app reads every setting when it connects and shows the board's values.

| Op | Side | Write args / read answer |
|---|---|---|
| `0x01` CONFIG | RW | `sys_power_manager_cfg_t` (4 B) |
| `0x03` PSU | RW | `sys_power_psu_t` (8 B): `u32 max_mV, u32 max_mA` |
| `0x04` BATTERY | RW | `sys_power_battery_t` (4 B): `u8 chemistry, u8 cells, u8 low_pct, u8 critical_pct` |
| `0x07` STATUS | R | → `sys_power_status_t` (40 B): `u8 source, i32 input_mV, i32 input_mA, u32 source_mV, u32 source_mA, u32 budget_mW, u32 limit_mW, u32 allocated_mW, u8 battery_pct` (0xFF = unknown), `u8 flags` (1 enabled, 2 strict, 4 over budget, 8 input seen), `u32 pd_mV, u32 pd_mA, u8 pd_type` |
| `0x08` PD | RW | `sys_power_pd_t` (5 B): `u8 mode, u32 voltage_mV` |
| `0x02` LAYOUT | W | `sys_power_layout_t`, 24 B: the board's limits, input monitor, USB-PD sink and source pins (`0xFF`: none). Refused (`ERR_PWRM_BAD_ARG`) once a rail is added |
| `0x05` RAIL | W | `sys_power_rail_t`, 7 B: `u8 vreg, u8 monitor_device, u8 monitor_channel, u32 min_mA`. A rail stays until the board restarts |
| `0x09` MATRIX | RW | `sys_power_response_row_t[]`, no header: per row `u8 target` (0xFF the board, else the rail's device ID), `u8[11]` by kind. The read answers `1 + rails` rows; the write takes up to that many (a length that is not whole rows, or more rows: `ERR_CMD_BAD_LEN`; a target that is neither the board nor a rail: `ERR_PWRM_NOT_RAIL`; nothing changes) |

## Errors (`MODULE_ID_PWRM`)

| Error | Severity | Fields | Meaning |
|---|---|---|---|
| `ERR_PWRM_NOT_READY` | HIGH | – | The manager is stopped: before the first LAYOUT, or after STOP |
| `ERR_PWRM_BUDGET_EXCEEDED` | MEDIUM | `id, requested_mW, available_mW` | A rail change that does not fit |
| `ERR_PWRM_BELOW_ALLOCATION` | MEDIUM | `allocated_mW, limit_mW` | The budget shrank under what is committed |
| `ERR_PWRM_FAULT` | MEDIUM | `source, channel, kind, response, value` | A hardware fault and the response taken |
| `ERR_PWRM_BAD_ARG` | HIGH | `value, min, max` | A setting out of range |
| `ERR_PWRM_NOT_RAIL` | HIGH | `id` | A matrix row whose target is neither the board nor a rail of it |

Besides these, the device errors it passes on: `ERR_DEV_RANGE`, `ERR_DEV_SUSPENDED`, `ERR_DEV_NOT_FOUND`.

## Limits

- `CONFIG_SYS_POWER_MANAGER_MAX_CONSUMERS`: the budgeted rails.
- The module has not been run on the PCB, which needs the INA3221 and the TPS55289 rails.
- The hardware test is `router_tests.py` `test_power` (config, settings, source, status, responses). It is not run on the board yet.

## Tests

Host tests in `host/` (`python test_host/run.py sys_power_manager` from `runit-esp/`, `HOST_TESTS.MD`; among them a rail's and a sweep's `RESET`, the input's alerts after its monitor's, the sink's new offers, a USB-PD request the input missed sent again, nothing asked until the PD setting, the events of a device that is not the board's), with the real `sys_io_contract`, `sys_power_contract`, `sys_device` and `router` and mock rails: stopped until a layout, AUTO start and stop; a rail added at run time, a taken one refused, an auto rail removed with its device; the three budget modes and the POWER_VREG interceptor's clamp; a voltage clamped below a rail's `min_mA`, auto rails splitting the pool; the source (USB-PD, the LiPo curve); one fault event and the response matrix; the efficiency rebalance, the return to AUTO and a settle's rollback; the input's OVP, the budget shrinking, the battery's hysteresis.
