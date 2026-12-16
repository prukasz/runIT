# MQTT send (`VM_BLK_MQTT_SEND`, type 23)

Publishes a value on one of the custom MQTT channels created in **Project → Connections** (`sys_mqtt_link_send`).

- **Activation:** rising edge of `EN` (fires once per pulse, or once at program start with no enables).
- **Input `Value`:** any text variable (`VM_OBJ_STR`) or scalar (`float`, `i32`, `u32`, `u8`, `bool`). Text is sent as UTF-8 bytes up to the first NUL; scalars are formatted as ASCII text.
- **Output `ENO` (`Sent`):** one-pass pulse when the message was queued for publishing; stays off while MQTT is offline or the send queue is full.
