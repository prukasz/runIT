# MQTT 3.1.1 codec, transport-agnostic client, sys_data_provider driver (SYS_DATA_PROVIDER_TYPE_MQTT), and router
# (MODULE_ID_MQTT). WHOLE_ARCHIVE: ERR_MODULE_DEFINE, SYS_DATA_PROVIDER_TYPE_DEFINE, and ROUTER_MODULE_REGISTER
# self-register via constructors/linker set.
idf_component_register(
    SRCS "sys_mqtt_codec.c" "sys_mqtt_client.c" "sys_mqtt_provider.c" "router/sys_mqtt_router.c"
    INCLUDE_DIRS "." "errors" "router"
    REQUIRES errors utils freertos cmd router data_matrix sys_data_provider sys_wifi
    PRIV_REQUIRES time esp_ringbuf board_id
    WHOLE_ARCHIVE
)
