include("${CMAKE_CURRENT_LIST_DIR}/../provider.cmake")
runit_provider(
    SRCS "provider_mqtt.c"
    INCLUDE_DIRS "."
    PRIV_REQUIRES board_id cmd errors sys_data_provider sys_mqtt
)
