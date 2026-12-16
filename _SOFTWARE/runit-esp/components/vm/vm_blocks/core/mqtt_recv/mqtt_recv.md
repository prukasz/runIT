# MQTT receive (`VM_BLK_MQTT_RECV`)

Polls a custom MQTT channel created in **Project → Connections** (`provider_mqtt` / `sys_mqtt_link`) for incoming messages.

- **Activation:** every enabled pass (`enabled`). Pulses `Received` (`ENO`) for one pass whenever a newer message arrived.
- **Output (`Value`, pointer to object by default):**
  - **Unwired or wired to a `Reference` variable (`VM_OBJ_PTR`):** parses the incoming JSON payload into a dynamic VM object/folder tree via `vm_obj_from_json()` and links it into slot 0 via `vm_obj_link_direct()` (automatically freeing the previous dynamic tree). With **Known at run time** enabled on the Reference variable, downstream blocks can read nested fields such as `rx[0].temp` or `rx[0].motor.speed`, or clone/forward `rx[0]`.
  - **Wired to a `Text` variable (`VM_OBJ_STR`):** writes raw UTF-8 bytes (NUL-padded).
  - **Wired to a numeric or boolean variable:** parses decimal numbers or `true`/`false`/`on`/`off`.
