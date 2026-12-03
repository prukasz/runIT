#pragma once
#include "vm_block_helpers.h"

/*
 *           -------------
 *  ->EN     |  RANDOM   | ->ENO
 *           |           | ->Y
 *           -------------
 *
 *  VM_BLK_RANDOM -- a new random Y on every enabled pass, from the hardware generator (esp_random):
 *    a number: Y in [min, max), evenly spread (max itself only when min == max);
 *    whole numbers (`whole`): Y one of the whole numbers in [min, max], ends included, each as likely.
 *  The ends are constants of the state (floats). Not enabled: Y keeps its value, ENO off.
 */

typedef enum vm_out_random_e {
  VM_OUT_RANDOM_Y = 0,
} vm_out_random_e;

typedef struct __attribute__((aligned(4))) {
  float min;      // The lowest value Y takes
  float max;      // The highest (a number: never quite reached); not below min
  uint8_t whole;  // 1: Y is a whole number in [min, max] (there must be one); 0: any number in [min, max)
  uint8_t _pad[3];
} vm_block_random_data_t;

_Static_assert(sizeof(vm_block_random_data_t) == 12, "vm_block_random_data_t must be 12 bytes");
_Static_assert(offsetof(vm_block_random_data_t, whole) == 8, "whole must be at offset 8");

/* Load-time check of the ends (finite, min <= max, a whole number between them when `whole`); the body. */
bool vm_verify_random(vm_block_h b);
void vm_blk_random(vm_block_h b);
