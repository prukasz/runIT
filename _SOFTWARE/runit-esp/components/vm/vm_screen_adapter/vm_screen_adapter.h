/**
 * @file
 * @brief vm_screen_adapter: which of the program's values set the widgets of the screen. Two kinds of binding:
 *        - direct: one value (an object, an element of an array) sets one property of a widget, any sys_screen_prop_e
 *          but TEXT (a value, a position, a size, a colour, ...);
 *        - a template: a label's TEXT, made of fixed text and places (vm_screen_template.h), each place bound to one
 *          value; a value that changes renders the template again.
 *        The bindings come with the program (the app sends them after its OPEN, router/vm_screen_router.h) and go
 *        with it (the VM's reset hook). The adapter keeps its own list of the values it shows: at the end of each pass
 *        it reads them (vm_screen_source.h), and when one changed it tells its listener on the UI lane
 *        (vm_screen_events.h), which sets the widgets through sys_screen. Neither the VM nor sys_screen knows of it
 *        (VM_SCREEN_ADAPTER.MD).
 */
#pragma once

#include <stdint.h>

#include "errors.h"
#include "utils.h"
#include "vm_screen_adapter_id.h"
#include "vm_screen_errors.h"
#include "vm_screen_source.h"
#include "vm_screen_template.h"

/**
 * @brief Hooks the adapter to the VM's passes and loads (vm_exec_add_hooks) and subscribes its listener on the UI
 * lane. Once, at the start, after vm_init.
 * @return The errors of vm_exec_add_hooks and sys_event_subscribe, or NULL
 */
MUST_USE err_h vm_screen_adapter_init(void);

/**
 * @brief Binds `ref` directly to property `prop` of widget `screen_id`: each new value of it is set as the property
 * (POS, SIZE, RANGE: the elements idx and idx + 1). Whether the widget exists and has the property is sys_screen's,
 * when the value is set.
 * @param prop sys_screen_prop_e, not SYS_SCREEN_PROP_TEXT (a text is a template's)
 * @return ERR_VM_SCREEN_PROP{screen_id, prop}, ERR_VM_SCREEN_BIND_TAKEN{screen_id, prop},
 *         ERR_VM_SCREEN_BINDS_FULL{screen_id, max}, or NULL
 */
MUST_USE err_h vm_screen_adapter_bind(vm_screen_ref_t ref, uint8_t screen_id, uint8_t prop);

/**
 * @brief Gives label `screen_id` a template: its TEXT is rendered from it. Its places get their values with
 * vm_screen_adapter_bind_place; a place with no value shows "?".
 * @param tmpl As the app compiles it (vm_screen_template.h)
 * @param len  Its bytes, up to CONFIG_VM_SCREEN_TEMPLATE_MAX
 * @return ERR_NULL_PTR, ERR_VM_SCREEN_TEMPLATE{screen_id, pos, reason}, ERR_VM_SCREEN_BIND_TAKEN{screen_id, prop}
 *         (the label's text has a template already), ERR_VM_SCREEN_TEMPLATES_FULL{screen_id, max}, or NULL
 */
MUST_USE err_h vm_screen_adapter_template(uint8_t screen_id, const char *tmpl, uint32_t len);

/**
 * @brief Binds `ref` to place `place` of label `screen_id`'s template: each new value of it renders the text again.
 * @param place 0 .. the template's places - 1, in the order of the text
 * @return ERR_VM_SCREEN_NO_TEMPLATE{screen_id}, ERR_VM_SCREEN_PLACE{screen_id, place, places},
 *         ERR_VM_SCREEN_PLACE_TAKEN{screen_id, place}, or NULL
 */
MUST_USE err_h vm_screen_adapter_bind_place(vm_screen_ref_t ref, uint8_t screen_id, uint8_t place);

/** @brief Drops every binding and template: the VM's reset hook (OPEN, RESET). */
void vm_screen_adapter_clear(void);

/** @brief Reads every value shown and marks what changed, telling the UI lane once: the VM's sample hook. */
void vm_screen_adapter_sample(void);
