# sys_wifi

The board's Wi-Fi station: one per board, a singleton with no handle. It holds the network the board joins and keeps it joined while that is wanted. Sockets over it are `sys_tcp`'s (SYS_TCP.MD), each its user's (the MQTT link's). API: `sys_wifi.h`; commands: `router/sys_wifi_router.h` (`MODULE_ID_WIFI`, `contract_wifi.json`).

## States

`sys_wifi_state_t`, published to the app as a ref-enum:

| State | Meaning |
|---|---|
| `SYS_WIFI_STATE_OFF` | Not wanted: the radio is stopped |
| `SYS_WIFI_STATE_CONNECTING` | Wanted: joining the network, or waiting for its IPv4 address |
| `SYS_WIFI_STATE_CONNECTED` | Joined, with an IPv4 address |

`sys_wifi_is_connected` is the state CONNECTED. `sys_wifi_get_last_error` is the reason the network was last lost (`wifi_err_reason_t`, from the driver's disconnect event) or the driver's error when it refused to join; 0 once joined. The station's own leave, when it is stopped, is not recorded. The app reads it as text: a reason by ESP-IDF's description (`wifi_reasons` of errors.json, from `esp_wifi_types_generic.h`) with what to check for the common ones, a driver's error by its `esp_err_t` name (`runit-app/src/app/wifi/wifiError.ts`).

## Wanted, not waited for

- The driver is made at its first use, not at boot: the first connect or scan starts lwIP, the default event loop, the station's interface and esp_wifi (its buffers and tasks), and logs how much of the internal heap that took (`driver started: internal heap … -> … B free`). It is kept to the restart. Nothing of it runs at boot (the retry timer is a static `BOARD_TIMER`): a board that never uses Wi-Fi spends none of that RAM. A driver that could not be made answers the call that needed it (`ERR_WIFI_NO_MEM`, `ERR_WIFI_HW`), leaves Wi-Fi unwanted, and the next call tries again.
- `sys_wifi_connect` marks the network wanted, starts the driver and returns at once (CONNECTING). It never waits for the IP: STATUS shows when the board is CONNECTED. Calling it again while wanted changes nothing. Without a network set it answers `ERR_WIFI_BAD_STATE`.
- While wanted, the board rejoins by itself: after a drop or a refused try it tries again after `CONFIG_SYS_WIFI_RETRY_MS` (a `board_timer` run once, TIMER.MD), for as long as it is wanted.
- `sys_wifi_disconnect` marks it unwanted and stops the radio (OFF). A socket over it is its owner's to close: the MQTT link sees the state leave CONNECTED and closes its own.
- `sys_wifi_configure` sets the network (SSID 1..32 characters, password 0..64, "" = open). While wanted it joins the new network at once (the driver stopped and started again); else it is kept for the next connect.
- `sys_wifi_scan` starts a scan of the networks in range and returns at once, in any state; `sys_wifi_is_scanning` is true until it ends (STATUS `scanning`). When OFF, the radio runs for the scan only and stops at its end. While CONNECTING, the join in progress is left (a join refuses a scan, and a join started during a scan aborts it) and the retry held back; the scan's end joins again. While CONNECTED, the scan runs beside the connection. A scan already running: nothing. Changing the network or connect / disconnect during a scan ends it (the driver is stopped).
- The results (`sys_wifi_get_scan`, `sys_wifi_ap_t`): one entry per SSID with the signal of its strongest access point and whether it asks for a password, the strongest `SYS_WIFI_SCAN_MAX`, strongest first; hidden networks are left out. They stay until the next scan ends.
- Who wants it: the app (the WIFI commands, the boot record `SYS_ACTIONS_ID_WIFI` which runs CONFIG and CONNECT at boot) or a built-in network (`CONFIG_SYS_WIFI_DEFAULT_SSID`, joined at boot by `app/runit`). The MQTT link never connects or disconnects Wi-Fi: it waits for `sys_wifi_is_connected`.

## Threads and locks

- Callers of the API: the router's work task, the boot. `g_wifi_ctl` serialises configure / connect / disconnect / scan and the scan's end, which stop and start the driver.
- The default event loop runs the driver's events: SCAN_DONE reads the networks found, then stops the radio when not wanted or joins when wanted and not connected; STA_START joins when wanted; STA_DISCONNECTED moves a wanted station to CONNECTING, records the reason and starts the retry timer; GOT_IP makes it CONNECTED; LOST_IP moves CONNECTED back to CONNECTING.
- The board timers' task runs the retry: it joins again when still wanted. No join, from the retry or STA_START, while a scan runs.
- `g_wifi_lock` guards the state (network, IP, last error, state, wanted, scanning, the scan's results) and is held only to read or write it: never across a driver call.

## Commands (`MODULE_ID_WIFI`)

| Op | Sides | What |
|---|---|---|
| STATUS | R | `sys_wifi_status_t`: the state, the last error, the IPv4 address ("" when not connected), the SSID, whether a scan runs |
| CONFIG | R / W | `sys_wifi_config_t`: the SSID and the password; read gives the SSID with the password empty |
| CONNECT | W | `sys_wifi_connect`: returns at once |
| DISCONNECT | W | `sys_wifi_disconnect` |
| SCAN | W | `sys_wifi_scan`: returns at once |
| SCAN_RESULTS | R | an array of `sys_wifi_ap_t` (SSID, signal in dBm, secured), strongest first |

## Options (`Kconfig.runit`)

`CONFIG_SYS_WIFI_DEFAULT_SSID` / `_PASSWORD` (a built-in network, joined at boot; empty: none), `CONFIG_SYS_WIFI_RETRY_MS` (the rejoin period).

ESP-IDF's Wi-Fi is built for a station only (`sdkconfig.defaults`): no SoftAP or DHCP server, no Enterprise, no OWE, no SAE-PK, no IPv6 (sys_tcp is IPv4), no Wi-Fi NVS (the driver's settings are in RAM, `WIFI_STORAGE_RAM`). WPA2 and WPA3-SAE (with H2E) networks are joined.

## Errors (`MODULE_ID_WIFI`)

`ERR_WIFI_BAD_ARG` (a length out of range), `ERR_WIFI_BAD_STATE` (connect with no network set), `ERR_WIFI_NO_MEM` (the station's network interface not created at the driver's first use), `ERR_WIFI_HW` (a driver call failed: init, the driver not starting, which leaves the station unwanted, or a scan not starting), `ERR_WIFI_BUF_TOO_SMALL` (`sys_wifi_get_ip` / `_get_ssid`).
