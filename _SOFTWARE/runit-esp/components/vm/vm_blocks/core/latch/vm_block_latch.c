#include "vm_block_helpers.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_LATCH, 12)  // Latch

/*
 *           -------------
 *  ->EN     |           | ->ENO
 *  ->RESET  |   LATCH   |
 *           -------------
 *
 *  VM_BLK_LATCH -- Bistable (IEC 61131-3 SR / RS). Turns a one-pass pulse (EDGE,
 *  PERIODIC, an event) into a held level, so anything time-based below it can
 *  accumulate: event -> latch -> wait -> act.
 *
 *    set dominant   (SR): ENO = EN or (ENO and not RESET)
 *    reset dominant (RS): ENO = not RESET and (EN or ENO)
 *
 *  EN sets the held state; RESET clears it even when EN is false. RESET may be
 *  unwired (reads false), but EN must have at least one source. ENO reflects the
 *  held state, so it remains true after a one-pass EN pulse until RESET wins.
 */

typedef enum {
  VM_LATCH_SET_DOMINANT = 0,  // When EN and RESET are both true the output is set
  VM_LATCH_RESET_DOMINANT = 1,  // When EN and RESET are both true the output is reset
  VM_LATCH_MODE_CNT = 2,
} vm_latch_mode_e;

#define VM_LATCH_F_HELD (1u << 0)  // Current ENO state

typedef struct __attribute__((aligned(4))) {
  uint8_t mode;  // Which signal wins when EN and RESET are true
  uint8_t flags;
  uint16_t _pad;
} vm_block_latch_data_t;

_Static_assert(sizeof(vm_block_latch_data_t) == 4, "vm_block_latch_data_t must be 4 bytes");
#define VM_LATCH_CUSTOM_LEN sizeof(vm_block_latch_data_t)

typedef enum vm_in_latch_e {
  VM_IN_LATCH_RESET = 0,
} vm_in_latch_e;

#include <string.h>
#include "vm_blocks.h"

static bool vm_verify_latch(vm_block_h b) {
  vm_block_latch_data_t d;
  memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
  return d.mode < VM_LATCH_MODE_CNT;
}

/* Pure state transition. */
static bool vm_latch_step(uint8_t mode, bool held, bool set, bool reset) {
  return (mode == VM_LATCH_RESET_DOMINANT) ? (!reset && (set || held)) : (set || (held && !reset));
}

/* EN is Set, not an execution gate. Always read Reset so it works after EN
 * falls. A failed read holds the state and drops ENO for this pass. */
static void vm_blk_latch(vm_block_h b) {
  vm_block_latch_data_t state;
  memcpy(&state, vm_block_get_custom_data(b), sizeof(state));
  const bool held = (state.flags & VM_LATCH_F_HELD) != 0;

  const bool set = vm_block_is_enabled(b);
  bool reset = false;
  if (!vm_block_check(b, VM_BLOCK_GET_PARAM(reset, b, VM_IN_LATCH_RESET, false)) || vm_block_failed(b)) {
    vm_block_set_eno(b, false);
    return;
  }

  const bool next = vm_latch_step(state.mode, held, set, reset);
  state.flags = (uint8_t)((state.flags & ~VM_LATCH_F_HELD) | (next ? VM_LATCH_F_HELD : 0u));
  memcpy(vm_block_get_custom_data(b), &state, sizeof(state));
  vm_block_set_eno(b, next);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_LATCH,
                     .run = vm_blk_latch, .check = vm_verify_latch, .min_in = 0, .max_in = 1, .min_q = 0, .max_q = 0, .min_en = 1, .state_len = sizeof(vm_block_latch_data_t));
