# sys_tcp

TCP client sockets over lwIP, on the network the board joins (sys_wifi, SYS_WIFI.MD). A socket is a `sys_tcp_t` held by the module that talks over it, in its own state, used by one task with no lock: the MQTT link's is its connection to the broker (sys_mqtt). API: `sys_tcp.h`; errors: `errors/sys_tcp_errors.h` (`MODULE_ID_TCP`). No router: nothing of it is on the wire.

## A socket

- `SYS_TCP_CLOSED` starts it closed (a zeroed `sys_tcp_t` is not closed).
- `sys_tcp_open(sock, host, port, timeout_ms)` closes it if open, resolves `host` (a name or an IPv4 address, IPv4 only) and connects, waiting up to `timeout_ms` for the handshake (a non-blocking connect and a wait). The socket is then blocking, with no Nagle delay, TCP keep-alive on, and a send timeout, so a stalled peer cannot hold the sending task forever.
- `sys_tcp_send` sends all the bytes or fails: it gives `len` or -errno.
- `sys_tcp_receive` never waits: it gives the count, 0 when nothing has come, or -errno.
- `sys_tcp_close` closes it; closing a closed socket does nothing.

Send and receive give -ENOTCONN on a closed socket and -ECONNRESET when the peer closed: they answer with an errno, not an error chain, because they run in a loop of their user (the MQTT client's transport) and their user decides what a failure is. Wi-Fi's state is not checked here: a socket over a network that is gone fails with its errno.

## Errors

| Tag | When |
|---|---|
| `ERR_TCP_BAD_ARG` | No socket or no host |
| `ERR_TCP_RESOLVE` | The host name not resolved |
| `ERR_TCP_CONNECT` | The connect refused or failed (`err_no`) |
| `ERR_TCP_TIMEOUT` | The host did not answer within `timeout_ms` |

Messages: `errors/errors_sys_tcp.json`.

## Tests

No host tests: the component is lwIP's sockets and nothing else, and the host has no lwIP. It is exercised on the board through the MQTT link.
