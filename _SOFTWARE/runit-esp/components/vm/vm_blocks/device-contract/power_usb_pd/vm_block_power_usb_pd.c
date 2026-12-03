#include "vm_block_device.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_POWER_USB_PD, 37)  // POWER_USB_PD contract: a USB-PD sink

/*
 *             ----------------
 *  ->EN       |              | ->ENO
 *  (->ARG0)   | POWER_USB_PD | ->RESULT0 (voltage)
 *  (->ARG1)   |              | ->RESULT1 (current)
 *             ----------------
 *
 *  VM_BLK_POWER_USB_PD -- the POWER_USB_PD contract (SYS_POWER_CONTRACT.MD): a USB-PD sink (AP33772S). The operation is in the
 *  state (`op`, PD_OP_*). The engine, the kinds of operation and ENO are in vm_block_device.h.
 *
 *  Operation (op)        Inputs                             Results                      Kind
 *  SET_SETTINGS          voltage mV, current mA             -                            CHANGE
 *  GET_LIMITS            -                                  0: voltage mV, 1: current mA READ
 *
 *  GET_LIMITS is the highest-voltage offer of the source. Not here: LIST_OPTIONS (it answers an array).
 */

#include "sys_power_usb_pd_contract.h"
#include "vm_blocks.h"

_Static_assert(sizeof(CONTRACT_PD_value_OP_SETTINGS_t) == 8 && sizeof(sys_power_usb_pd_limits_t) == 8,
               "a POWER_USB_PD struct changed: update the table of the POWER_USB_PD block");

static const vm_dev_op_t k_ops[] = {
    {.op = CONTRACT_PD_OP_SETTINGS,
     .act = VM_DEV_ACT_CHANGE,
     .result = VM_DEV_R_NONE,
     .nfield = 2,
     .ftype = {VM_DEV_F_U32, VM_DEV_F_U32},
     .scale = {1000.0f, 0}},  // voltage in volts (mV on the wire), current in mA
    {.op = CONTRACT_PD_OP_LIMITS,
     .act = VM_DEV_ACT_READ,
     .result = VM_DEV_R_I32X2,
     .nfield = 0,
     .rscale = {1000.0f, 0}},  // V, mA
};
static const vm_dev_contract_t k_contract = {.ops = k_ops, .count = ARRAY_LEN(k_ops), .naddr = 0};

static bool vm_verify_power_usb_pd(vm_block_h b) {
  return vm_device_check(b, &k_contract);
}

static void vm_blk_power_usb_pd(vm_block_h b) {
  vm_device_run(b, &k_contract);
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_POWER_USB_PD, .run = vm_blk_power_usb_pd, .check = vm_verify_power_usb_pd, .min_in = 0,
                     .max_in = VM_DEV_FIELDS_MAX, .min_q = 0, .max_q = 2, .state_len = sizeof(vm_block_device_data_t));
