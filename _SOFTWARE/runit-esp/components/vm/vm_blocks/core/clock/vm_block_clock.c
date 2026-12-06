#include <string.h>
#include "board_time.h"
#include "vm_blocks.h"
#include "vm_time_unit.h"

/*
 *           -------------
 *  ->EN     |   CLOCK   | ->ENO
 *           |           | ->TIME
 *           |           | ->UPTIME
 *           -------------
 *
 *  VM_BLK_CLOCK -- the board's clocks on every enabled pass:
 *    TIME   the date and time in seconds since 1970 (UTC) plus the state's offset (a time zone), 0 while the board's
 *           clock was never set (board_time_unix_ms: the app sets it);
 *    UPTIME the time since the board started, in whole units of the state's unit (vm_timer_unit_e), real time
 *           (board_time_uptime_us), not the program's clock; held at the largest i32.
 *  ENO: the board's clock is set. Not enabled: the outputs keep their values, ENO off.
 */

typedef enum vm_out_clock_e {
  VM_OUT_CLOCK_TIME   = 0,
  VM_OUT_CLOCK_UPTIME = 1,
} vm_out_clock_e;

typedef struct __attribute__((aligned(4))) {
  int16_t offset_min;  // Added to TIME, minutes (a time zone): VM_CLOCK_OFFSET_MIN .. VM_CLOCK_OFFSET_MAX
  uint8_t unit;        // The unit of UPTIME (vm_timer_unit_e)
  uint8_t _pad;
} vm_block_clock_data_t;

_Static_assert(sizeof(vm_block_clock_data_t) == 4, "vm_block_clock_data_t must be 4 bytes");
_Static_assert(offsetof(vm_block_clock_data_t, unit) == 2, "unit must be at offset 2");

/* The time zones there are: UTC-12:00 .. UTC+14:00. */
#define VM_CLOCK_OFFSET_MIN (-720)
#define VM_CLOCK_OFFSET_MAX 840

static bool vm_verify_clock(vm_block_h b) {
  vm_block_clock_data_t d;
  memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
  return d.offset_min >= VM_CLOCK_OFFSET_MIN && d.offset_min <= VM_CLOCK_OFFSET_MAX && d.unit < VM_TIMER_UNIT_CNT;
}

/* Pure: TIME for the board's UTC ms (0: never set) and the offset. */
static int32_t vm_clock_time(uint64_t unix_ms, int16_t offset_min) {
  if (unix_ms == 0u) {
    return 0;
  }
  const int64_t s = (int64_t)(unix_ms / 1000u) + (int64_t)offset_min * 60;
  return s > INT32_MAX ? INT32_MAX : (int32_t)s;
}

/* Pure: UPTIME in whole units, held at the largest i32. */
static int32_t vm_clock_uptime(uint64_t uptime_us, uint8_t unit) {
  const uint64_t n = uptime_us / 1000u / vm_timer_unit_scale_ms(unit);
  return n > (uint64_t)INT32_MAX ? INT32_MAX : (int32_t)n;
}

static void vm_blk_clock(vm_block_h b) {
  IF_BLOCK_ENABLED(b) {
    vm_block_clock_data_t d;
    memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
    const uint64_t unix_ms = board_time_unix_ms();
    if (b->cfg.q_cnt > VM_OUT_CLOCK_TIME) {
      BLOCK_CALL(VM_OBJ_SET_SCALAR(vm_clock_time(unix_ms, d.offset_min), vm_block_get_outputs(b)[VM_OUT_CLOCK_TIME]),
                 b);
    }
    if (b->cfg.q_cnt > VM_OUT_CLOCK_UPTIME) {
      BLOCK_CALL(VM_OBJ_SET_SCALAR(vm_clock_uptime(board_time_uptime_us(), d.unit),
                                   vm_block_get_outputs(b)[VM_OUT_CLOCK_UPTIME]),
                 b);
    }
    vm_block_set_eno(b, unix_ms != 0u && !vm_block_failed(b));
    return;
  }
  vm_block_set_eno(b, false);
}

// Clock
VM_BLOCK_TYPE_DEFINE(VM_BLK_CLOCK, 18, .run = vm_blk_clock, .check = vm_verify_clock, .max_q = 2,
                     .state_len = sizeof(vm_block_clock_data_t));
