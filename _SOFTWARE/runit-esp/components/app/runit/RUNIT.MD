# runit — the composition

Component `runit-esp/components/app/runit/`. The last layer: it knows every module and starts them in their order. No module depends on it; `main` calls `runit_start()` and nothing else. Rule of the layers: what two modules of a layer must do for each other, and neither may know the other, is done here.

## Files

| File | Role |
|---|---|
| `runit.h` / `runit.c` | `runit_start()`: the boot order (below) and the error sink |
| `connectivity/runit_connectivity.h` | `runit_data_matrix_setup()` |
| `connectivity/data_matrix_setup.c` | The board's data: its stream, providers, roles and routes as tables and the one pass over them |
| `runit_ids.h` | The ids of the board's own devices and providers (`RUNIT_DEV_*`, `RUNIT_PROVIDER_*`) |

## Boot order

`nvs_store_init` of both partitions (`nvs` and the project's, `CONFIG_SYS_ACTIONS_PARTITION`; their errors, `ERR_NVS_ERASED` among them, are reported once the error sink is set, so the log keeps them), `board_id_init`, `sys_actions_init`, `sys_board_init`, `router_init`, `sys_log_init`, `vm_init` (the modules' ports before the links to them; the VM's `VM_STREAM`), `vm_screen_adapter_init` (its VM hooks, the boards reached), `runit_data_matrix_setup` (the providers, the sessions and their links, BLE), the error sink, the ESP32-S3's GPIO (`0x00`, system), `sys_board_boot`, `sys_board_boot_project`, then a log line of the RAM left (`started: internal heap … B free (largest block … B), PSRAM … B free`). A step that fails is reported (`err_report`) and the next one runs.

- Wi-Fi and the MQTT link take no driver, task or buffer at boot (`sys_wifi_init`, `sys_mqtt_link_init` in `runit_data_matrix_setup` only set them up): the first connect makes them, from a boot record or the app, and each logs what it took (SYS_WIFI.MD; sys_mqtt `DECISIONS.md`).

- The console is a provider before the GPIO device, so ESP-IDF reserves its pins first (`PROVIDER_CONSOLE.MD`).
- The board's profile comes last, after every device of the board's own: its frames name the GPIO's pins.

## The board's data (`connectivity/data_matrix_setup.c`)

- **Ports**: the modules register their own ports of the data matrix before the setup links them: `router_init` (`ROUTER`) and `sys_log_init` (`LOGS`, `ERRORS`) in the boot order, `sys_watch` (`WATCH`), `sys_device_remote` (`REMOTE`) and `sys_event_stream` (`EVENTS`) in a constructor before `app_main`; the setup only links them.
- **Ways**: the setup makes the runIT BLE service (`0xFFE0`, `sys_ble_service_create`) and, after the providers, locks it; the characteristics join it. The providers (`k_providers`, ids and UUIDs in `runit_ids.h`): the console; `runit-session`, the runIT BLE session (one CREATE of `provider_ble`: the one characteristic `0xFFE1`, written and notified, framed, named `runit`; the cfg is `provider_ble.h`); `runit-logs` (`0xFFE3`, raw, named `logs`), `runit-telemetry` (`0xFFE4`, raw, named `telemetry`) and `runit-bridge` (`0xFFE2`, framed, named `bridge`, no session and no link: "The bridge" below), all in the same service. A board's session at run time (ATTACH with the slave or master flag, SYS_SESSION.MD) gets the rows of `k_slave_subs` (the slave's commands, errors, events, entries and remote frames come in) or `k_master_subs` (this board's errors, events and entries go up to its master; its commands and remote frames come in), given to `sys_session_set_boards` first. Two sessions (`k_sessions`, each with the dead-man's default `CONFIG_SYS_SYSTEM_DEADMAN_DEFAULT_MS`, with the safety flag when it is not 0; the BLE pair, with no default, has `BLE_SILENCE_MS` with no safety: "The app's BLE link" below), each sub-port linked its ways (IN: the sub-port to its module's port, what the peer sends; OUT: the module's port to the sub-port, what the peer hears): the BLE pair (`k_ble_subs`) shows the commands (`ROUTER`, IN), the errors and the events (IN and OUT) the remote devices' frames (`REMOTE`, IN: what goes out goes to the sub-port by name) and the VM's telemetry (`VM`, OUT); the console (`k_console_subs`) shows everything: the commands, the errors, the events, the watches' entries (`WATCH`, IN and OUT), the log lines (`LOGS`, OUT) the remote devices' frames (`REMOTE`, IN) and the VM's telemetry (`VM`, OUT). Without a session, `LOGS` is linked to `runit-logs` (the lines as text) and `WATCH` to `runit-telemetry` (the watches' entries as they are), so whoever is connected gets them. The router's answers go back to the port a command came from by name. `sys_ble_start` comes last, once the characteristics are in the service.
- **MQTT**: the same four ways over the broker, `provider_mqtt` providers (PROVIDER_MQTT.MD) made at boot (`mqtt_topics`: their topics hold the board's Bluetooth address, `{mac}` below, 12 lower-case hex digits): the session (framed) listens on `runit/session/{mac}/+` and answers each frame on the sub-topic it came on, so every app has a topic of its own (the app picks a random last level for each connection, SYS_MQTT DESIGN.md); logs `runit/logs/{mac}`, telemetry `runit/telemetry/{mac}`, the bridge (framed) `runit/bridge/{mac}`; the formats are `RUNIT_MQTT_TOPIC_*` (`runit_ids.h`). The client's id is the board's name (`board_name`, BOARD_ID.MD); the broker, its login and the Wi-Fi are set by the app (the MQTT and WIFI commands) and kept in the project, not here; the link stays off at boot until MQTT CONNECT (the app's Enabled switch, or the boot record `SYS_ACTIONS_ID_MQTT`), so a board wanting Wi-Fi alone never tries a broker; a built-in network (`CONFIG_SYS_WIFI_DEFAULT_SSID`) is configured and joined at boot (SYS_WIFI.MD).
- **Other ways** are made at run time, not here. A UART to a slave, several of any: each is the board's record's frames (the device `CREATE` if it has one, the provider `CREATE`, the session's `ATTACH`, then the data matrix's `CONNECT`s of its sub-ports), by the board and how it is wired (`SYS_BOARD.MD`). The console and BLE are the only ways every board has, so a board with an empty record can be reached.

The console, BLE and GPIO are made as system devices and providers, by `sys_device_create_system` and `sys_data_provider_create_system`: they build the frame, the flag says they can't be removed.

## The bridge

The BLE characteristic `runit-bridge` is a way **through** the board: it has no session and the board links it to nothing. The app links it both ways with a way to another board (a framed UART's provider: a tunnel, DATA_MATRIX.MD) and opens a session of its own with that board over it, beside its session with this one: the frames pass whole, this board reads none of them. The UART, the two links and their end are the app's (made at run time, gone with a restart). The other board needs nothing: the frames come to whatever session it has on that line (its console: UART0, its RX and TX pins). A board's USB-UART bridge drives that RX pin too: with it powered, the other board hears nothing from this one.

## The app's BLE link

A PC's Bluetooth keeps a BLE link up for many seconds after the app on it is gone (closed or killed), and while it lasts the board does not advertise: the app started again can't find it. So the board ends the link itself as soon as it knows the app is gone (`on_app_gone` in `data_matrix_setup.c`, on the SYS lane, after BYE's answer):

- the app says goodbye (`SYS BYE`: `SESSION_EV_LEFT` of the BLE pair's provider) → `sys_ble_disconnect`;
- the app went silent: the BLE pair's session has a dead-man of `BLE_SILENCE_MS` (5 s) with no safety flag when `CONFIG_SYS_SYSTEM_DEADMAN_DEFAULT_MS` is 0 (only to notice a client that is gone: the app sends its PING at a third of it; a client's own DEADMAN replaces it for its session), and its end by that silence (`SESSION_EV_GONE`, `silent` 1) → `sys_ble_disconnect`.

The PC may also connect again on its own for the app that is gone, and write nothing: `sys_ble` drops such a connection (SYS_BLE.MD "Connection").

## The error sink

Every reported chain goes to `error_sink`: `sys_device_policy_handle` answers it; `sys_log_report` keeps it and sends it on `ERRORS`; `sys_device_remote_on_error` queues it for the subscribers of the device it names. A policy response is logged, reported the same way and freed.
