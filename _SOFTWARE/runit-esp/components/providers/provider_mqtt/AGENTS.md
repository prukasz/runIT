# provider_mqtt

Spec: `PROVIDER_MQTT.MD` (this folder).

- Every change in this folder is followed by an edit of `PROVIDER_MQTT.MD` and `DECISIONS.md`, if it is needed.
- The CREATE cfg (`provider_mqtt_cfg_t`, packed, 130 B, in `provider_mqtt.h`, which `app/runit` includes), the own ops and their frame, and the type number (`SYS_DATA_PROVIDER_TYPE_MQTT`) are wire format: a change of the cfg changes `provider_mqtt.json` in the same change (`templates/sync.sh`), a change of the ops the app's `protocol/mqtt.ts`.
- The driver uses only `sys_mqtt_link.h`: no client, Wi-Fi or connection internals, no other provider, and no public header but `provider_mqtt.h` (the CREATE cfg, its flag, the own ops' frame).
