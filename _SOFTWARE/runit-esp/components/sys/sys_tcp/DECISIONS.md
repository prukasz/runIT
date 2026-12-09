# sys_tcp — decisions

- A component of its own beside sys_wifi — any module that talks TCP uses one socket code; a socket in sys_wifi tied a user's transport to the radio, one in sys_mqtt kept it from other users.
- A socket is a `sys_tcp_t` held by its user, no lock — several sockets at once with no table or limit here; its one task is its user's (the MQTT worker), so a lock would guard nothing.
- The connect timeout is the caller's argument — each user knows how long it may wait (the MQTT link: `CONFIG_SYS_MQTT_CONNECT_TIMEOUT_MS`); one Kconfig option here was refused as a limit for users it does not know.
- A non-blocking connect with a wait, then a blocking socket with a send timeout — lwIP's blocking connect has no timeout of its own; send then gives all the bytes or fails.
- Receive never waits (`MSG_DONTWAIT`) — its user polls in its own loop (the MQTT worker's period) and must keep sending meanwhile.
- Send and receive answer -errno, open an error chain — send and receive are the MQTT client's transport, which turns a failure into its own error; open is called once per connect and reports why.
- IPv4 only (`AF_INET`) — the boards' networks are IPv4; IPv6 is added when a network needs it.
