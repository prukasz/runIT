#include "vm_block_device.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_POWER_SUPPLY, 36)  // POWER_SUPPLY contract: a power mux

/*
 *             ---------------
 *  ->EN       |             | ->ENO
 *  (->SOURCE) | POWER_SUPPLY| ->RESULT
 *             ---------------
 *
 *  VM_BLK_POWER_SUPPLY -- the POWER_SUPPLY contract (SYS_POWER_CONTRACT.MD): a power mux, two switched sources into one load.
 *  At most one source is on; a change switches the old one off first and the new one on after the device's delay.
 *  The operation is in the state (`op`, SUPPLY_OP_*). The engine, the kinds of operation, the idle operation and
 *  ENO are in vm_block_device.h.
 *
 *  Operation (op)        Input                              Result            Kind
 *  SELECT                source: 0 off, 1 A, 2 B            -                 CHANGE
 *  GET_SOURCE            -                                  u8 source on      READ
 *
 *  Idle: `idle_op` SELECT with `idle_k[0]` 0 switches the load off when the block is not enabled.
 */

#include "sys_power_supply_contract.h"
#include "vm_blocks.h"

_Static_assert(sizeof(CONTRACT_SUPPLY_value_OP_SOURCE_t) == 1,
               "the POWER_SUPPLY SOURCE argument struct changed: update the table");

static const vm_dev_op_t k_ops[] = {
    VM_DEV_OP(CONTRACT_SUPPLY_OP_SOURCE, VM_DEV_ACT_CHANGE, VM_DEV_R_NONE, 1, VM_DEV_F_U8),
    {.op = CONTRACT_SUPPLY_OP_SOURCE, .act = VM_DEV_ACT_READ, .result = VM_DEV_R_U8, .nfield = 0},
};
static const vm_dev_contract_t k_contract = {.ops = k_ops, .count = ARRAY_LEN(k_ops), .naddr = 0};

static bool vm_verify_power_supply(vm_block_h b) {
  return vm_device_check(b, &k_contract);
}

static void vm_blk_power_supply(vm_block_h b) {
  vm_device_run(b, &k_contract);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_POWER_SUPPLY, .run = vm_blk_power_supply, .check = vm_verify_power_supply, .min_in = 0,
                     .max_in = VM_DEV_FIELDS_MAX, .min_q = 0, .max_q = 1, .state_len = sizeof(vm_block_device_data_t));
