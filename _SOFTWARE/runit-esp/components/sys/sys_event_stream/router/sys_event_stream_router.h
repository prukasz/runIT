#pragma once

#include "router_table.h"
#include "sys_event.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Ops under root key MODULE_ID_SYS_EVENT (SYS_EVENT_STREAM.MD "Follow"), packed, little-endian;
 * contract_event_stream.json names them. The router registers itself (ROUTER_MODULE_REGISTER). */

/**
 * @brief The table, once: X(P, OP_NAME, op code, key_t, value_t, flags) (cmd_table.h).
 * Sides: FOLLOW W (sys_event_key_t: a filter, as sys_event_match reads it), UNFOLLOW W (the same key).
 */
#define EVENT_STREAM_OPERATIONS(X, P)                     \
  X(P, OP_FOLLOW,   0x01, cmd_none_t, sys_event_key_t, 0) \
  X(P, OP_UNFOLLOW, 0x02, cmd_none_t, sys_event_key_t, 0)

CMD_TABLE_DECLARE(EVENT_STREAM)

/** @brief The event stream's router under MODULE_ID_SYS_EVENT. */
ROUTER_MODULE_DECLARE(sys_event_stream_router);

#ifdef __cplusplus
}
#endif
