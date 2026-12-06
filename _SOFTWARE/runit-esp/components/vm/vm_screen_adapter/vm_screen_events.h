#pragma once

#include "sys_event.h"
#include "vm_screen_adapter_id.h"

/*
 * Events of vm_screen_adapter (module MODULE_ID_VM_SCREEN, lane UI): the adapter's own, from its sample hook on the
 * VM task to its listener on the UI lane's task, which sets the widgets under the render lock. Source and channel 0.
 *
 *   CHANGED: a value the screen shows changed; at most one waits at a time (published when none does, again when its
 *            listener has taken it), and the values themselves are in the adapter's tables: no value travels in it
 */
#define VM_SCREEN_EVENTS(X, P) \
  X(P, CHANGED, 0x01, 0, {})

SYS_EVENTS_DECLARE(VM_SCREEN, MODULE_ID_VM_SCREEN, UI)
