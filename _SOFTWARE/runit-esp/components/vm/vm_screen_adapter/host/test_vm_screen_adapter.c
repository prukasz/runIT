/* Host tests of vm_screen_adapter: the real vm_screen_adapter.c, sys_event and errors. The VM is the test's: its hooks
 * (vm_exec_add_hooks) are kept and called by the test, its values and their windows (vm_screen_source.h) are a table of
 * the test; sys_screen_set is a spy. A binding is checked when it is added; a sample sends a SET for each value that
 * changed (LATEST respects in-flight, EVERY queues each changed pass), the UI lane sets it; the VM's reset drops the
 * bindings and the SETs still waiting.
 * Run: python test_host/run.py vm_screen_adapter   (test_host/HOST_TESTS.MD) */
#include <math.h>
#include <string.h>

#include "err_sink.h"
#include "host_assert.h"
#include "host_freertos.h"
#include "sys_event.h"
#include "sys_screen.h"
#include "unity.h"
#include "vm_exec.h"
#include "vm_obj.h"
#include "vm_screen_adapter.h"
#include "vm_screen_events.h"

/* ---- the VM: its hooks, its values and their windows ----------------------------------------------------------- */

static vm_exec_hooks_t s_hooks;
static int s_hooks_added;

err_h vm_exec_add_hooks(vm_exec_hooks_t hooks) {
  s_hooks = hooks;
  s_hooks_added++;
  return NULL;
}

typedef struct {
  uint16_t obj_id;
  uint8_t type;
  uint16_t items;
  uint32_t changed;  // the window it was last written in
  uint8_t data[80];
} fake_obj_t;

static fake_obj_t s_objs[40];
static uint32_t s_window = 1u;  // the window open now (g_vm_pass)

static fake_obj_t *obj_of(uint16_t id) {
  for (uint32_t i = 0u; i < ARRAY_LEN(s_objs); i++) {
    if (s_objs[i].obj_id == id && s_objs[i].type != VM_OBJ_NONE) {
      return &s_objs[i];
    }
  }
  return NULL;
}

uint32_t vm_screen_source_pass(void) {
  return s_window;
}

bool vm_screen_source_changed(vm_screen_ref_t ref, uint32_t from) {
  const fake_obj_t *o = obj_of(ref.obj_id);
  return o != NULL && o->changed >= from;
}

bool vm_screen_source_read(vm_screen_ref_t ref, vm_screen_value_t *out) {
  fake_obj_t *o = obj_of(ref.obj_id);
  if (o == NULL) {
    return false;
  }
  if (o->type == VM_OBJ_STR) {
    *out = (vm_screen_value_t){.type = o->type, .len = (uint8_t)o->items, .data = o->data};
    return true;
  }
  if (ref.idx >= o->items) {
    return false;
  }
  uint8_t w = vm_type_width(o->type);
  *out = (vm_screen_value_t){.type = o->type, .len = w, .data = &o->data[ref.idx * w]};
  return true;
}

// A write of the program: the object's value, marked in the open window.
static void obj_i32s(uint32_t slot, uint16_t id, const int32_t *values, uint16_t n) {
  s_objs[slot] = (fake_obj_t){.obj_id = id, .type = VM_OBJ_I32, .items = n, .changed = s_window};
  memcpy(s_objs[slot].data, values, n * 4u);
}

static void obj_i32(uint32_t slot, uint16_t id, int32_t v) {
  obj_i32s(slot, id, &v, 1u);
}

static void obj_f(uint32_t slot, uint16_t id, float v) {
  s_objs[slot] = (fake_obj_t){.obj_id = id, .type = VM_OBJ_F, .items = 1u, .changed = s_window};
  memcpy(s_objs[slot].data, &v, 4u);
}

static void obj_str(uint32_t slot, uint16_t id, const char *text) {
  s_objs[slot] = (fake_obj_t){.obj_id = id, .type = VM_OBJ_STR, .items = (uint16_t)strlen(text), .changed = s_window};
  memcpy(s_objs[slot].data, text, strlen(text));
}

/* The end of a pass as the VM does it: the window closes, then the sample hook. The UI lane has not run yet. */
static void sample(void) {
  s_window++;
  s_hooks.sample();
}

/* A pass, then the UI lane's turn */
static void pass(void) {
  sample();
  host_idle();
}

/* ---- sys_screen: a spy of what was set ------------------------------------------------------------------------- */

typedef struct {
  uint8_t id;
  uint8_t prop;
  uint32_t len;
  uint8_t data[80];
} set_t;

static set_t s_sets[64];
static int s_set_n;
static bool s_set_fails;

err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len) {
  ERR_CHECK(!s_set_fails, ERR_SCREEN_NO_OBJECT, .id = id);
  set_t *s = &s_sets[s_set_n++ % 64];
  *s = (set_t){.id = id, .prop = prop, .len = len};
  memcpy(s->data, data, len);
  return NULL;
}

ERR_MODULE_DEFINE(MODULE_ID_SCREEN, ERR_SYS_SCREEN_MAP)

static const set_t *last_set(void) {
  TEST_ASSERT_TRUE(s_set_n > 0);
  return &s_sets[(s_set_n - 1) % 64];
}

static int16_t i16_at(const set_t *s, uint32_t off) {
  int16_t v;
  memcpy(&v, &s->data[off], 2u);
  return v;
}

static int32_t i32_at(const set_t *s, uint32_t off) {
  int32_t v;
  memcpy(&v, &s->data[off], 4u);
  return v;
}

/* ---- reported errors: the sink counts the adapter's ------------------------------------------------------------ */

static int s_set_failed_reports;

static void sink(err_h chain, const cmd_req_t *cmd) {
  (void)cmd;
  if (err_tag(chain) == ERR_VM_SCREEN_SET_FAILED) {
    s_set_failed_reports++;
  }
}

/* ---- helpers --------------------------------------------------------------------------------------------------- */

static vm_screen_ref_t ref(uint16_t obj_id, uint16_t idx) {
  return (vm_screen_ref_t){.obj_id = obj_id, .idx = idx};
}

void setUp(void) {
  if (s_hooks_added == 0) {
    TEST_ASSERT_NULL(vm_screen_adapter_init());
    err_set_sink(sink);
  }
  s_set_failed_reports = 0;
  s_hooks.reset();
  host_idle();  // a SET of a test before is dropped with its generation
  memset(s_objs, 0, sizeof(s_objs));
  s_set_n = 0;
  s_set_fails = false;
}

void tearDown(void) {
  host_idle();
}

/* ---- bindings checked ------------------------------------------------------------------------------------------ */

static void test_every_single_value_property_is_bound_and_no_other(void) {
  for (uint8_t prop = 1u; prop <= SYS_SCREEN_PROP_LAST; prop++) {
    err_h e = vm_screen_adapter_bind(ref(prop, 0u), 3u, prop, VM_SCREEN_MODE_LATEST);
    if (prop == SYS_SCREEN_PROP_RANGE) {
      TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_PROP, e);
      err_free(e);
    } else {
      TEST_ASSERT_NULL(e);
    }
  }
  uint8_t bad[] = {0u, SYS_SCREEN_PROP_LAST + 1u};
  for (uint32_t i = 0u; i < ARRAY_LEN(bad); i++) {
    err_h e = vm_screen_adapter_bind(ref(10u, 0u), 4u, bad[i], VM_SCREEN_MODE_LATEST);
    TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_PROP, e);
    TEST_ASSERT_EQUAL_UINT8(bad[i], ERR_DATA(e, ERR_VM_SCREEN_PROP)->prop);
    err_free(e);
  }
  err_h e = vm_screen_adapter_bind(ref(10u, 0u), 4u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LAST + 1u);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_MODE, e);
  TEST_ASSERT_EQUAL_UINT8(VM_SCREEN_MODE_LAST + 1u, ERR_DATA(e, ERR_VM_SCREEN_MODE)->mode);
  err_free(e);
}

static void test_one_binding_per_widget_property(void) {
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  err_h e = vm_screen_adapter_bind(ref(11u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_EVERY);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_BIND_TAKEN, e);
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_VALUE, ERR_DATA(e, ERR_VM_SCREEN_BIND_TAKEN)->prop);
  err_free(e);
  // Separate geometry props on the same widget do not collide.
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(11u, 0u), 3u, SYS_SCREEN_PROP_WIDTH, VM_SCREEN_MODE_LATEST));
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(12u, 0u), 3u, SYS_SCREEN_PROP_HEIGHT, VM_SCREEN_MODE_LATEST));
}

static void test_at_most_binds_max(void) {
  for (uint32_t i = 0u; i < CONFIG_VM_SCREEN_BINDS_MAX; i++) {
    TEST_ASSERT_NULL(
        vm_screen_adapter_bind(ref((uint16_t)i, 0u), (uint8_t)(i + 1u), SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  }
  err_h e = vm_screen_adapter_bind(ref(500u, 0u), 255u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_BINDS_FULL, e);
  TEST_ASSERT_EQUAL_UINT8(CONFIG_VM_SCREEN_BINDS_MAX, ERR_DATA(e, ERR_VM_SCREEN_BINDS_FULL)->max);
  err_free(e);
}

/* ---- how a value travels: the window, LATEST vs EVERY, overflow, reset ----------------------------------------- */

static void test_a_value_is_set_first_then_only_when_its_window_says_it_changed(void) {
  obj_i32(0u, 10u, 42);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);
  TEST_ASSERT_EQUAL_UINT8(3u, last_set()->id);
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_VALUE, last_set()->prop);
  TEST_ASSERT_EQUAL_UINT32(4u, last_set()->len);
  TEST_ASSERT_EQUAL_INT32(42, i32_at(last_set(), 0u));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);  // not written: nothing sent
  obj_i32(0u, 10u, 43);
  pass();
  TEST_ASSERT_EQUAL_INT(2, s_set_n);
  TEST_ASSERT_EQUAL_INT32(43, i32_at(last_set(), 0u));
}

static void test_binding_added_after_passes_still_sends_initial_value(void) {
  obj_i32(0u, 10u, 99);
  pass();
  pass();
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);
  TEST_ASSERT_EQUAL_INT32(99, i32_at(last_set(), 0u));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);
}

static void test_latest_waits_for_in_flight_and_sends_the_last_value(void) {
  obj_i32(0u, 10u, 1);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  sample();  // SET 1 waits in the lane
  obj_i32(0u, 10u, 2);
  sample();
  obj_i32(0u, 10u, 3);
  sample();  // 2 and 3 changed while 1 waits: nothing more is sent
  host_idle();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);
  TEST_ASSERT_EQUAL_INT32(1, i32_at(last_set(), 0u));
  pass();  // the binding is free again: its last value goes
  TEST_ASSERT_EQUAL_INT(2, s_set_n);
  TEST_ASSERT_EQUAL_INT32(3, i32_at(last_set(), 0u));
  pass();
  TEST_ASSERT_EQUAL_INT(2, s_set_n);
}

static void test_every_sends_each_changed_pass_without_waiting(void) {
  obj_i32(0u, 10u, 10);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_EVERY));
  sample();  // 10 queued
  obj_i32(0u, 10u, 20);
  sample();  // 20 queued while 10 is still waiting
  sample();  // unchanged: nothing queued
  obj_i32(0u, 10u, 30);
  sample();  // 30 queued
  host_idle();
  TEST_ASSERT_EQUAL_INT(3, s_set_n);
  TEST_ASSERT_EQUAL_INT32(10, i32_at(&s_sets[0], 0u));
  TEST_ASSERT_EQUAL_INT32(20, i32_at(&s_sets[1], 0u));
  TEST_ASSERT_EQUAL_INT32(30, i32_at(&s_sets[2], 0u));
  pass();
  TEST_ASSERT_EQUAL_INT(3, s_set_n);
}

/* A text of the most bytes takes 96 B of the lane (sys_event's 32 B and the payload): every binding's at once is more
   than the lane holds. */
_Static_assert(CONFIG_VM_SCREEN_BINDS_MAX * 96 > CONFIG_SYS_EVENT_UI_QUEUE_BYTES, "the lane must overflow");

static void test_a_full_lane_loses_nothing_the_next_pass_sends_the_rest(void) {
  const uint32_t n = CONFIG_VM_SCREEN_BINDS_MAX;
  char text[VM_SCREEN_VALUE_MAX + 1u];
  memset(text, 'a', VM_SCREEN_VALUE_MAX);
  text[VM_SCREEN_VALUE_MAX] = 0;
  for (uint32_t i = 0u; i < n; i++) {
    obj_str(i, (uint16_t)(100u + i), text);
    TEST_ASSERT_NULL(vm_screen_adapter_bind(ref((uint16_t)(100u + i), 0u), (uint8_t)(i + 1u), SYS_SCREEN_PROP_TEXT,
                                            VM_SCREEN_MODE_LATEST));
  }
  sample();
  host_idle();
  TEST_ASSERT_TRUE(s_set_n > 0 && s_set_n < (int)n);
  pass();
  pass();
  TEST_ASSERT_EQUAL_INT((int)n, s_set_n);
}

static void test_a_set_from_before_a_reset_is_dropped(void) {
  obj_i32(0u, 10u, 7);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  sample();          // SET waits
  s_hooks.reset();   // OPEN: the program goes
  host_idle();
  TEST_ASSERT_EQUAL_INT(0, s_set_n);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);  // the new binding is not held by the dropped SET
}

/* ---- what a SET carries ---------------------------------------------------------------------------------------- */

static void test_an_element_a_float_rounded_and_scalar_geometry(void) {
  const int32_t arr[] = {5, 120, -8};
  obj_i32s(0u, 10u, arr, 3u);
  obj_f(1u, 11u, 2.6f);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(11u, 0u), 4u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 1u), 5u, SYS_SCREEN_PROP_WIDTH, VM_SCREEN_MODE_LATEST));
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 2u), 5u, SYS_SCREEN_PROP_Y, VM_SCREEN_MODE_LATEST));
  pass();
  TEST_ASSERT_EQUAL_INT(4, s_set_n);
  TEST_ASSERT_EQUAL_INT32(5, i32_at(&s_sets[0], 0u));
  TEST_ASSERT_EQUAL_INT32(3, i32_at(&s_sets[1], 0u));
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_WIDTH, s_sets[2].prop);
  TEST_ASSERT_EQUAL_UINT32(2u, s_sets[2].len);
  TEST_ASSERT_EQUAL_INT16(120, i16_at(&s_sets[2], 0u));
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_Y, s_sets[3].prop);
  TEST_ASSERT_EQUAL_UINT32(2u, s_sets[3].len);
  TEST_ASSERT_EQUAL_INT16(-8, i16_at(&s_sets[3], 0u));
}

static void test_a_text_whole_a_long_one_cut_between_characters(void) {
  obj_str(0u, 10u, "RUN");
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_TEXT, VM_SCREEN_MODE_LATEST));
  pass();
  TEST_ASSERT_EQUAL_UINT32(3u, last_set()->len);
  TEST_ASSERT_EQUAL_STRING_LEN("RUN", (const char *)last_set()->data, 3u);

  char long_text[VM_SCREEN_VALUE_MAX + 2u];
  memset(long_text, 'a', VM_SCREEN_VALUE_MAX - 1u);
  memcpy(&long_text[VM_SCREEN_VALUE_MAX - 1u], "\xC3\xB3", 2u);  // "ó" across the end
  long_text[VM_SCREEN_VALUE_MAX + 1u] = '\0';
  obj_str(0u, 10u, long_text);
  pass();
  TEST_ASSERT_EQUAL_UINT32(VM_SCREEN_VALUE_MAX - 1u, last_set()->len);
}

static void test_invalid_or_missing_values_set_nothing(void) {
  obj_i32(0u, 10u, 1);
  obj_f(1u, 11u, NAN);
  obj_f(2u, 12u, INFINITY);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 1u), 3u, SYS_SCREEN_PROP_X, VM_SCREEN_MODE_LATEST));      // past end
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 4u, SYS_SCREEN_PROP_TEXT, VM_SCREEN_MODE_LATEST));   // number for text
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(99u, 0u), 5u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));  // missing obj
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(11u, 0u), 6u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));  // NaN
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(12u, 0u), 7u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));  // Inf
  pass();
  TEST_ASSERT_EQUAL_INT(0, s_set_n);
}

static void test_a_refused_set_is_reported_once(void) {
  obj_i32(0u, 10u, 1);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE, VM_SCREEN_MODE_LATEST));
  s_set_fails = true;
  pass();
  obj_i32(0u, 10u, 2);
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_failed_reports);  // the second refusal is not reported
  s_set_fails = false;
  obj_i32(0u, 10u, 3);
  pass();
  s_set_fails = true;
  obj_i32(0u, 10u, 4);
  pass();
  TEST_ASSERT_EQUAL_INT(2, s_set_failed_reports);  // a set passed between: reported again
}

/* ---- text templates -------------------------------------------------------------------------------------------- */

static err_h bind_tpl(uint8_t screen_id, uint8_t mode, const vm_screen_slot_t *slots, uint8_t slot_n,
                      const uint8_t *text, uint32_t text_len) {
  uint8_t buf[256];
  const uint32_t sb = (uint32_t)slot_n * sizeof(vm_screen_slot_t);
  if (sb > 0u) {
    memcpy(buf, slots, sb);
  }
  if (text_len > 0u) {
    memcpy(&buf[sb], text, text_len);
  }
  return vm_screen_adapter_bind_template(screen_id, mode, slot_n, buf, sb + text_len);
}

static void test_template_formats_floats_ints_and_concatenates_strings(void) {
  obj_f(0u, 10u, 23.46f);
  obj_str(1u, 11u, "OK");
  obj_i32(2u, 12u, -7);
  const vm_screen_slot_t slots[] = {
      {.ref = ref(10u, 0u), .decimals = 1u},
      {.ref = ref(11u, 0u), .decimals = 0u},
      {.ref = ref(12u, 0u), .decimals = 3u},
  };
  const uint8_t fmt[] = {'T', ':', ' ', 0xFFu, ' ', 'C', ' ', '[', 0xFFu, ']', ' ', 0xFFu};
  TEST_ASSERT_NULL(bind_tpl(3u, VM_SCREEN_MODE_LATEST, slots, 3u, fmt, sizeof(fmt)));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_TEXT, last_set()->prop);
  const char *expected = "T: 23.5 C [OK] -7";
  TEST_ASSERT_EQUAL_UINT32((uint32_t)strlen(expected), last_set()->len);
  TEST_ASSERT_EQUAL_STRING_LEN(expected, (const char *)last_set()->data, strlen(expected));

  // Unchanged pass sends nothing.
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);

  // Changing ANY slot (e.g. the second one) re-renders the whole template.
  obj_str(1u, 11u, "WARN");
  pass();
  TEST_ASSERT_EQUAL_INT(2, s_set_n);
  const char *expected2 = "T: 23.5 C [WARN] -7";
  TEST_ASSERT_EQUAL_UINT32((uint32_t)strlen(expected2), last_set()->len);
  TEST_ASSERT_EQUAL_STRING_LEN(expected2, (const char *)last_set()->data, strlen(expected2));
}

static void test_template_missing_nan_and_utf8_truncation(void) {
  obj_f(0u, 10u, NAN);
  const vm_screen_slot_t slots[] = {
      {.ref = ref(10u, 0u), .decimals = 1u},
      {.ref = ref(99u, 0u), .decimals = 0u},
  };
  const uint8_t fmt[] = {0xFFu, '/', 0xFFu};
  TEST_ASSERT_NULL(bind_tpl(3u, VM_SCREEN_MODE_LATEST, slots, 2u, fmt, sizeof(fmt)));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);
  TEST_ASSERT_EQUAL_UINT32(5u, last_set()->len);
  TEST_ASSERT_EQUAL_STRING_LEN("--/--", (const char *)last_set()->data, 5u);

  // Output longer than VM_SCREEN_VALUE_MAX is cut cleanly between UTF-8 characters.
  char big[VM_SCREEN_VALUE_MAX + 2u];
  memset(big, 'x', VM_SCREEN_VALUE_MAX - 2u);
  memcpy(&big[VM_SCREEN_VALUE_MAX - 2u], "\xC3\xB3", 2u);  // "ó" pushed past end by prefix "!"
  big[VM_SCREEN_VALUE_MAX] = '\0';
  obj_str(1u, 20u, big);
  const vm_screen_slot_t s1[] = {{.ref = ref(20u, 0u), .decimals = 0u}};
  const uint8_t fmt2[] = {'!', 0xFFu};
  TEST_ASSERT_NULL(bind_tpl(4u, VM_SCREEN_MODE_LATEST, s1, 1u, fmt2, sizeof(fmt2)));
  pass();
  TEST_ASSERT_EQUAL_UINT32(VM_SCREEN_VALUE_MAX - 1u, last_set()->len);
}

static void test_template_shows_seconds_as_a_time_of_day_or_a_duration(void) {
  obj_i32(0u, 10u, 1700000000 + 7200);  // 2023-11-14 22:13:20 UTC, two hours on
  obj_f(1u, 11u, 93785.9f);             // 1 day 2:03:05.9
  obj_i32(2u, 12u, -65);
  const vm_screen_slot_t slots[] = {
      {.ref = ref(10u, 0u), .format = VM_SCREEN_SLOT_TIME},
      {.ref = ref(11u, 0u), .decimals = 2u, .format = VM_SCREEN_SLOT_DURATION},
      {.ref = ref(12u, 0u), .format = VM_SCREEN_SLOT_DURATION},
  };
  const uint8_t fmt[] = {0xFFu, ' ', 0xFFu, ' ', 0xFFu};
  TEST_ASSERT_NULL(bind_tpl(3u, VM_SCREEN_MODE_LATEST, slots, 3u, fmt, sizeof(fmt)));
  pass();
  const char *expected = "00:13:20 26:03:05 -0:01:05";
  TEST_ASSERT_EQUAL_UINT32((uint32_t)strlen(expected), last_set()->len);
  TEST_ASSERT_EQUAL_STRING_LEN(expected, (const char *)last_set()->data, strlen(expected));
}

static void test_template_validation_and_limits(void) {
  const vm_screen_slot_t one[] = {{.ref = ref(10u, 0u), .decimals = 1u}};
  const uint8_t no_mark[] = {'a', 'b'};
  const uint8_t one_mark[] = {'a', 0xFFu};
  const uint8_t two_marks[] = {0xFFu, 0xFFu};

  // Mismatched 0xFF count, 0 slots, bad decimals, bad mode, taken TEXT prop.
  err_h e = bind_tpl(3u, VM_SCREEN_MODE_LATEST, one, 1u, no_mark, sizeof(no_mark));
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_TEMPLATE, e);
  err_free(e);
  e = bind_tpl(3u, VM_SCREEN_MODE_LATEST, one, 1u, two_marks, sizeof(two_marks));
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_TEMPLATE, e);
  err_free(e);
  e = bind_tpl(3u, VM_SCREEN_MODE_LATEST, one, 0u, no_mark, sizeof(no_mark));
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_TEMPLATE, e);
  err_free(e);
  const vm_screen_slot_t bad_dec[] = {{.ref = ref(10u, 0u), .decimals = VM_SCREEN_TEMPLATE_DECIMALS_MAX + 1u}};
  e = bind_tpl(3u, VM_SCREEN_MODE_LATEST, bad_dec, 1u, one_mark, sizeof(one_mark));
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_TEMPLATE, e);
  err_free(e);
  const vm_screen_slot_t bad_fmt[] = {{.ref = ref(10u, 0u), .format = VM_SCREEN_SLOT_FORMAT_CNT}};
  e = bind_tpl(3u, VM_SCREEN_MODE_LATEST, bad_fmt, 1u, one_mark, sizeof(one_mark));
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_TEMPLATE, e);
  err_free(e);
  e = bind_tpl(3u, VM_SCREEN_MODE_LAST + 1u, one, 1u, one_mark, sizeof(one_mark));
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_MODE, e);
  err_free(e);

  // Collides with a direct TEXT binding on the same widget.
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_TEXT, VM_SCREEN_MODE_LATEST));
  e = bind_tpl(3u, VM_SCREEN_MODE_LATEST, one, 1u, one_mark, sizeof(one_mark));
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_BIND_TAKEN, e);
  err_free(e);

  // At most CONFIG_VM_SCREEN_TEMPLATES_MAX templates.
  for (uint32_t i = 0u; i < CONFIG_VM_SCREEN_TEMPLATES_MAX; i++) {
    TEST_ASSERT_NULL(bind_tpl((uint8_t)(10u + i), VM_SCREEN_MODE_LATEST, one, 1u, one_mark, sizeof(one_mark)));
  }
  e = bind_tpl(99u, VM_SCREEN_MODE_LATEST, one, 1u, one_mark, sizeof(one_mark));
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_TEMPLATES_FULL, e);
  err_free(e);
}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_every_single_value_property_is_bound_and_no_other);
  RUN_TEST(test_one_binding_per_widget_property);
  RUN_TEST(test_at_most_binds_max);
  RUN_TEST(test_a_value_is_set_first_then_only_when_its_window_says_it_changed);
  RUN_TEST(test_binding_added_after_passes_still_sends_initial_value);
  RUN_TEST(test_latest_waits_for_in_flight_and_sends_the_last_value);
  RUN_TEST(test_every_sends_each_changed_pass_without_waiting);
  RUN_TEST(test_a_full_lane_loses_nothing_the_next_pass_sends_the_rest);
  RUN_TEST(test_a_set_from_before_a_reset_is_dropped);
  RUN_TEST(test_an_element_a_float_rounded_and_scalar_geometry);
  RUN_TEST(test_a_text_whole_a_long_one_cut_between_characters);
  RUN_TEST(test_invalid_or_missing_values_set_nothing);
  RUN_TEST(test_a_refused_set_is_reported_once);
  RUN_TEST(test_template_formats_floats_ints_and_concatenates_strings);
  RUN_TEST(test_template_missing_nan_and_utf8_truncation);
  RUN_TEST(test_template_shows_seconds_as_a_time_of_day_or_a_duration);
  RUN_TEST(test_template_validation_and_limits);
  return UNITY_END();
}
