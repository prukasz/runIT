#include <string.h>
#include "vm_block_helpers.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_EDGE, 8)  // Edge

/*
 *           -------------
 *  ->EN     |   EDGE    | ->ENO
 *           -------------
 *
 * VM_BLK_EDGE -- one-pass pulse when the combined EN level rises, falls, or
 * changes in either direction. The block samples EN on every pass, including
 * passes when it is false. The first sample establishes the initial level.
 */

typedef enum {
  VM_EDGE_RISING = 0,  // The enable changes from false to true
  VM_EDGE_FALLING = 1,  // The enable changes from true to false
  VM_EDGE_BOTH = 2,  // The enable changes in either direction
  VM_EDGE_TYPE_CNT = 3,
} vm_edge_type_e;

#define VM_EDGE_F_INITIALIZED (1u << 0)

typedef struct __attribute__((aligned(4))) {
  uint8_t edge_type;  // Which change of the enable makes the block pulse its output
  uint8_t flags;
  uint8_t previous;
  uint8_t _pad;
} vm_block_edge_data_t;

_Static_assert(sizeof(vm_block_edge_data_t) == 4, "vm_block_edge_data_t must be 4 bytes");
#define VM_EDGE_CUSTOM_LEN sizeof(vm_block_edge_data_t)

static inline void vm_edge_init(void* buffer, vm_edge_type_e type) {
  const vm_block_edge_data_t data = {.edge_type = (uint8_t)type};
  memcpy(buffer, &data, sizeof(data));
}

#include <string.h>
#include "vm_blocks.h"

static bool vm_verify_edge(vm_block_h b) {
  vm_block_edge_data_t state;
  memcpy(&state, vm_block_get_custom_data(b), sizeof(state));
  return state.edge_type < VM_EDGE_TYPE_CNT;
}

/* EN is the observed signal, so a false EN must be sampled rather than
 * treated as a reason to skip or reset the block. A failed EN read emits no
 * pulse and leaves the previous sample intact. */
static void vm_blk_edge(vm_block_h b) {
  const bool current = vm_block_is_enabled(b);
  if (vm_block_failed(b)) {
    vm_block_set_eno(b, false);
    return;
  }

  vm_block_edge_data_t state;
  memcpy(&state, vm_block_get_custom_data(b), sizeof(state));
  bool fired = false;
  if (state.flags & VM_EDGE_F_INITIALIZED) {
    const bool rising = !state.previous && current;
    const bool falling = state.previous && !current;
    fired = state.edge_type == VM_EDGE_RISING ? rising : state.edge_type == VM_EDGE_FALLING ? falling : rising || falling;
  }
  state.previous = current ? 1u : 0u;
  state.flags |= VM_EDGE_F_INITIALIZED;
  memcpy(vm_block_get_custom_data(b), &state, sizeof(state));
  vm_block_set_eno(b, fired);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_EDGE,
                     .run = vm_blk_edge, .check = vm_verify_edge, .min_in = 0, .max_in = 0, .min_q = 0, .max_q = 0, .min_en = 1, .state_len = sizeof(vm_block_edge_data_t));
