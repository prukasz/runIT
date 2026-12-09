# sys_mqtt — decisions

- The link (`sys_mqtt_link`) holds the connection, the send queues and the channels; the provider driver is `providers/provider_mqtt` — the driver is like the other providers over a module of the sys layer.
- Only the link's lock is static (`U_MUTEX_DEFINE`); the worker's stack is made by `sys_mqtt_link_init`, the send queues when the link is first online — a board that never starts MQTT keeps that RAM; static `U_TASK_DEFINE` / `U_RINGBUFFER_DEFINE` were refused for that.
- Nothing is queued before the link is first online (`ERR_MQTT_NOT_CONNECTED`) — no stale messages flushed at the first connect, and the queues need not exist before.
- The send wait is the caller's (`wait_ms`; `CONFIG_PROVIDER_MQTT_SEND_WAIT_MS`), as `sys_ble_send` — the provider decides how long its port waits.
