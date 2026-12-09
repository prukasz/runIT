# provider_mqtt — MQTT topics as a provider

Component `runit-esp/components/providers/provider_mqtt/`. The provider driver `SYS_DATA_PROVIDER_TYPE_MQTT`: one channel of `sys_mqtt_link` (a pair of topics) as a provider of `sys_data_provider` (SYS_DATA_PROVIDER.MD). Built with `runit_provider()` (`WHOLE_ARCHIVE`); its one public header, `provider_mqtt.h`, is the CREATE cfg, its flag and the frame of its own ops. The connection (Wi-Fi, TCP, the MQTT session, the broker), the send queues and the matching of topics are `sys_mqtt_link`'s (`sys/sys_mqtt`).

## Files

| File | Role |
|---|---|
| `provider_mqtt.h` | The CREATE cfg `provider_mqtt_cfg_t` (130 B), `PROVIDER_MQTT_FRAMED` (published: `provider_mqtt_flag`), the own ops `PROVIDER_MQTT_OP_PUB_TOPIC` / `_SUB_TOPIC` and their frame `provider_mqtt_topic_t` (64 B) |
| `provider_mqtt.json` | The provider type's descriptor (`templates/provider.schema.json`): its type, the cfg's fields |
| `provider_mqtt.c` | The driver: its struct, create, remove, the port's input, the channel's reader, the own ops; `SYS_DATA_PROVIDER_TYPE_DEFINE` |
| `Kconfig.runit` | `CONFIG_PROVIDER_MQTT_SEND_WAIT_MS` |

## The driver

- **CREATE cfg** (130 B): `{provider_mqtt_topic_t pub_topic, provider_mqtt_topic_t sub_topic, u8 flags, u8 rx_flags}` (a topic 64 B, NUL-ended): the topic what the port takes is published on and the one heard ("" = none on that side; not both); `flags` bit 0 `PROVIDER_MQTT_FRAMED` (session frames; else raw bytes); `rx_flags` the `CMD_SEND_*` of each message as it goes out of the port. The subscribe topic is an MQTT filter ("+" a whole level, "#" the whole last level); a message goes to every provider whose filter it matches. The publish topic has no wildcard but a last level "+", which takes, when a message is sent, the level the last "+" of the subscribe filter took from the last message in (the link's). Any other wildcard: `ERR_MQTT_BAD_TOPIC`. The board's own are made by `app/runit` (RUNIT.MD) as system providers.
- **Struct** `provider_mqtt_t`: the base `sys_data_provider_t`, `rx_flags`, and whether both topics are one (`echo`).
- **create:** opens the link's channel under the provider's id (`sys_mqtt_link_open`, the reader `ctx` the provider); `STATE_FRAMED` with the flag, `STATE_UP` when the link is online.
- **The reader** (on the link's worker): a message out of the provider's port (`data_matrix_send`, `rx_flags`); the link's state sets the provider up or down. On one topic both ways a framed provider drops the frames whose header's `src` is this board: the broker's echo of its own.
- **The port's input:** `sys_mqtt_link_send(id, packet, flags, wait)` (URGENT first), `wait` 0 with `CMD_SEND_NOWAIT`, else `CONFIG_PROVIDER_MQTT_SEND_WAIT_MS`. What the link does not take (no room, not yet online once) is lost.
- **remove:** closes the channel (`sys_mqtt_link_close`).
- **Own ops** `PROVIDER_MQTT_OP_PUB_TOPIC` / `_SUB_TOPIC`, read and write, frame `provider_mqtt_topic_t`: the channel's topic (`sys_mqtt_link_get_topic` / `_set_topic`; a new subscribe topic is subscribed when online, checked as at CREATE).
