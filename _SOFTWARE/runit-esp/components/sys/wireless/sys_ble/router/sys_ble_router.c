#include "sys_ble_router.h"

#include "sys_ble_internal.h"

ROUTER_GETTER(BLE, OP_STATUS, sys_ble_status)

ROUTER_READ(BLE, OP_LIST) {
  return sys_ble_list(out);
}

ROUTER_WRITE(BLE, OP_SCAN) {
  return sys_ble_scan_start(args->duration_ms);
}

ROUTER_READ(BLE, OP_SCAN_RESULTS) {
  return sys_ble_scan_read(out);
}

ROUTER_GETTER(BLE, OP_NAME, sys_ble_name_get)
ROUTER_SETTER(BLE, OP_NAME, sys_ble_name_set)

static const router_op_t k_ops[] = {
    ROUTER_ENTRY_R(BLE, OP_STATUS),
    ROUTER_ENTRY_R(BLE, OP_LIST),
    ROUTER_ENTRY_W(BLE, OP_SCAN),
    ROUTER_ENTRY_R(BLE, OP_SCAN_RESULTS),
    ROUTER_ENTRY(BLE, OP_NAME),
};

ROUTER_MODULE(sys_ble_router, k_ops)
ROUTER_MODULE_REGISTER(MODULE_ID_BLE, sys_ble_router)
