/**
 * @file
 * @brief Remote interface of vm_screen_adapter (router/vm_screen_router.h): maps VM_SCREEN_OPERATIONS onto
 *        vm_screen_adapter_* and self-registers under MODULE_ID_VM_SCREEN.
 */
#include "vm_screen_router.h"

ROUTER_WRITE(VM_SCREEN, OP_BIND) {
  return vm_screen_adapter_bind(args->ref, args->screen_id, args->prop);
}

ROUTER_WRITE_TAIL(VM_SCREEN, OP_TEMPLATE) {
  return vm_screen_adapter_template(args->screen_id, (const char *)tail, tail_len);
}

ROUTER_WRITE(VM_SCREEN, OP_PLACE) {
  return vm_screen_adapter_bind_place(args->ref, args->screen_id, args->place);
}

static const router_op_t k_ops[] = {
    ROUTER_ENTRY_W(VM_SCREEN, OP_BIND),
    ROUTER_ENTRY_W(VM_SCREEN, OP_TEMPLATE),
    ROUTER_ENTRY_W(VM_SCREEN, OP_PLACE),
};

ROUTER_MODULE(vm_screen_router, k_ops)
ROUTER_MODULE_REGISTER(MODULE_ID_VM_SCREEN, vm_screen_router)
