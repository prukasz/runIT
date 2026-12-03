#include "vm_block_device.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_POWER_MONITOR, 34)  // POWER_MONITOR contract: measured channels

/*
 *            ----------------
 *  ->EN      |              | ->ENO
 *  (->CH)    | POWER_MONITOR| ->RESULT
 *  (->ARG1)  |              |
 *            ----------------
 *
 *  VM_BLK_POWER_MONITOR -- the POWER_MONITOR contract (SYS_POWER_CONTRACT.MD): the measured channels of a monitor (INA3221).
 *  The operation is in the state (`op`, PMON_OP_*); its argument fields are the inputs, the first is the channel. The
 *  engine, the kinds of operation and ENO are in vm_block_device.h.
 *
 *  Operation (op)        Inputs                          Result   Kind
 *  GET_VOLTAGE           channel                         i32 mV   READ
 *  GET_CURRENT           channel                         i32 mA   READ
 *  GET_POWER             channel                         i32 mW   READ
 *  SET_ALERT             channel, alert, threshold mA    -        CHANGE
 *
 *  A reading is asked on every enabled pass: gate it with PERIODIC to ask less often.
 */

#include "sys_power_monitor_contract.h"
#include "vm_blocks.h"

_Static_assert(sizeof(CONTRACT_PMON_key_OP_VOLTAGE_t) == 1 && sizeof(CONTRACT_PMON_key_OP_CURRENT_t) == 1 &&
                   sizeof(CONTRACT_PMON_key_OP_POWER_t) == 1 && sizeof(CONTRACT_PMON_value_OP_ALERT_t) == 6,
               "a POWER_MONITOR op's argument struct changed: update the table of the POWER_MONITOR block");

static const vm_dev_op_t k_ops[] = {
    {.op = CONTRACT_PMON_OP_VOLTAGE,
     .act = VM_DEV_ACT_READ,
     .result = VM_DEV_R_I32,
     .nfield = 1,
     .ftype = {VM_DEV_F_U8},
     .rscale = {1000.0f}},  // channel; the voltage out in volts (mV on the wire)
    VM_DEV_OP(CONTRACT_PMON_OP_CURRENT, VM_DEV_ACT_READ, VM_DEV_R_I32, 1, VM_DEV_F_U8),
    VM_DEV_OP(CONTRACT_PMON_OP_POWER, VM_DEV_ACT_READ, VM_DEV_R_I32, 1, VM_DEV_F_U8),
    VM_DEV_OP(CONTRACT_PMON_OP_ALERT, VM_DEV_ACT_CHANGE, VM_DEV_R_NONE, 3, VM_DEV_F_U8, VM_DEV_F_U8, VM_DEV_F_I32),
};
static const vm_dev_contract_t k_contract = {.ops = k_ops, .count = ARRAY_LEN(k_ops), .naddr = 1};

static bool vm_verify_power_monitor(vm_block_h b) {
  return vm_device_check(b, &k_contract);
}

static void vm_blk_power_monitor(vm_block_h b) {
  vm_device_run(b, &k_contract);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_POWER_MONITOR, .run = vm_blk_power_monitor, .check = vm_verify_power_monitor, .min_in = 0,
                     .max_in = VM_DEV_FIELDS_MAX, .min_q = 0, .max_q = 1, .state_len = sizeof(vm_block_device_data_t));
