#include "vm_exec.h"
#include "kconfig/vm_core.h"
#include "esp_log.h"
#include "vm_errors.h"
#include "utils.h"
#include "board_timer.h"
#include "vm_block.h"
#include "vm_event.h"
#include "vm_events.h"
#include "vm_override.h"
#include "vm_retain.h"
#include "sys_actions.h"
#include "vm_stats.h"
#include "vm_store.h"


static const char* TAG = "vm_exec";

/* The task runs on core CONFIG_VM_EXEC_TASK_CORE so a tight pass cannot starve BLE on core 0.
   Priority sits above the idle task and below the drivers and the BLE host --
   a late pass is a late pass, a late radio is a dropped connection. */

U_TASK_DEFINE(vm_exec_task_h, 6144);

static struct {
  volatile vm_run_mode_e mode;
  uint8_t span_depth;
  vm_block_h current_block;
  vm_span_t child_bounds;
  bool program_locked;
  volatile bool pass_active;
  volatile bool cancel;
  bool stop_requested;
  TaskHandle_t pass_task;
  vm_exec_fault_status_t fault;
  bool waiting;
  vm_run_mode_e resume;
  volatile bool save_req;     // the retained values to be saved once no pass runs (vm_exec_request_retain_save)
  volatile uint8_t cause;     // vm_event_cause_e of the last mode change asked for (STATE's cause)
  vm_run_mode_e published;    // the mode the last STATE told (VM task only)
} s_exec;

/* Starts non-zero, so it stays out of s_exec (which stays in .bss). */
static struct {
  uint16_t next_block;
  vm_run_mode_e selected;
  volatile uint16_t wd_quiet;  // set by the watchdog sampler, cleared by the pass
} s_exec_preset = {.next_block = UINT16_MAX, .selected = VM_RUN_RUNNING, .wd_quiet = VM_ID_NONE};

static portMUX_TYPE s_program_mux = portMUX_INITIALIZER_UNLOCKED;

// A mode in which no pass starts by itself: paused, or waiting for the operator's next step.
static inline bool mode_waits(vm_run_mode_e mode) {
  return mode == VM_RUN_FROZEN || mode == VM_RUN_SCAN || mode == VM_RUN_BLOCK;
}

// The stop takes effect: STOPPED, the request and the cancel it raised are done with.
static void enter_stopped_locked(void) {
  s_exec.mode = VM_RUN_STOPPED;
  s_exec.stop_requested = false;
  s_exec.cancel = false;
}

// A start command: the mode the operator chose, a stop still pending is dropped.
static void select_mode_locked(vm_run_mode_e mode) {
  s_exec.stop_requested = s_exec.cancel = false;
  s_exec_preset.selected = s_exec.mode = mode;
}

static void request_stop_locked(void) {
  s_exec.stop_requested = true;
  s_exec.cancel = true;
  if (!s_exec.pass_active && !s_exec.program_locked) {
    enter_stopped_locked();
    s_exec.waiting = false;
    s_exec_preset.next_block = UINT16_MAX;
  }
}

static bool caller_owns_active_pass(void) {
  TaskHandle_t caller = xTaskGetCurrentTaskHandle();
  portENTER_CRITICAL(&s_program_mux);
  bool owns = s_exec.pass_active && s_exec.pass_task == caller;
  portEXIT_CRITICAL(&s_program_mux);
  return owns;
}

static void wait_for_quiescence(void) {
  for (;;) {
    portENTER_CRITICAL(&s_program_mux);
    bool quiescent = !s_exec.pass_active && !s_exec.waiting;
    portEXIT_CRITICAL(&s_program_mux);
    if (quiescent) return;
    vTaskDelay(1);
  }
}

/* Cancel at a block boundary and wait for the stack to release all handles
   before the loader can replace the program. The caller/task check covers
   both the supervisor and a task executing vm_exec_pass() directly. */
err_h vm_exec_program_lock(vm_run_mode_e* out_previous) {
  ERR_CHECK(out_previous != NULL, ERR_NULL_PTR);
  if (caller_owns_active_pass()) {
    return ERR_NEW(ERR_VM_EXEC_SELF_BARRIER, .operation = 1);
  }

  for (;;) {
    portENTER_CRITICAL(&s_program_mux);
    if (!s_exec.program_locked) {
      s_exec.program_locked = true;
      *out_previous = s_exec.mode;
      s_exec.cancel = true;
      portEXIT_CRITICAL(&s_program_mux);
      break;
    }
    portEXIT_CRITICAL(&s_program_mux);
    vTaskDelay(1);
  }

  wait_for_quiescence();
  portENTER_CRITICAL(&s_program_mux);
  s_exec.mode = VM_RUN_STOPPED;
  portEXIT_CRITICAL(&s_program_mux);
  return NULL;
}

/* Wakes the supervisor from its wait for the next pass: a new mode is seen at once, not at the end of the period. */
static void wake_supervisor(void) {
  if (vm_exec_task_h != NULL) xTaskNotifyGive(vm_exec_task_h);
}

void vm_exec_program_unlock(vm_run_mode_e mode) {
  portENTER_CRITICAL(&s_program_mux);
  if (s_exec.stop_requested || s_exec.fault.latched) {
    enter_stopped_locked();
  } else {
    s_exec.mode = mode;
    s_exec.cancel = false;
  }
  s_exec.program_locked = false;
  portEXIT_CRITICAL(&s_program_mux);
  wake_supervisor();
}

/* Block watchdog: published (seq << 16) | block_id sampled periodically by a board timer (the timers' task). A block reported
   hung stays quiet (s_exec_preset.wd_quiet) until one of its calls finishes within the period, or the program starts again:
   a block slow on every pass is one report, not one per pass. */
static struct {
  volatile uint32_t word;  // (seq << 16) | block index; 0 = idle
  uint16_t seq;
  board_timer_t timer;
  uint32_t last;
  bool reported;        // sampler-owned
  volatile bool rearm;  // a start asked for it: the pass clears the episodes (vm_block_report_error)
} s_wd;

static __always_inline void wd_enter(uint16_t blk_id) {
  if (++s_wd.seq == 0) ++s_wd.seq;  // block 0 must never publish the idle sentinel
  s_wd.word = ((uint32_t)s_wd.seq << 16) | blk_id;
}

static __always_inline void wd_leave(void) {
  s_wd.word = 0;
}

static void wd_sample(void* arg) {
  (void)arg;
  uint32_t cur = s_wd.word;
  if (cur != s_wd.last) s_wd.reported = false;
  if (cur != 0 && cur == s_wd.last && !s_wd.reported) {
    s_wd.reported = true;
    const uint16_t blk = (uint16_t)(cur & 0xFFFFu);
    if (blk != s_exec_preset.wd_quiet) {
      s_exec_preset.wd_quiet = blk;
      err_report(ERR_NEW(ERR_VM_EXEC_BLOCK_HUNG, .block_idx = blk, .ms = CONFIG_VM_EXEC_BLOCK_WD_MS));
      err_report(SYS_EVENT_PUBLISH_DEFER(VM_EV_HUNG, 0, blk, .block = blk));
    }
  }
  s_wd.last = cur;
}

void vm_exec_report(err_h chain) {
  const uint32_t timed = s_wd.word;
  wd_leave();
  err_report(chain);
  if (timed) wd_enter((uint16_t)timed);
}

// Start of a pass after a start command: every block reports its next failure, and a quiet block its next stall.
static void rearm(void) {
  s_wd.rearm = false;
  s_exec_preset.wd_quiet = VM_ID_NONE;
  for (uint16_t i = 0; i < g_vm_store.reg[VM_REG_BLK].count; i++) {
    vm_block_h b = vm_block_get_by_id(i);
    if (b) b->cfg.rt &= (uint8_t)~VM_BLK_RT_REPORTED;
  }
}

static vm_exec_hooks_t s_hooks[VM_EXEC_HOOKS_MAX];  // added at the start, read by the VM task and the loader
static uint32_t s_hooks_n;

err_h vm_exec_add_hooks(vm_exec_hooks_t hooks) {
  ERR_CHECK(s_hooks_n < VM_EXEC_HOOKS_MAX, ERR_FULL, .max = VM_EXEC_HOOKS_MAX);
  s_hooks[s_hooks_n++] = hooks;
  return NULL;
}

void vm_exec_hooks_reset(void) {
  for (uint32_t i = 0u; i < s_hooks_n; i++) {
    if (s_hooks[i].reset != NULL) s_hooks[i].reset();
  }
}

// The window of the writes closes first, so every hook (and the retained values after them) reads the same changes.
static void sample(void) {
  vm_obj_pass_close();
  for (uint32_t i = 0u; i < s_hooks_n; i++) {
    if (s_hooks[i].sample != NULL) s_hooks[i].sample();
  }
}

// Records are queued on the router, never run on this task (vm_exec.h).
err_h vm_exec_request_action(uint32_t id) {
  return sys_actions_request(id, false);
}

/* ==========================================================================
   The pass
   ========================================================================== */

/* Overflow reporting stays outside block dispatch. */
static void report_event_overflow(void) {
  err_h e = vm_event_take_overflow();
  if (unlikely(e != NULL)) err_report(e);
}

bool vm_exec_cancelled(void) {
  return s_exec.cancel;
}

/* Keep the C stack, including FOR iterators, while waiting. A parent watchdog
   must be idle here too: waiting for the operator is not a hung block. */
static bool block_gate(uint16_t id) {
  // Fast path: in normal continuous run or single-pass step, do not acquire spinlock
  if (likely((s_exec.mode == VM_RUN_RUNNING || s_exec.mode == VM_RUN_STEP) && !s_exec.cancel)) {
    return true;
  }

  wd_leave();
  const uint64_t wait_t0 = vm_clock_us();
  bool sampled = false;
  portENTER_CRITICAL(&s_program_mux);
  while (!s_exec.cancel && mode_waits(s_exec.mode)) {
    s_exec.waiting = true;
    s_exec_preset.next_block = id;
    portEXIT_CRITICAL(&s_program_mux);
    /* Block mode: the operator is stepping, so what the block before this one did is sent now, once per stop, rather than at the end
       of the pass (the pass sample sends only what changed since). This task is the pass: sampling here does not run beside it. */
    if (!sampled && s_exec_preset.selected == VM_RUN_BLOCK) {
      sampled = true;
      sample();
    }
    vTaskDelay(1);
    portENTER_CRITICAL(&s_program_mux);
  }
  const bool run = !s_exec.cancel;
  if (run && s_exec.mode == VM_RUN_BLOCK_STEP) s_exec.mode = VM_RUN_BLOCK;
  s_exec.waiting = false;
  s_exec_preset.next_block = UINT16_MAX;
  portEXIT_CRITICAL(&s_program_mux);
  vm_clock_hold_add(vm_clock_us() - wait_t0);  // waiting for the operator is not program time
  return run;
}

// Dispatch block function and enforce cfg.on_error
static void run_block(vm_block_h b, vm_block_fn fn) {
  // per-call bits only; VM_BLK_RT_SPAN_BAD and anything sticky survives
  b->cfg.rt &= (uint8_t)~VM_BLK_RT_PER_CALL;

#if CONFIG_VM_PASS_PROFILE
  const uint64_t block_t0 = vm_clock_us();
#endif
  fn(b);
#if CONFIG_VM_PASS_PROFILE
  vm_stats_block(b->cfg.block_idx, b->cfg.block_type, (uint32_t)(vm_clock_us() - block_t0));
#endif

  /* cfg.on_error:
     STOP publishes a false ENO, so everything downstream self-skips. CONTINUE
     leaves the flow below untouched, and the error is already on its way to
     the handler either way.

     This has to be out here rather than in the block, because by the time a
     body knows it failed it may already have published and returned. The
     outputs are *not* retracted: whatever the block wrote is what it computed,
     and the flow being stopped is what keeps anything from acting on it. */
  if (unlikely(vm_block_failed(b))) {
    if (b->cfg.on_error == VM_BLK_ERR_STOP) vm_block_set_eno(b, false);
  } else {
    b->cfg.rt &= (uint8_t)~VM_BLK_RT_REPORTED;  // a call that passed ends the episode
  }
}

void vm_exec_run_range(uint16_t start, uint16_t end) {
  // Reject self-recursion and range escapes before any nested block can act
  if (s_exec.current_block &&
      (start != s_exec.child_bounds.start || end <= start || end > s_exec.child_bounds.end)) {
    vm_block_mark_failed(s_exec.current_block);
    vm_block_report_bad_span(s_exec.current_block, start, end);
    return;
  }
  if (unlikely(s_exec.span_depth >= CONFIG_VM_EXEC_MAX_SPAN_DEPTH)) {
    if (s_exec.current_block) vm_block_mark_failed(s_exec.current_block);
    err_report(ERR_NEW(ERR_VM_EXEC_SPAN_DEPTH, .block_idx = start, .depth = CONFIG_VM_EXEC_MAX_SPAN_DEPTH));
    return;
  }
  s_exec.span_depth++;
  vm_block_h outer_block = s_exec.current_block;
  const vm_span_t outer_bounds = s_exec.child_bounds;
  const uint32_t outer_wd = s_wd.word;

  for (uint16_t i = start; i < end;) {
    if (vm_exec_cancelled()) break;
    vm_block_h b = vm_block_get_by_id(i);
    if (unlikely(!b)) {
      i++;
      continue;
    }

    if (!block_gate(i)) break;
    s_exec.current_block = b;
    s_exec.child_bounds = (vm_span_t){(uint16_t)(i + 1), end};
    const bool quiet = unlikely(s_exec_preset.wd_quiet == i);  // only a block reported hung is timed here
    const uint64_t call_t0 = quiet ? vm_clock_us() : 0;
    wd_enter(i);
    run_block(b, vm_block_type_of(b->cfg.block_type)->run);  // the load refused an unknown type
    wd_leave();
    if (quiet && vm_clock_us() - call_t0 < (uint64_t)CONFIG_VM_EXEC_BLOCK_WD_MS * 1000u) {
      s_exec_preset.wd_quiet = VM_ID_NONE;  // its episode is over
      err_report(SYS_EVENT_PUBLISH_DEFER(VM_EV_RECOVERED, 0, i, .block = i));
    }

    uint16_t next = (uint16_t)(i + 1);

    // Span owner claimed the following range; advance walk past the span
    if (unlikely(b->cfg.rt & VM_BLK_RT_SPAN)) {
      const vm_span_t* sp = vm_block_get_span(b);
      if (likely(sp && sp->start == next && sp->end > sp->start && sp->end <= end)) {
        next = sp->end;
      } else {
        vm_block_report_bad_span(b, sp ? sp->start : 0, sp ? sp->end : 0);
      }
    }

    i = next;
  }

  s_exec.span_depth--;
  s_exec.current_block = outer_block;
  s_exec.child_bounds = outer_bounds;
  /* Returning from a body is progress: resume timing the owner with a fresh
     token, rather than making repeated visits look like one stalled call. */
  if (outer_wd && !vm_exec_cancelled()) wd_enter((uint16_t)outer_wd);
}

void vm_exec_pass(void) {
  TaskHandle_t pass_task = xTaskGetCurrentTaskHandle();
  portENTER_CRITICAL(&s_program_mux);
  /* STOPPED parks the supervisor, but vm_exec_pass() is also the explicit
     synchronous/manual execution entry point used by bring-up and tests.
     A pending stop closes that exception until a new mode is selected. */
  bool stopped_holds_caller =
      s_exec.mode == VM_RUN_STOPPED &&
      (s_exec.stop_requested || s_exec.fault.latched || (vm_exec_task_h && pass_task == vm_exec_task_h));
  if (s_exec.fault.latched || s_exec.program_locked || s_exec.pass_active || stopped_holds_caller ||
      mode_waits(s_exec.mode)) {
    portEXIT_CRITICAL(&s_program_mux);
    return;
  }
  s_exec.pass_active = true;
  s_exec.pass_task = pass_task;
  portEXIT_CRITICAL(&s_program_mux);
  const uint64_t t0 = vm_clock_us();
  vm_clock_pass_start(t0, s_exec_preset.selected != VM_RUN_RUNNING);
  vm_stats_pass_begin(t0);
  if (s_wd.rearm) rearm();

  /* Events, like the clock, are latched once for the whole pass: what this
     drain pulls out of the queue is what every block sees, start to finish. */
  vm_event_drain();
  vm_override_drain();

  report_event_overflow();
  vm_stats_phase_end(VM_PH_EVENTS);
  vm_exec_run_range(0, g_vm_store.reg[VM_REG_BLK].count);
  vm_stats_phase_end(VM_PH_BLOCKS);

  // Order within pass: execute blocks -> sample subscriptions -> retained values
  bool completed = !vm_exec_cancelled();
  if (completed) sample();
  vm_stats_phase_end(VM_PH_SAMPLE);
  if (completed) vm_retain_on_pass(t0 / 1000u);  // retention runs on the real clock, not program time
  vm_stats_phase_end(VM_PH_RETAIN);
  const uint64_t t_end = vm_clock_us();

  portENTER_CRITICAL(&s_program_mux);
  if (!s_exec.program_locked && s_exec.mode == VM_RUN_STEP) {
    s_exec.mode = VM_RUN_FROZEN;
    s_exec.resume = VM_RUN_SCAN;
  }
  if (completed && s_exec.mode == VM_RUN_FROZEN && s_exec.resume == VM_RUN_STEP) s_exec.resume = VM_RUN_SCAN;
  if (completed && s_exec.mode == VM_RUN_FROZEN && s_exec.resume == VM_RUN_BLOCK_STEP) s_exec.resume = VM_RUN_BLOCK;
  // Empty programs also consume one NEXT. No dispatch means no gate did it.
  if (s_exec.mode == VM_RUN_BLOCK_STEP) s_exec.mode = VM_RUN_BLOCK;
  s_exec.pass_task = NULL;
  s_exec.pass_active = false;
  /* Publish STOPPED only after the pass no longer owns VM handles. Readers of
     the lock-free mode accessor can therefore treat STOPPED as quiescent. */
  if (!s_exec.program_locked && s_exec.stop_requested) enter_stopped_locked();
  portEXIT_CRITICAL(&s_program_mux);

  vm_stats_pass_end(completed, (uint32_t)(t_end - t0));  // also the periodic log line
}

/* ==========================================================================
   The task
   ========================================================================== */

/* The retained values as they are now, on the VM task between passes: under the program lock, so neither a pass nor a
   load touches the objects while they are captured. */
static void save_retained(void) {
  s_exec.save_req = false;
  vm_run_mode_e previous;
  err_h err = vm_exec_program_lock(&previous);
  if (err != NULL) {
    err_report(err);
    return;
  }
  vm_retain_save_stopped();
  vm_exec_program_unlock(previous);
}

/* STATE when the mode seen from outside differs from the one told last: a STEP is SCAN, a BLOCK_STEP is BLOCK. The
   cause is the one the last change noted (vm_exec_note_cause), back to COMMAND once told. */
static void publish_state(vm_run_mode_e mode) {
  if (mode == VM_RUN_STEP) mode = VM_RUN_SCAN;
  if (mode == VM_RUN_BLOCK_STEP) mode = VM_RUN_BLOCK;
  if (mode == s_exec.published) return;
  s_exec.published = mode;
  const uint8_t cause = s_exec.cause;
  s_exec.cause = VM_EVENT_CAUSE_COMMAND;
  err_report(SYS_EVENT_PUBLISH_DEFER(VM_EV_STATE, 0, (uint16_t)mode, .cause = cause));
}

/* In the normal mode a pass starts every VM_CLOCK_PASS_MS (x the slow-motion factor), counted from the start of the one
   before; one that overran its period is followed by the next after a tick, so the idle task and the drivers on this
   core still run, and the passes it missed are not run to catch up. A stepped pass is followed by a tick only. Every
   wait ends early when the mode changes (wake_supervisor): a command is seen at once, not at the end of the period. */
static void vm_exec_task(void* arg) {
  (void)arg;
  for (;;) {
    vm_run_mode_e mode = vm_exec_mode();
    publish_state(mode);
    if (mode == VM_RUN_STOPPED || mode_waits(mode)) {
      if (s_exec.save_req) save_retained();
      vm_clock_hold_begin();  // not running passes: this time doesn't count for the program
      (void)ulTaskNotifyTake(pdTRUE, MSEC(10));
      continue;
    }
    vm_clock_hold_end();

    const TickType_t start = xTaskGetTickCount();
    vm_exec_pass();

    const TickType_t period = mode == VM_RUN_RUNNING ? MSEC((uint32_t)VM_CLOCK_PASS_MS * vm_clock_slowdown()) : 1u;
    TickType_t next = start + period;
    TickType_t now = xTaskGetTickCount();
    if ((TickType_t)(next - now) - 1u >= period) next = now + 1u;  // overran: one tick, then start over from here
    while (vm_exec_mode() == mode && (TickType_t)(next - now) - 1u < period) {
      (void)ulTaskNotifyTake(pdTRUE, next - now);
      now = xTaskGetTickCount();
    }
  }
}

err_h vm_exec_start(void) {
  if (vm_exec_task_h != NULL) return NULL;  // idempotent

  board_timer_init(&s_wd.timer, wd_sample, NULL);
  board_timer_start(&s_wd.timer, CONFIG_VM_EXEC_BLOCK_WD_MS);

  U_TASK_START_ON_CORE(vm_exec_task_h, vm_exec_task, NULL, CONFIG_VM_EXEC_TASK_PRIO, CONFIG_VM_EXEC_TASK_CORE);

  ESP_LOGD(TAG, "supervisor started on core %d", CONFIG_VM_EXEC_TASK_CORE);
  return NULL;
}

void vm_exec_request_stop(void) {
  portENTER_CRITICAL(&s_program_mux);
  request_stop_locked();
  portEXIT_CRITICAL(&s_program_mux);
  wake_supervisor();
}

void vm_exec_request_retain_save(void) {
  s_exec.save_req = true;
}

void vm_exec_note_cause(vm_event_cause_e cause) {
  s_exec.cause = (uint8_t)cause;
}

bool vm_exec_fault_latch(uint16_t device_id, uint32_t root_tag) {
  s_exec.cause = VM_EVENT_CAUSE_FAULT;
  portENTER_CRITICAL(&s_program_mux);
  bool first = !s_exec.fault.latched;
  if (first) {
    s_exec.fault.latched = true;
    s_exec.fault.device_id = device_id;
    s_exec.fault.root_tag = root_tag;
    s_exec.fault.occurrences = 1;
  } else if (s_exec.fault.occurrences != UINT32_MAX) {
    s_exec.fault.occurrences++;
  }
  request_stop_locked();
  portEXIT_CRITICAL(&s_program_mux);
  return first;
}

vm_exec_fault_status_t vm_exec_fault_status(void) {
  portENTER_CRITICAL(&s_program_mux);
  vm_exec_fault_status_t status = s_exec.fault;
  portEXIT_CRITICAL(&s_program_mux);
  return status;
}

err_h vm_exec_fault_acknowledge(void) {
  portENTER_CRITICAL(&s_program_mux);
  bool valid = s_exec.mode == VM_RUN_STOPPED && !s_exec.pass_active && !s_exec.waiting && !s_exec.program_locked;
  if (valid) s_exec.fault = (vm_exec_fault_status_t){0};
  uint8_t mode = (uint8_t)s_exec.mode;
  portEXIT_CRITICAL(&s_program_mux);
  if (!valid) return ERR_NEW(ERR_VM_EXEC_CONTROL, .command = VM_EXEC_ACK_FAULT, .mode = mode);
  return NULL;
}

vm_run_mode_e vm_exec_mode(void) {
  return s_exec.mode;
}

vm_exec_status_t vm_exec_status(void) {
  portENTER_CRITICAL(&s_program_mux);
  vm_exec_status_t status = {s_exec.mode, s_exec_preset.next_block, s_exec.pass_active, s_exec.waiting, s_exec.stop_requested};
  portEXIT_CRITICAL(&s_program_mux);
  return status;
}

err_h vm_exec_control(vm_exec_command_e command) {
  if (command == VM_EXEC_ACK_FAULT) return vm_exec_fault_acknowledge();
  s_exec.cause = VM_EVENT_CAUSE_COMMAND;

  portENTER_CRITICAL(&s_program_mux);
  vm_exec_fault_status_t fault = s_exec.fault;
  portEXIT_CRITICAL(&s_program_mux);
  if (fault.latched) {
    return ERR_NEW(ERR_VM_EXEC_FAULT_LATCHED, .device_id = fault.device_id, .root_tag = fault.root_tag);
  }

  if (command == VM_EXEC_RESET_TO_START) {
    vm_run_mode_e previous;
    ERR_TRY(vm_exec_program_lock(&previous));
    s_exec.resume = s_exec_preset.selected;
    vm_exec_program_unlock(s_exec_preset.selected == VM_RUN_RUNNING ? VM_RUN_FROZEN : s_exec_preset.selected);
    return NULL;
  }
  /* First start after a load: stored retained values go in before the first
     pass. A failed restore is reported and the program starts anyway. */
  if (command == VM_EXEC_NORMAL_MODE || command == VM_EXEC_SCAN_MODE || command == VM_EXEC_BLOCK_MODE) {
    err_report(vm_retain_restore());
    s_wd.rearm = true;
  }

  portENTER_CRITICAL(&s_program_mux);
  bool valid = !s_exec.program_locked && !(s_exec.stop_requested && s_exec.pass_active);
  if (valid) switch (command) {
    case VM_EXEC_SCAN_MODE:
      select_mode_locked(VM_RUN_SCAN);
      break;
    case VM_EXEC_BLOCK_MODE:
      select_mode_locked(VM_RUN_BLOCK);
      break;
    case VM_EXEC_NORMAL_MODE:
      select_mode_locked(VM_RUN_RUNNING);
      break;
    case VM_EXEC_ONCE:
      valid = s_exec_preset.selected == VM_RUN_SCAN && (s_exec.mode == VM_RUN_SCAN || s_exec.mode == VM_RUN_FROZEN);
      if (valid) s_exec.mode = VM_RUN_STEP;
      break;
    case VM_EXEC_NEXT:
      valid = s_exec_preset.selected == VM_RUN_BLOCK && s_exec.mode == VM_RUN_BLOCK && (!s_exec.pass_active || s_exec.waiting);
      if (valid) s_exec.mode = VM_RUN_BLOCK_STEP;
      break;
    case VM_EXEC_PAUSE:
      if (s_exec.mode != VM_RUN_FROZEN) { s_exec.resume = s_exec.mode; s_exec.mode = VM_RUN_FROZEN; }
      break;
    case VM_EXEC_RESUME:
      if (s_exec.mode == VM_RUN_FROZEN) s_exec.mode = s_exec.resume;
      break;
    default:
      valid = false;
      break;
  }
  uint8_t mode = (uint8_t)s_exec.mode;
  portEXIT_CRITICAL(&s_program_mux);
  if (!valid) return ERR_NEW(ERR_VM_EXEC_CONTROL, .command = (uint8_t)command, .mode = mode);
  wake_supervisor();
  return NULL;
}

void vm_exec_reset(void) {
  vm_event_reset();
  vm_override_reset();
  s_exec.span_depth = 0;
  s_exec.current_block = NULL;
  s_exec.child_bounds = (vm_span_t){0, 0};
  portENTER_CRITICAL(&s_program_mux);
  s_exec.waiting = false;
  s_exec_preset.next_block = UINT16_MAX;
  s_exec_preset.selected = VM_RUN_RUNNING;
  s_exec.resume = VM_RUN_STOPPED;
  s_exec.stop_requested = false;
  s_exec.pass_task = NULL;
  portEXIT_CRITICAL(&s_program_mux);
  wd_leave();  // sampler history stays owned by the timer task
  s_exec_preset.wd_quiet = VM_ID_NONE;  // an index of the old program
  vm_clock_reset();
  vm_exec_reset_stats();
}
