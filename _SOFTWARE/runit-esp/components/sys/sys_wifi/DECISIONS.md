# sys_wifi — decisions

- A singleton (static state, no `self`) — the board has one station; an object with a default instance only adds a pointer to check on every call.
- Three states, OFF / CONNECTING / CONNECTED — what the app and the MQTT link act on; a separate IP flag, an ERROR state and event bits are refused as copies of the same facts (the reason of a failure is the last error).
- `sys_wifi_connect` returns at once and the module rejoins by itself while wanted (`CONFIG_SYS_WIFI_RETRY_MS`) — a connect waiting for the IP would block the router's work task longer than the app's command timeout, and a board without MQTT would never rejoin after a drop.
- Only the app (router), the boot record and the built-in network want Wi-Fi; the MQTT link waits for `sys_wifi_is_connected` — two owners calling connect would race, and the link would undo the app's DISCONNECT.
- `g_wifi_lock` guards the state only and is never held across a driver call — a socket send holding it would stall the event handler and lose its state changes; the driver calls are serialised by `g_wifi_ctl` instead.
- The driver is made at the first connect or scan and kept to the restart — a board without Wi-Fi keeps its RAM (the driver's buffers and tasks), and one made once never allocates again; freeing it at each disconnect (`esp_wifi_deinit`) was refused: the heap churns and fragments on every toggle.
- Configure while wanted stops and starts the driver — one path (`apply`) for every change of the network, rather than a disconnect / connect sequence racing the driver's events.
- No socket in sys_wifi: sockets are `sys_tcp`'s, beside it — the station only joins the network; a socket here would tie one user's transport to the radio's module.
- A scan starts and returns at once, its end read by STATUS `scanning` and its networks by SCAN_RESULTS — a blocking scan holds the router's work task for seconds; a scan event pushed to the app would be a second path for the same fact.
- A scan while joining leaves the join and holds the retry back until it ends — the driver refuses a scan during a join and aborts a scan for a join; a scan refused while CONNECTING would hide the networks exactly when the one set is not found.
- Scan results one per SSID, the strongest `SYS_WIFI_SCAN_MAX`, with only the signal and secured — what the app needs to pick a network, in one frame; every access point with its BSSID, channel and auth mode would not fit and the board joins by SSID.
- The retry is a `board_timer` run once — the board's one timer service (TIMER.MD), not a FreeRTOS timer of its own.
