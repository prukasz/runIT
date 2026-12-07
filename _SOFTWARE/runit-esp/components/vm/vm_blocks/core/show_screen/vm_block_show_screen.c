#include "vm_blocks.h"

#include <string.h>

#include "vm_screen_adapter.h"

/*
 *           ---------------
 *  ->EN     |             | ->ENO
 *           | SHOW_SCREEN |
 *           ---------------
 *
 *  VM_BLK_SHOW_SCREEN -- Shows a screen of this board's display (SYS_SCREEN.MD) by its ID, the one the app gave it.
 *
 *  - Fires once per rising edge of its enable: a pulse from EDGE, PERIODIC or an event fires it once per pulse; a
 *    block with no enable sources fires once, when the program starts.
 *  - The SHOW is queued (vm_screen_adapter_show) and runs on the router's task, never inside the pass. A screen the
 *    board has not is refused there and reported by the router.
 *  - ENO pulses on the pass the SHOW was queued.
 */

#define VM_SHOW_SCREEN_F_PREV_EN (1u << 0)

typedef struct __attribute__((aligned(4))) {
  uint8_t screen;  // The screen to show: its ID on the board, never 0.
  uint8_t flags;
  uint8_t _pad[2];
} vm_block_show_screen_data_t;

_Static_assert(sizeof(vm_block_show_screen_data_t) == 4, "vm_block_show_screen_data_t must be 4 bytes");

static bool vm_verify_show_screen(vm_block_h b) {
  vm_block_show_screen_data_t d;
  memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
  return d.screen != 0u;
}

/* Enable-driven, on the rising edge of the enable level. */
static void vm_blk_show_screen(vm_block_h b) {
  vm_block_show_screen_data_t state;
  memcpy(&state, vm_block_get_custom_data(b), sizeof(state));

  const bool en = vm_block_is_enabled(b);
  const bool rising = en && !(state.flags & VM_SHOW_SCREEN_F_PREV_EN);
  state.flags = (uint8_t)(en ? (state.flags | VM_SHOW_SCREEN_F_PREV_EN) : (state.flags & ~VM_SHOW_SCREEN_F_PREV_EN));
  memcpy(vm_block_get_custom_data(b), &state, sizeof(state));

  if (!rising) {
    vm_block_set_eno(b, false);
    return;
  }
  BLOCK_CALL(vm_screen_adapter_show(state.screen), b);
  vm_block_set_eno(b, !vm_block_failed(b));
}

// Show screen
VM_BLOCK_TYPE_DEFINE(VM_BLK_SHOW_SCREEN, 19, .run = vm_blk_show_screen, .check = vm_verify_show_screen,
                     .state_len = sizeof(vm_block_show_screen_data_t));
