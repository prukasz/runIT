#include "vm_expr_core.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_EXPR_BIT, 2)  // Bit Expression

/*
 *  VM_BLK_EXPR_BIT -- evaluates a bitwise formula over its inputs (uint32): custom_data bytecode on a stack machine, the result to output 0.
 *  The bytecode, its opcodes and the evaluator are shared with the other expression block: vm_expr_core.h.
 */

typedef enum vm_in_expr_bit_e {
  VM_IN_EXPR_BIT_PIN_ANY = 0,  // Read by the IN opcode; any number, only the ones the code names are read.
} vm_in_expr_bit_e;

typedef enum vm_out_expr_bit_e {
  VM_OUT_EXPR_BIT_RESULT = 0,  // The expression's value (u32).
} vm_out_expr_bit_e;

#include "vm_blocks.h"

static bool vm_verify_expr_bit(vm_block_h b) {
  return vm_expr_check(b, vm_bit_ops, VM_BIT_OP_CNT);
}

static void vm_blk_expr_bit(vm_block_h b) {
  vm_expr_code_t* c = (vm_expr_code_t*)vm_block_get_custom_data(b);

  // Computed on every pass the block is enabled; ENO: the result was written.
  IF_BLOCK_ENABLED(b) {
    uint32_t r = 0;
    if (likely(vm_expr_eval_bit(b, c, &r))) {
      BLOCK_CALL(VM_OBJ_SET_SCALAR(r, vm_block_get_outputs(b)[0]), b);
      c->rt &= (uint8_t)~VM_EXPR_RT_FAULTED;
      vm_block_set_eno(b, !vm_block_failed(b));
      return;
    }
  }
  vm_block_set_eno(b, false);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_EXPR_BIT,
                     .run = vm_blk_expr_bit, .check = vm_verify_expr_bit, .min_in = 0, .max_in = CONFIG_VM_BLOCK_MAX_IN, .min_q = 1, .max_q = 1, .state_len = sizeof(vm_expr_code_t));
