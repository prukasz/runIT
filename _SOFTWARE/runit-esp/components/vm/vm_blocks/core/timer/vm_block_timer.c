#include <string.h>
#include "vm_block_helpers.h"
#include "vm_time_unit.h"
#include "vm_exec.h"

VM_BLOCK_TYPE_DECLARE(VM_BLK_TIMER, 9)  // Timer

/*
 *           -------------
 *  ->EN     |   TIMER   | ->ENO
 *  ->PT     | (TON/TOF/ | ->ET
 *           |    TP)    |
 *           -------------
 *
 *  VM_BLK_TIMER -- IEC standard timer (TON, TOF, TP, plus inverted variants).
 *  Computes the output Q (published as ENO) and elapsed time ET from the enable EN (the timer's input) and preset duration PT.
 *  Time base is load-configurable: ms (0), s (1), min (2), hr (3).
 */

typedef enum {
  VM_TIMER_TON      = 0,  // The output turns on after the preset time
  VM_TIMER_TOF      = 1,  // The output turns off after the preset time
  VM_TIMER_TP       = 2,  // The output is on for the preset time
  VM_TIMER_TON_INV  = 3,  // On-delay with the output inverted
  VM_TIMER_TOF_INV  = 4,  // Off-delay with the output inverted
  VM_TIMER_TP_INV   = 5,  // Pulse with the output inverted
  VM_TIMER_MODE_CNT = 6,
} vm_timer_mode_e;

#define VM_TIMER_F_INITIALIZED (1u << 0)
#define VM_TIMER_F_RUNNING     (1u << 1)
#define VM_TIMER_F_PREV_IN     (1u << 2)
#define VM_TIMER_F_INVERTED    (1u << 3)

typedef struct __attribute__((aligned(8))) {
  uint8_t  mode;  // How the timer behaves: on-delay, off-delay or pulse, and their inverted versions
  uint8_t  flags;  // Option bits: only the inverted-output bit (VM_TIMER_F_INVERTED, 0x08) is set by the app
  uint8_t  time_base;  // Unit of the preset and of the elapsed time
  uint8_t  _pad1;
  uint32_t _pad2;
  uint32_t pt;
  uint64_t start_ms;
  uint32_t elapsed;
} vm_block_timer_data_t;

_Static_assert(sizeof(vm_block_timer_data_t) == 32, "vm_block_timer_data_t must be 32 bytes");
_Static_assert(offsetof(vm_block_timer_data_t, time_base) == 2, "time_base must be at offset 2");
_Static_assert(offsetof(vm_block_timer_data_t, pt) == 8, "pt must be at offset 8");
_Static_assert(offsetof(vm_block_timer_data_t, start_ms) == 16, "start_ms must be at offset 16");
_Static_assert(offsetof(vm_block_timer_data_t, elapsed) == 24, "elapsed must be at offset 24");

/**
 * @brief Initialize timer configuration in block custom data.
 */
static inline void vm_block_timer_init_data(void* buffer, vm_timer_mode_e mode, uint32_t pt, bool inverted) {
  const vm_block_timer_data_t data = {
      .mode = (uint8_t)mode,
      .time_base = (uint8_t)VM_TIMER_UNIT_MS,
      .pt = pt,
      .flags = inverted ? VM_TIMER_F_INVERTED : 0,
  };
  memcpy(buffer, &data, sizeof(data));
}

static inline void vm_block_timer_init_data_ex(void* buffer, vm_timer_mode_e mode, vm_timer_unit_e unit, uint32_t pt, bool inverted) {
  const vm_block_timer_data_t data = {
      .mode = (uint8_t)mode,
      .time_base = (uint8_t)unit,
      .pt = pt,
      .flags = inverted ? VM_TIMER_F_INVERTED : 0,
  };
  memcpy(buffer, &data, sizeof(data));
}

typedef enum vm_in_timer_e {
  VM_IN_TIMER_PT = 0,  // The preset time, in the chosen time unit.
} vm_in_timer_e;

typedef enum vm_out_timer_e {
  VM_OUT_TIMER_ET = 0,  // Time elapsed, in the chosen time unit.
} vm_out_timer_e;

#include <string.h>
#include "vm_blocks.h"

static bool vm_timer_elapsed(vm_block_timer_data_t* d, uint32_t pt, uint64_t now) {
  const uint64_t scale = vm_timer_unit_scale_ms(d->time_base);
  const uint64_t pt_ms_total = (uint64_t)pt * scale;
  const uint64_t elapsed = now >= d->start_ms ? now - d->start_ms : 0;
  if (elapsed >= pt_ms_total) {
    d->elapsed = pt;
    return true;
  }
  d->elapsed = (uint32_t)(elapsed / scale);
  return false;
}

static void vm_timer_start(vm_block_timer_data_t* d, uint64_t now) {
  d->flags |= VM_TIMER_F_RUNNING;
  d->start_ms = now;
  d->elapsed = 0;
}

/* Pure state transition: no accessors, outputs, clock reads, or diagnostics. */
static bool vm_timer_step(vm_block_timer_data_t* d, bool in_val, uint32_t pt, uint64_t now) {
  const bool first_scan = !(d->flags & VM_TIMER_F_INITIALIZED);
  const bool prev_in = (d->flags & VM_TIMER_F_PREV_IN) != 0;
  bool q = false;

  // Preserve wire aliases: an inverted mode and the inversion flag combine by XOR.
  const uint8_t base_mode = d->mode % 3u;
  const bool invert = (d->mode >= VM_TIMER_TON_INV) != ((d->flags & VM_TIMER_F_INVERTED) != 0);

  switch (base_mode) {
    case VM_TIMER_TON: {
      if (in_val) {
        if (first_scan || !(d->flags & VM_TIMER_F_RUNNING)) {
          vm_timer_start(d, now);
        } else {
          (void)vm_timer_elapsed(d, pt, now);
        }
        q = (d->elapsed >= pt);
      } else {
        d->flags &= ~VM_TIMER_F_RUNNING;
        d->elapsed = 0;
        q = false;
      }
      break;
    }

    case VM_TIMER_TOF: {
      if (in_val) {
        d->flags &= ~VM_TIMER_F_RUNNING;
        d->elapsed = 0;
        q = true;
      } else {
        if (!first_scan && prev_in) {
          // 1 -> 0 transition: start off-delay timing
          vm_timer_start(d, now);
          q = (pt > 0);
        } else if (d->flags & VM_TIMER_F_RUNNING) {
          if (vm_timer_elapsed(d, pt, now)) {
            d->flags &= ~VM_TIMER_F_RUNNING;
            q = false;
          } else {
            q = true;
          }
        } else {
          d->elapsed = pt;
          q = false;
        }
      }
      break;
    }

    case VM_TIMER_TP: {
      if (!first_scan && !prev_in && in_val && !(d->flags & VM_TIMER_F_RUNNING)) {
        // 0 -> 1 rising edge trigger
        vm_timer_start(d, now);
        q = (pt > 0);
      } else if (d->flags & VM_TIMER_F_RUNNING) {
        if (vm_timer_elapsed(d, pt, now)) {
          d->flags &= ~VM_TIMER_F_RUNNING;
          q = false;
        } else {
          q = true;
        }
      } else {
        d->elapsed = 0;
        q = false;
      }
      break;
    }

    default:
      break;
  }

  // Record history
  d->flags |= VM_TIMER_F_INITIALIZED;
  if (in_val) {
    d->flags |= VM_TIMER_F_PREV_IN;
  } else {
    d->flags &= ~VM_TIMER_F_PREV_IN;
  }

  // Apply optional inversion
  if (invert) {
    q = !q;
  }

  return q;
}

static bool vm_verify_timer(vm_block_h b) {
  vm_block_timer_data_t d;
  memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
  return d.mode < VM_TIMER_MODE_CNT && d.time_base < VM_TIMER_UNIT_CNT;
}

/* EN is the timer's input. A disabled pass still runs the step with a false signal, so TOF and TP finish on their own,
   while TON resets. Q is ENO, held as a level; ET is a value write. */
static void vm_blk_timer(vm_block_h b) {
  vm_block_timer_data_t state;
  memcpy(&state, vm_block_get_custom_data(b), sizeof(state));
  uint32_t pt = 0;
  if (!vm_block_check(b, VM_BLOCK_GET_PARAM(pt, b, VM_IN_TIMER_PT, state.pt))) {
    // case when error or non activated
    vm_block_set_eno(b, false);
    return;
  }
  const uint64_t now = vm_now_ms();  // program time, latched at the top of the pass; never 0 inside a pass
  const bool q = vm_timer_step(&state, vm_block_is_enabled(b), pt, now);
  memcpy(vm_block_get_custom_data(b), &state, sizeof(state));
  vm_block_set_eno(b, q);
  if (b->cfg.q_cnt > VM_OUT_TIMER_ET) {
    BLOCK_CALL(VM_OBJ_SET_SCALAR(state.elapsed, vm_block_get_outputs(b)[VM_OUT_TIMER_ET]), b);
  }
}

VM_BLOCK_TYPE_DEFINE(VM_BLK_TIMER,
                     .run = vm_blk_timer, .check = vm_verify_timer, .min_in = 0, .max_in = 1, .min_q = 0, .max_q = 1, .state_len = sizeof(vm_block_timer_data_t));
