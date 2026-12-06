/**
 * @file
 * @brief Remote interface of vm_screen_adapter: the ops under the root key MODULE_ID_VM_SCREEN (packed,
 *        little-endian). The app sends them after the program's OPEN, as part of the program; the next OPEN or
 *        RESET drops them. The router registers itself (ROUTER_MODULE_REGISTER), so no component names it. It only
 *        calls the API of vm_screen_adapter.h, with no logic of its own.
 */
#pragma once

#include "router_table.h"
#include "vm_screen_adapter.h"

/** @brief OP_BIND args: a value bound directly to a widget's property */
typedef struct {
  vm_screen_ref_t ref; /**< The value: an object and its element */
  uint8_t screen_id;   /**< The widget: a sys_screen ID */
  uint8_t prop;        /**< sys_screen_prop_e, not TEXT */
} __attribute__((packed)) vm_screen_wire_bind_t;

/** @brief OP_TEMPLATE args: the label; its template, as the app compiles it, follows */
typedef struct {
  uint8_t screen_id; /**< The label: a sys_screen ID */
} __attribute__((packed)) vm_screen_wire_template_t;

/** @brief OP_PLACE args: a value bound to a place of a label's template */
typedef struct {
  vm_screen_ref_t ref; /**< The value: an object and its element */
  uint8_t screen_id;   /**< The label, with its template */
  uint8_t place;       /**< 0 .. its places - 1 */
} __attribute__((packed)) vm_screen_wire_place_t;

/**
 * @brief The table, once: X(P, OP_NAME, op code, key_t, value_t, flags) (cmd_table.h). Op codes are wire format:
 * never renumber.
 *   OP_BIND:     write binds a value to a widget's property (vm_screen_adapter_bind)
 *   OP_TEMPLATE: write gives a label its template: the head, then the template's bytes (vm_screen_adapter_template)
 *   OP_PLACE:    write binds a value to a place of a label's template (vm_screen_adapter_bind_place)
 */
#define VM_SCREEN_OPERATIONS(X, P)                                              \
  X(P, OP_BIND,     0x01, cmd_none_t, vm_screen_wire_bind_t,     0)              \
  X(P, OP_TEMPLATE, 0x02, cmd_none_t, vm_screen_wire_template_t, 0)              \
  X(P, OP_PLACE,    0x03, cmd_none_t, vm_screen_wire_place_t,    0)

CMD_TABLE_DECLARE(VM_SCREEN)

/** @brief The remote interface of the screen's bindings, under the root key MODULE_ID_VM_SCREEN. */
ROUTER_MODULE_DECLARE(vm_screen_router);
