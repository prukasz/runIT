# sys_tcp

Spec: `SYS_TCP.MD` (this folder). Decisions: `DECISIONS.md`.

- Every change in this folder is followed by an edit of `SYS_TCP.MD` and `DECISIONS.md`, if they need it.
- Sockets only: no Wi-Fi (sys_wifi joins the network), no protocol above TCP (that is its user's: the MQTT link).
- A socket is its user's (`sys_tcp_t` in the user's state): no table of sockets here, no lock, no task.
- The error tags are wire format (`MODULE_ID_TCP`); `errors/errors_sys_tcp.json` follows every change.
