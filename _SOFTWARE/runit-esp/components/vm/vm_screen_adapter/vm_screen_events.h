#pragma once

#include "sys_event.h"
#include "sys_screen.h"
#include "vm_screen_adapter_id.h"

/** @brief The most bytes of a value a SET carries: a longer text is cut (between characters) to it. */
#define VM_SCREEN_VALUE_MAX (SYS_EVENT_DATA_MAX - sizeof(sys_screen_set_t))

/*
 * Events of vm_screen_adapter (module MODULE_ID_VM_SCREEN, lane UI): the adapter's own, from its sample hook on the
 * VM task to its listener on the UI lane's task, which sets the widgets under the render lock.
 *
 *   SET: a bound value changed. Its payload is sys_screen's SET as its router takes it: sys_screen_set_t, then the
 *        value's bytes, as many as the event's len says. Source: the bindings' generation (an older SET,
 *        from the program before a reset, is dropped); channel: the binding. LATEST bindings have at most one SET
 *        waiting at a time; EVERY bindings queue one per changed VM pass.
 */
#define VM_SCREEN_EVENTS(X, P) \
  X(P, SET, 0x01, 0, { sys_screen_set_t head; uint8_t value[VM_SCREEN_VALUE_MAX]; })

SYS_EVENTS_DECLARE(VM_SCREEN, MODULE_ID_VM_SCREEN, UI)
