# Wi-Fi STA and TCP socket hardware adapter (ESP-IDF esp_wifi + lwIP sockets) and its router (MODULE_ID_WIFI).
# WHOLE_ARCHIVE: ERR_MODULE_DEFINE and ROUTER_MODULE_REGISTER self-register via constructors/linker set.
idf_component_register(
    SRCS "sys_wifi.c" "router/sys_wifi_router.c"
    INCLUDE_DIRS "." "errors" "router"
    REQUIRES errors utils freertos cmd router
    PRIV_REQUIRES esp_wifi esp_netif esp_event lwip log
    WHOLE_ARCHIVE
)
