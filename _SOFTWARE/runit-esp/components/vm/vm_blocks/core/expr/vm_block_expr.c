#include "vm_expr_core.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_EXPR, 1)  // Expression

/*
 *  VM_BLK_EXPR -- evaluates a float formula over its inputs: custom_data bytecode on a stack machine, the result to output 0.
 *  The bytecode, its opcodes and the evaluator are shared with the other expression block: vm_expr_core.h.
 */

typedef enum vm_in_expr_e {
  VM_IN_EXPR_PIN_ANY = 0,  // Read by the IN opcode; any number, only the ones the code names are read.
} vm_in_expr_e;

typedef enum vm_out_expr_e {
  VM_OUT_EXPR_RESULT = 0,  // The expression's value (float).
} vm_out_expr_e;

#include "vm_blocks.h"

static bool vm_verify_expr(vm_block_h b) {
  return vm_expr_check(b, vm_expr_ops, VM_EXPR_OP_CNT);
}

static void vm_blk_expr(vm_block_h b) {
  vm_expr_code_t* c = (vm_expr_code_t*)vm_block_get_custom_data(b);

  // Computed on every pass the block is enabled; ENO: the result was written.
  IF_BLOCK_ENABLED(b) {
    float r = 0.0f;
    if (likely(vm_expr_eval_f(b, c, &r))) {
      BLOCK_CALL(VM_OBJ_SET_SCALAR(r, vm_block_get_outputs(b)[0]), b);
      c->rt &= (uint8_t)~VM_EXPR_RT_FAULTED;
      vm_block_set_eno(b, !vm_block_failed(b));
      return;
    }
  }
  vm_block_set_eno(b, false);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_EXPR,
                     .run = vm_blk_expr, .check = vm_verify_expr, .min_in = 0, .max_in = CONFIG_VM_BLOCK_MAX_IN, .min_q = 1, .max_q = 1, .state_len = sizeof(vm_expr_code_t));
