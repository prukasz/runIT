# sys_wifi

Spec: `SYS_WIFI.MD` (this folder). Decisions: `DECISIONS.md`.

- Every change in this folder is followed by an edit of `SYS_WIFI.MD` and `DECISIONS.md`, if they need it.
- Wire format: `MODULE_ID_WIFI`, the op numbers (`WIFI_OPERATIONS`: STATUS, CONFIG, CONNECT, DISCONNECT, SCAN, SCAN_RESULTS), the packed frames with their `_Static_assert`s, the error tags and `sys_wifi_state_t` (a ref-enum the app reads). `contract_wifi.json`, `errors/errors_sys_wifi.json` and the app's Wi-Fi & MQTT screen (`runit-app/src/app/wifi/WifiMqttScreen.tsx`, `wifiError.ts` for the last error) follow every change.
- One station per board: no handle, no instance, no default. The API never blocks on the network: `sys_wifi_connect` returns at once and the module rejoins by itself while wanted.
- `g_wifi_lock` guards the state only: never hold it across an `esp_wifi_*` call (the event handler takes it). `g_wifi_ctl` is for configure / connect / disconnect / scan and the scan's end only.
- No join (`try_join`) while a scan runs: the scan's end joins; anything that stops the driver (`apply`) ends the scan.
- The driver's events run on the default event loop and the retry on the board timers' task (`board_timer`, never a FreeRTOS timer of its own): keep them short, no waits.
- No socket here: sockets are `sys_tcp`'s, each held by the module that talks over it (the MQTT link's).
- No other module calls `sys_wifi_connect` / `_disconnect` but the router and the boot (`app/runit`): the MQTT link waits for `sys_wifi_is_connected`.
