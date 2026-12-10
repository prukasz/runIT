/* Host tests of the board's timers: the real code; the timers' task runs when the test lets time pass (host_ms: one
 * tick a millisecond, the task after each), so a test says exactly at which tick a callback runs.
 * Run: python test_host/run.py timer   (test_host/HOST_TESTS.MD) */
#include "unity.h"
#include "board_timer.h"
#include "host_freertos.h"

/* A callback's record: how many times it ran and, when stop_at is set, the timer it stops itself at that count. */
typedef struct {
  int calls;
  int stop_at;
  board_timer_t* self;
} probe_t;

static probe_t s_probe[2];
static board_timer_t s_timer[2];

static void on_timer(void* ctx) {
  probe_t* p = ctx;
  p->calls++;
  if (p->stop_at != 0 && p->calls >= p->stop_at) {
    board_timer_stop(p->self);
  }
}

void setUp(void) {
  for (int i = 0; i < 2; i++) {
    board_timer_stop(&s_timer[i]);
    s_probe[i] = (probe_t){.self = &s_timer[i]};
    board_timer_init(&s_timer[i], on_timer, &s_probe[i]);
  }
  host_idle();
}

void tearDown(void) {
  board_timer_stop(&s_timer[0]);
  board_timer_stop(&s_timer[1]);
}

static void test_once_runs_once_at_its_time(void) {
  board_timer_once(&s_timer[0], 5);
  TEST_ASSERT_TRUE(s_timer[0].running);
  host_ms(4);
  TEST_ASSERT_EQUAL_INT(0, s_probe[0].calls);
  host_ms(1);
  TEST_ASSERT_EQUAL_INT(1, s_probe[0].calls);
  host_ms(50);
  TEST_ASSERT_EQUAL_INT(1, s_probe[0].calls);
  TEST_ASSERT_FALSE(s_timer[0].running);
}

static void test_periodic_runs_every_period_until_stopped(void) {
  board_timer_start(&s_timer[0], 5);
  host_ms(15);
  TEST_ASSERT_EQUAL_INT(3, s_probe[0].calls);
  board_timer_stop(&s_timer[0]);
  TEST_ASSERT_FALSE(s_timer[0].running);
  host_ms(50);
  TEST_ASSERT_EQUAL_INT(3, s_probe[0].calls);
}

static void test_callback_stops_its_timer(void) {
  s_probe[0].stop_at = 3;
  board_timer_start(&s_timer[0], 2);
  host_ms(20);
  TEST_ASSERT_EQUAL_INT(3, s_probe[0].calls);
  TEST_ASSERT_FALSE(s_timer[0].running);
}

// A new period starts the timer again from now: a 10 s one turned into 5 ms runs 5 ms later.
static void test_new_period_restarts(void) {
  board_timer_start(&s_timer[0], 10000);
  board_timer_start(&s_timer[0], 5);
  host_ms(5);
  TEST_ASSERT_EQUAL_INT(1, s_probe[0].calls);
}

// The same period keeps the phase: starting it again and again never puts it off.
static void test_same_period_keeps_phase(void) {
  board_timer_start(&s_timer[0], 20);
  for (int i = 0; i < 3; i++) {
    host_ms(5);
    board_timer_start(&s_timer[0], 20);
  }
  host_ms(5);
  TEST_ASSERT_EQUAL_INT(1, s_probe[0].calls);
  TEST_ASSERT_TRUE(s_timer[0].running);
}

static void test_two_timers(void) {
  board_timer_start(&s_timer[0], 3);
  board_timer_once(&s_timer[1], 7);
  host_ms(7);
  TEST_ASSERT_EQUAL_INT(2, s_probe[0].calls);  // at 3 and 6
  TEST_ASSERT_EQUAL_INT(1, s_probe[1].calls);
  host_ms(50);
  TEST_ASSERT_EQUAL_INT(1, s_probe[1].calls);
}

static void test_stopped_once_never_runs(void) {
  board_timer_once(&s_timer[0], 20);
  board_timer_stop(&s_timer[0]);
  host_ms(50);
  TEST_ASSERT_EQUAL_INT(0, s_probe[0].calls);
}

// A timer set up by BOARD_TIMER, never by board_timer_init (a module's static timer, sys_wifi's retry), runs as one.
static probe_t s_static_probe;
static board_timer_t s_static = BOARD_TIMER(on_timer, &s_static_probe);

static void test_a_static_timer_runs_like_one_set_up(void) {
  TEST_ASSERT_FALSE(s_static.running);
  board_timer_once(&s_static, 5);
  host_ms(5);
  TEST_ASSERT_EQUAL_INT(1, s_static_probe.calls);
  TEST_ASSERT_FALSE(s_static.running);
}

// A callback slower than its period (a bus that hangs): 15 ticks pass while it runs, so it is due again when it ends.
static void on_slow(void* ctx) {
  on_timer(ctx);
  host_ticks_pass(15);
}

/* The timer that waited longest runs first: a slow timer, due again after every call of its own, still lets the other
 * one run: they take turns. It is started last, so it is first in the list, and it stops itself after 3 calls (else
 * the task, always behind, would never wait). */
static void test_slow_timer_does_not_starve_another(void) {
  s_probe[0].stop_at = 3;
  board_timer_start(&s_timer[1], 5);
  board_timer_init(&s_timer[0], on_slow, &s_probe[0]);
  board_timer_start(&s_timer[0], 5);
  host_ms(5);
  TEST_ASSERT_EQUAL_INT(3, s_probe[0].calls);  // slow, other, slow, other, slow
  TEST_ASSERT_EQUAL_INT(2, s_probe[1].calls);
}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_once_runs_once_at_its_time);
  RUN_TEST(test_periodic_runs_every_period_until_stopped);
  RUN_TEST(test_callback_stops_its_timer);
  RUN_TEST(test_new_period_restarts);
  RUN_TEST(test_same_period_keeps_phase);
  RUN_TEST(test_two_timers);
  RUN_TEST(test_stopped_once_never_runs);
  RUN_TEST(test_a_static_timer_runs_like_one_set_up);
  RUN_TEST(test_slow_timer_does_not_starve_another);
  return UNITY_END();
}
