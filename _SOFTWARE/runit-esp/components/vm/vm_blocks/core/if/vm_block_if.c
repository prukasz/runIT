#include "vm_block_helpers.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_IF, 3)  // If

/*
 *           -------------
 *  ->EN     |    IF     | ->ENO
 *  ->COND   |           | ->TRUE
 *           |           | ->FALSE
 *           -------------
 *
 *  VM_BLK_IF -- two-way flow router. Enable-driven and stateless (custom_len = 0).
 */

typedef enum vm_in_if_e {
  VM_IN_IF_CONDITION = 0,
} vm_in_if_e;

typedef enum vm_out_if_e {
  VM_OUT_IF_YES = 0,
  VM_OUT_IF_NO,
} vm_out_if_e;

#include "vm_blocks.h"
#include "vm_branch_core.h"

static void vm_blk_if(vm_block_h b) {
  const vm_accessor_t* in0 = vm_block_get_inputs(b)[VM_IN_IF_CONDITION];
  uint8_t taken = VM_BRANCH_NONE;

  IF_BLOCK_ENABLED(b) {
    bool cond = false;
    if (vm_block_check(b, VM_OBJ_SCALAR_GET(cond, in0))) taken = cond ? 0u : 1u;
  }

  vm_branch_drive(b, taken);
  vm_block_set_eno(b, (taken != VM_BRANCH_NONE) && !vm_block_failed(b));
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_IF,
                     .run = vm_blk_if, .min_in = 1, .max_in = 1, .min_q = 2, .max_q = 2, .required_in = 0x1u);
