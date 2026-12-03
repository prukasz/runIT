#include "vm_block_random.h"
#include <math.h>
#include <string.h>
#include "esp_random.h"
#include "vm_blocks.h"

/* The widest span of whole numbers: every one of them is exact in a float. */
#define VM_RANDOM_WHOLE_SPAN 16777215.0f

bool vm_verify_random(vm_block_h b) {
  vm_block_random_data_t d;
  memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
  if (!isfinite(d.min) || !isfinite(d.max) || d.min > d.max || d.whole > 1) {
    return false;
  }
  return !d.whole || (ceilf(d.min) <= floorf(d.max) && floorf(d.max) - ceilf(d.min) <= VM_RANDOM_WHOLE_SPAN);
}

/* Pure: Y for the random word r with the state's ends (checked at load). */
static float vm_random_value(const vm_block_random_data_t* d, uint32_t r) {
  if (d->whole) {
    const float lo = ceilf(d->min);
    const uint32_t count = (uint32_t)(floorf(d->max) - lo) + 1u;
    return lo + (float)(r % count);
  }
  return d->min + (d->max - d->min) * ((float)(r >> 8) * (1.0f / 16777216.0f));
}

void vm_blk_random(vm_block_h b) {
  IF_BLOCK_ENABLED(b) {
    vm_block_random_data_t d;
    memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
    const float y = vm_random_value(&d, esp_random());
    BLOCK_CALL(VM_OBJ_SET_SCALAR(y, vm_block_get_outputs(b)[VM_OUT_RANDOM_Y]), b);
    vm_block_set_eno(b, !vm_block_failed(b));
    return;
  }
  vm_block_set_eno(b, false);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_RANDOM, .run = vm_blk_random, .check = vm_verify_random, .min_q = 1, .max_q = 1,
                     .state_len = sizeof(vm_block_random_data_t));
