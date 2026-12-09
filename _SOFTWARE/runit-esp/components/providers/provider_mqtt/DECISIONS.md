# provider_mqtt — decisions

- The driver is a channel of `sys_mqtt_link`, the connection and the queues stay in `sys/sys_mqtt` — the provider is like the others in `providers/` (a struct, create, remove, in) over a module of the sys layer; one driver holding the connection was refused.
- The channel is keyed by the provider's id — the smallest split of the code there was; a handle of the link's own is left for later.
- The echo filter (the board's own frames back on one topic) is the provider's — it reads the session's header, which the link knows nothing of.
- The public header holds the own ops' frame beside the CREATE cfg (`provider.cmake` allows it) — the ops are wire format the app speaks; a second header was refused.
