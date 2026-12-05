/**
 * @file
 * @brief Remote interface of sys_screen (router/sys_screen_router.h): maps SCREEN_OPERATIONS onto sys_screen_* and
 *        self-registers under MODULE_ID_SCREEN.
 */
#include "sys_screen_router.h"

ROUTER_WRITE(SCREEN, OP_NEW)
{
    return sys_screen_new(args->id);
}

ROUTER_WRITE(SCREEN, OP_ADD)
{
    return sys_screen_add(args->id, args->type, args->parent);
}

ROUTER_WRITE(SCREEN, OP_REMOVE)
{
    return sys_screen_remove(args->id);
}

ROUTER_WRITE_TAIL(SCREEN, OP_SET)
{
    return sys_screen_set(args->id, args->prop, tail, tail_len);
}

ROUTER_WRITE(SCREEN, OP_SHOW)
{
    return sys_screen_show(args->id);
}

static const router_op_t k_ops[] = {
    ROUTER_ENTRY_W(SCREEN, OP_NEW),
    ROUTER_ENTRY_W(SCREEN, OP_ADD),
    ROUTER_ENTRY_W(SCREEN, OP_REMOVE),
    ROUTER_ENTRY_W(SCREEN, OP_SET),
    ROUTER_ENTRY_W(SCREEN, OP_SHOW),
};

ROUTER_MODULE(sys_screen_router, k_ops)
ROUTER_MODULE_REGISTER(MODULE_ID_SCREEN, sys_screen_router)
