# MQTT receive (`VM_BLK_MQTT_RECV`, type 24)

Polls one of the custom MQTT channels created in **Project → Connections** (`sys_mqtt_link_poll_rx`).

- **Activation:** runs every enabled pass.
- **Output `ENO` (`Received`):** one-pass pulse whenever a newer message arrived on the selected channel.
- **Output `Value`:** copies the UTF-8 payload into a wired `Text` variable (`VM_OBJ_STR`), or parses numbers / `true` / `false` / `on` / `off` into a numeric or boolean variable.
