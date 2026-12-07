/**
 * @file
 * @brief vm_screen_adapter: which of the program's values set the widgets of a screen, this board's or another's. A
 *        binding ties one value (an object, an element of an array) to one single-value property of a widget (a text: a
 *        STR whole). The bindings come with the program (the app sends them after its OPEN, router/vm_screen_router.h)
 *        and go with it (the VM's reset hook). At the end of each pass the adapter asks which bound values changed
 *        (vm_screen_template.h) and sends each as sys_screen's SET command to its board's router, in LATEST (at most
 *        one on its way per binding) or EVERY (every changed pass) mode. Neither the VM nor sys_screen knows of it
 *        (VM_SCREEN_ADAPTER.MD).
 */
#pragma once

#include <stdint.h>

#include "errors.h"
#include "utils.h"
#include "vm_screen_adapter_id.h"
#include "vm_screen_errors.h"
#include "vm_screen_template.h"

/** @brief How changes of a bound value are sent to the screen. Wire format: never renumber. */
//#ref-enum @alias Screen binding mode
typedef enum vm_screen_mode_e {
  VM_SCREEN_MODE_LATEST = 0, //@alias Latest @description One SET on its way at most; the changes meanwhile go as one
  VM_SCREEN_MODE_EVERY  = 1, //@alias Every @description Every VM pass that changed the value sends a SET (e.g. a chart's points)
} vm_screen_mode_e;

/** @brief The last member of vm_screen_mode_e */
#define VM_SCREEN_MODE_LAST VM_SCREEN_MODE_EVERY

/**
 * @brief Hooks the adapter to the VM's passes and loads (vm_exec_add_hooks) and to the boards reached
 * (SESSION_EV_REACHED: their bindings send again). Once, at the start, after vm_init.
 * @return The error of sys_event_subscribe or vm_exec_add_hooks, or NULL
 */
MUST_USE err_h vm_screen_adapter_init(void);

/**
 * @brief Binds element `idx` of the program's object `obj_id` (vm_id.h; 0 for a single value) to single-value property
 * `prop` of widget `widget_id` of `board`'s screen in update mode `mode` (TEXT: a STR whole, `idx` ignored; RANGE is
 * not bindable). Whether the board is reached, the widget exists and has the property is said when a value is set.
 * @param board CMD_SRC_SELF: this board's screen; else a board of a session (sys_session_request)
 * @param prop sys_screen_prop_e (single-value: 1..4 bytes or TEXT)
 * @param mode vm_screen_mode_e (LATEST or EVERY)
 * @return ERR_VM_SCREEN_PROP{widget_id, prop}, ERR_VM_SCREEN_MODE{widget_id, mode},
 *         ERR_VM_SCREEN_BIND_TAKEN{widget_id, prop}, ERR_VM_SCREEN_BINDS_FULL{widget_id, max}, or NULL
 */
MUST_USE err_h vm_screen_adapter_bind(uint16_t obj_id, uint16_t idx, uint8_t board, uint8_t widget_id, uint8_t prop,
                                      uint8_t mode);

/**
 * @brief Binds a text template to SYS_SCREEN_PROP_TEXT of widget `widget_id` of `board`'s screen in update mode `mode`.
 * `data` holds `slot_n` packed `vm_screen_slot_t` entries followed immediately by the UTF-8 template bytes containing
 * `slot_n` markers of VM_SCREEN_TEMPLATE_SLOT_MARK (0xFF).
 * @return ERR_VM_SCREEN_MODE, ERR_VM_SCREEN_BIND_TAKEN, ERR_VM_SCREEN_BINDS_FULL, ERR_VM_SCREEN_TEMPLATE,
 *         ERR_VM_SCREEN_TEMPLATES_FULL, or NULL
 */
MUST_USE err_h vm_screen_adapter_bind_template(uint8_t board, uint8_t widget_id, uint8_t mode, uint8_t slot_n,
                                               const void *data, uint32_t data_len);

/**
 * @brief Queues sys_screen's SHOW of screen `screen_id` to this board's router (the Show screen block), never waited
 * for: a screen the board has not is refused and reported where it runs, by the router.
 * @return router_inject's error (ERR_ROUTER_QUEUE_FULL), or NULL
 */
MUST_USE err_h vm_screen_adapter_show(uint8_t screen_id);

/** @brief Drops every binding (the answers of their SETs still on the way free nothing): the VM's reset hook. */
void vm_screen_adapter_clear(void);

/** @brief Sends a SET of each binding whose value changed (LATEST: not while one is on its way): the VM's sample
 * hook */
void vm_screen_adapter_sample(void);
