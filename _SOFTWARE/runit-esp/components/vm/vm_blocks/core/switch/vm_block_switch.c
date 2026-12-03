#include "vm_block_helpers.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_SWITCH, 4)  // Switch

/*
 *           -------------
 *  ->EN     |  SWITCH   | ->ENO
 *  ->SEL    |           | ->CASE0..n
 *           -------------
 *
 *  VM_BLK_SWITCH -- up to 16-way flow router. Enable-driven and stateless (custom_len = 0).
 */

typedef enum vm_in_switch_e {
  VM_IN_SWITCH_SELECTOR = 0,
} vm_in_switch_e;

typedef enum vm_out_switch_e {
  VM_OUT_SWITCH_BRANCH_ANY = 0,  // One per case, 0..15.
} vm_out_switch_e;

#include "vm_blocks.h"
#include "vm_branch_core.h"

static void vm_blk_switch(vm_block_h b) {
  const vm_accessor_t* in0 = vm_block_get_inputs(b)[VM_IN_SWITCH_SELECTOR];
  uint8_t taken = VM_BRANCH_NONE;

  IF_BLOCK_ENABLED(b) {
    int32_t sel = 0;
    if (vm_block_check(b, VM_OBJ_SCALAR_GET(sel, in0)) && sel >= 0 && sel < (int32_t)b->cfg.q_cnt) {
      taken = (uint8_t)sel;
    }
  }

  vm_branch_drive(b, taken);
  vm_block_set_eno(b, (taken != VM_BRANCH_NONE) && !vm_block_failed(b));
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_SWITCH,
                     .run = vm_blk_switch, .min_in = 1, .max_in = 1, .min_q = 1, .max_q = CONFIG_VM_BLOCK_MAX_OUT, .required_in = 0x1u);
