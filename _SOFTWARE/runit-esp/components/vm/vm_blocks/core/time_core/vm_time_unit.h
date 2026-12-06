#pragma once
#include <stdint.h>

/* The time units of the blocks that count time (TIMER, PERIODIC, CLOCK): the unit of a preset or an uptime, and its
 * length in ms. */

//#ref-enum @alias Time Unit
typedef enum {
  VM_TIMER_UNIT_MS  = 0,  //@alias Milliseconds @description 1 ms
  VM_TIMER_UNIT_SEC = 1,  //@alias Seconds @description 1,000 ms
  VM_TIMER_UNIT_MIN = 2,  //@alias Minutes @description 60,000 ms
  VM_TIMER_UNIT_HR  = 3,  //@alias Hours @description 3,600,000 ms
  VM_TIMER_UNIT_CNT = 4,
} vm_timer_unit_e;

static inline uint64_t vm_timer_unit_scale_ms(uint8_t unit) {
  switch (unit) {
    case VM_TIMER_UNIT_SEC: return 1000ULL;
    case VM_TIMER_UNIT_MIN: return 60000ULL;
    case VM_TIMER_UNIT_HR:  return 3600000ULL;
    case VM_TIMER_UNIT_MS:
    default:                return 1ULL;
  }
}
