#include "vm_block_helpers.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_ACTION, 14)  // Run Action
#include "vm_exec.h"

/*
 *           -------------
 *  ->EN     |           | ->ENO
 *  (->ID)   |  ACTION   |
 *           -------------
 *
 *  VM_BLK_ACTION -- Requests a record of the store (SYS_ACTIONS.MD) by its u32 ID: the frames it holds run
 *  as the router would run them (a user record, a system one, a device's defaults).
 *
 *  - Fires once per rising edge of its enable: a pulse from EDGE, PERIODIC or an
 *    event fires it once per pulse; a block with no enable sources fires once,
 *    when the program starts.
 *  - The record is queued (vm_exec_request_action) and runs on the router's task,
 *    never inside the pass: a record may stop, rewind or unload the VM itself,
 *    and a long replay would outlast the block watchdog.
 *  - ENO pulses on the pass the request was queued. The record's own result is
 *    reported by the router's task, after this pass.
 *  - ID comes from the pin, or from custom_data when the pin is unwired.
 */

#define VM_ACTION_F_PREV_EN (1u << 0)

typedef struct __attribute__((aligned(4))) {
  uint32_t action_id;  // The record to run, used when the Action id input is unwired.
  uint8_t flags;
  uint8_t _pad[3];
} vm_block_action_data_t;

_Static_assert(sizeof(vm_block_action_data_t) == 8, "vm_block_action_data_t must be 8 bytes");
#define VM_ACTION_CUSTOM_LEN sizeof(vm_block_action_data_t)

typedef enum vm_in_action_e {
  VM_IN_ACTION_ID = 0,  // The record to run; overrides the Action setting.
} vm_in_action_e;

#include <string.h>
#include "vm_blocks.h"

static bool vm_verify_action(vm_block_h b) {
  vm_block_action_data_t d;
  memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
  return vm_block_optional_in(b, VM_IN_ACTION_ID) != NULL || d.action_id != 0;
}

/* Enable-driven, on the rising edge of the enable level. */
static void vm_blk_action(vm_block_h b) {
  vm_block_action_data_t state;
  memcpy(&state, vm_block_get_custom_data(b), sizeof(state));

  const bool en = vm_block_is_enabled(b);
  const bool rising = en && !(state.flags & VM_ACTION_F_PREV_EN);
  state.flags = (uint8_t)(en ? (state.flags | VM_ACTION_F_PREV_EN) : (state.flags & ~VM_ACTION_F_PREV_EN));
  memcpy(vm_block_get_custom_data(b), &state, sizeof(state));

  if (!rising) {
    vm_block_set_eno(b, false);
    return;
  }

  uint32_t id = state.action_id;
  if (!vm_block_check(b, VM_BLOCK_GET_PARAM(id, b, VM_IN_ACTION_ID, state.action_id))) {
    vm_block_set_eno(b, false);
    return;
  }
  if (unlikely(id == 0)) {
    vm_block_report_error(ERR_NEW(ERR_RANGE, .value = 0, .min = 1, .max = INT32_MAX), b);
    vm_block_set_eno(b, false);
    return;
  }

  BLOCK_CALL(vm_exec_request_action(id), b);
  vm_block_set_eno(b, !vm_block_failed(b));
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_ACTION,
                     .run = vm_blk_action, .check = vm_verify_action, .min_in = 0, .max_in = 1, .min_q = 0, .max_q = 0,
                     .state_len = sizeof(vm_block_action_data_t));
