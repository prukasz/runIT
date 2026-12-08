#include <float.h>
#include <math.h>
#include <string.h>
#include "vm_blocks.h"

/*
 *              -------------
 *  ->EN        |           | ->ENO
 *  ->VARIABLE  | INCREMENT |
 * (->BY)       |           |
 *              -------------
 *
 *  VM_BLK_INCREMENT -- EN -> VARIABLE = VARIABLE + BY (or - BY), on every pass the block is enabled.
 *  The variable is read and written in place, in its own type. BY is the `step` constant while the pin is unwired.
 *  An integer variable takes the step rounded and holds at the ends of its type; a float holds at the largest float.
 *  A step that is not a number counts as 0.
 */

typedef enum {
  VM_INC_UP = 0,  // Adds the step
  VM_INC_DOWN,  // Subtracts the step
  VM_INC_DIR_CNT
} vm_inc_dir_e;

typedef struct __attribute__((aligned(4))) {
  float   step;  // What is added (or subtracted) while BY is unwired
  uint8_t dir;  // vm_inc_dir_e
  uint8_t _pad[3];
} vm_block_increment_data_t;

_Static_assert(sizeof(vm_block_increment_data_t) == 8, "vm_block_increment_data_t must be 8 bytes");

typedef enum vm_in_increment_e {
  VM_IN_INC_VARIABLE = 0,  // The variable changed in place.
  VM_IN_INC_BY,  // The step. Unwired: the step constant.
} vm_in_increment_e;

static bool vm_verify_increment(vm_block_h b) {
  vm_block_increment_data_t d;
  memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
  return isfinite(d.step) && d.dir < VM_INC_DIR_CNT;
}

// The next value of an integer variable: `cur` moved by the step rounded, held to [lo, hi].
static int64_t vm_inc_int(int64_t cur, float step, int64_t lo, int64_t hi) {
  const float r = roundf(step);  // finite: |step| is far below 2^63
  const int64_t s = r >= 0x1p40f ? ((int64_t)1 << 40) : r <= -0x1p40f ? -((int64_t)1 << 40) : (int64_t)r;
  const int64_t n = cur + s;
  return n < lo ? lo : n > hi ? hi : n;
}

static err_h vm_inc_apply(const vm_accessor_t* var, float step) {
  vm_obj_payload_t p;
  ERR_TRY(vm_acc_scalar(var, &p));
  switch ((vm_obj_t_e)p.type) {
    case VM_OBJ_F: {
      const float n = *(const float*)p.ptr + step;
      const float held = isnan(n) ? *(const float*)p.ptr : n > FLT_MAX ? FLT_MAX : n < -FLT_MAX ? -FLT_MAX : n;
      return VM_OBJ_SET_SCALAR_USR(held, var);
    }
    case VM_OBJ_I32: {
      const int32_t n = (int32_t)vm_inc_int(*(const int32_t*)p.ptr, step, INT32_MIN, INT32_MAX);
      return VM_OBJ_SET_SCALAR_USR(n, var);
    }
    default: {  // U32, U8, B, STR: an unsigned number, held at 0 and the top of U32 (the store holds U8 at 255)
      const uint32_t n = (uint32_t)vm_inc_int(vm_get_as_u32((vm_obj_t_e)p.type, p.ptr), step, 0, UINT32_MAX);
      return VM_OBJ_SET_SCALAR_USR(n, var);
    }
  }
}

static void vm_blk_increment(vm_block_h b) {
  const vm_block_increment_data_t* d = (const vm_block_increment_data_t*)vm_block_get_custom_data(b);

  IF_BLOCK_ENABLED(b) {
    float step = 0.0f;
    if (vm_block_check(b, VM_BLOCK_GET_PARAM(step, b, VM_IN_INC_BY, d->step))) {
      if (isnan(step)) step = 0.0f;
      BLOCK_CALL(vm_inc_apply(vm_block_get_inputs(b)[VM_IN_INC_VARIABLE], d->dir == VM_INC_DOWN ? -step : step), b);
    }
    vm_block_set_eno(b, !vm_block_failed(b));
    return;
  }
  vm_block_set_eno(b, false);
}

// Increment
VM_BLOCK_TYPE_DEFINE(VM_BLK_INCREMENT, 20, .run = vm_blk_increment, .check = vm_verify_increment, .max_in = 2,
                     .required_in = 0x1u, .state_len = sizeof(vm_block_increment_data_t));
