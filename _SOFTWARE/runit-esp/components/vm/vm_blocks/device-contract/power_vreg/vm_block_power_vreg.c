#include "vm_block_device.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_POWER_VREG, 35)  // POWER_VREG contract: an adjustable regulator

/*
 *             ---------------
 *  ->EN       |             | ->ENO
 *  (->ARG0)   | POWER_VREG  |
 *             ---------------
 *
 *  VM_BLK_POWER_VREG -- the POWER_VREG contract (SYS_POWER_CONTRACT.MD): an adjustable regulator with one output (TPS55289 rail).
 *  The operation is in the state (`op`, VREG_OP_*); its single argument is input 0. The engine, the kinds of
 *  operation, the idle operation and ENO are in vm_block_device.h.
 *
 *  Operation (op)        Input                  Kind
 *  SET_ENABLE            enable (0 / 1)         CHANGE
 *  SET_VOLTAGE           wanted voltage, mV     CHANGE
 *  SET_CURRENT           current limit, mA      CHANGE
 *
 *  The regulator keeps voltage and limit while the output is off. The power manager guards these calls like the
 *  remote ones (budget): a refusal is the call's error. SET_ENABLE and a higher SET_VOLTAGE return at once: wait for
 *  the contract's READY event (ON_EVENT) before using the rail. Idle: `idle_op` SET_ENABLE with `idle_k[0]` 0 switches
 *  the output off when the block is not enabled.
 */

#include "sys_power_vreg_contract.h"
#include "vm_blocks.h"

_Static_assert(sizeof(CONTRACT_VREG_value_OP_ENABLE_t) == 1 && sizeof(CONTRACT_VREG_value_OP_VOLTAGE_t) == 4 &&
                   sizeof(CONTRACT_VREG_value_OP_CURRENT_t) == 4,
               "a POWER_VREG op's argument struct changed: update the table of the POWER_VREG block");

static const vm_dev_op_t k_ops[] = {
    VM_DEV_OP(CONTRACT_VREG_OP_ENABLE, VM_DEV_ACT_CHANGE, VM_DEV_R_NONE, 1, VM_DEV_F_B),
    {.op = CONTRACT_VREG_OP_VOLTAGE,
     .act = VM_DEV_ACT_CHANGE,
     .result = VM_DEV_R_NONE,
     .nfield = 1,
     .ftype = {VM_DEV_F_U32},
     .scale = {1000.0f}},  // voltage in volts (mV on the wire)
    VM_DEV_OP(CONTRACT_VREG_OP_CURRENT, VM_DEV_ACT_CHANGE, VM_DEV_R_NONE, 1, VM_DEV_F_U32),
};
static const vm_dev_contract_t k_contract = {.ops = k_ops, .count = ARRAY_LEN(k_ops), .naddr = 0};

static bool vm_verify_power_vreg(vm_block_h b) {
  return vm_device_check(b, &k_contract);
}

static void vm_blk_power_vreg(vm_block_h b) {
  vm_device_run(b, &k_contract);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_POWER_VREG, .run = vm_blk_power_vreg, .check = vm_verify_power_vreg, .min_in = 0,
                     .max_in = VM_DEV_FIELDS_MAX, .min_q = 0, .max_q = 0, .state_len = sizeof(vm_block_device_data_t));
