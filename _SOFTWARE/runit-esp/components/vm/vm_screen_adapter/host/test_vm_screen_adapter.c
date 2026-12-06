/* Host tests of vm_screen_adapter: the real vm_screen_adapter.c, vm_screen_template.c, sys_event and errors. The VM is
 * the test's: its hooks (vm_exec_add_hooks) are kept and called by the test, its values (vm_screen_source_read) are a
 * table of the test; sys_screen_set is a spy. A direct binding and a template with its places are checked when they
 * are added; a sample reads the values and the UI lane sets what changed; the VM's reset drops everything. The
 * template's own rules: test_vm_screen_template.c.
 * Run: python test_host/run.py vm_screen_adapter   (test_host/HOST_TESTS.MD) */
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

#define AS_IS  "\xFF\xFF"  // a place of a template, as the app compiles it: the value as it is
#define DEC(n) "\xFF" n    // a place with n decimals: DEC("\x01")

/* ---- the VM: its hooks and its values -------------------------------------------------------------------------- */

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
  uint8_t data[32];
} fake_obj_t;

static fake_obj_t s_objs[4];

static fake_obj_t *obj_of(uint16_t id) {
  for (uint32_t i = 0u; i < ARRAY_LEN(s_objs); i++) {
    if (s_objs[i].obj_id == id && s_objs[i].type != VM_OBJ_NONE) {
      return &s_objs[i];
    }
  }
  return NULL;
}

bool vm_screen_source_read(vm_screen_ref_t ref, uint32_t count, vm_screen_value_t *out) {
  fake_obj_t *o = obj_of(ref.obj_id);
  if (o == NULL) {
    return false;
  }
  if (o->type == VM_OBJ_STR) {
    *out = (vm_screen_value_t){.type = o->type, .len = (uint8_t)o->items, .data = o->data};
    return true;
  }
  if ((uint32_t)ref.idx + count > o->items) {
    return false;
  }
  uint8_t w = vm_type_width(o->type);
  *out = (vm_screen_value_t){.type = o->type, .len = (uint8_t)(count * w), .data = &o->data[ref.idx * w]};
  return true;
}

static void obj_i32(uint32_t slot, uint16_t id, const int32_t *values, uint16_t n) {
  s_objs[slot] = (fake_obj_t){.obj_id = id, .type = VM_OBJ_I32, .items = n};
  memcpy(s_objs[slot].data, values, n * 4u);
}

static void obj_f(uint32_t slot, uint16_t id, float v) {
  s_objs[slot] = (fake_obj_t){.obj_id = id, .type = VM_OBJ_F, .items = 1u};
  memcpy(s_objs[slot].data, &v, 4u);
}

static void obj_str(uint32_t slot, uint16_t id, const char *text) {
  s_objs[slot] = (fake_obj_t){.obj_id = id, .type = VM_OBJ_STR, .items = (uint16_t)strlen(text)};
  memcpy(s_objs[slot].data, text, strlen(text));
}

/* A pass ended: the sample hook, then the UI lane's turn */
static void pass(void) {
  s_hooks.sample();
  host_idle();
}

/* ---- sys_screen: a spy of what was set ------------------------------------------------------------------------- */

typedef struct {
  uint8_t id;
  uint8_t prop;
  uint32_t len;
  uint8_t data[64];
} set_t;

static set_t s_sets[16];
static int s_set_n;
static bool s_set_fails;

err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len) {
  ERR_CHECK(!s_set_fails, ERR_SCREEN_NO_OBJECT, .id = id);
  set_t *s = &s_sets[s_set_n++ % 16];
  *s = (set_t){.id = id, .prop = prop, .len = len};
  memcpy(s->data, data, len);
  return NULL;
}

ERR_MODULE_DEFINE(MODULE_ID_SCREEN, ERR_SYS_SCREEN_MAP)

static const set_t *last_set(void) {
  TEST_ASSERT_TRUE(s_set_n > 0);
  return &s_sets[(s_set_n - 1) % 16];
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

static err_h tmpl(uint8_t screen_id, const char *text) {
  return vm_screen_adapter_template(screen_id, text, (uint32_t)strlen(text));
}

void setUp(void) {
  if (s_hooks_added == 0) {
    TEST_ASSERT_NULL(vm_screen_adapter_init());
    err_set_sink(sink);
  }
  s_set_failed_reports = 0;
  s_hooks.reset();
  memset(s_objs, 0, sizeof(s_objs));
  s_set_n = 0;
  s_set_fails = false;
  pass();  // a pass with nothing bound: no CHANGED waiting from a test before
}

void tearDown(void) {
  host_idle();
}

/* ---- bindings checked ------------------------------------------------------------------------------------------ */

static void test_every_property_but_text_is_bound_directly(void) {
  for (uint8_t prop = 1u; prop <= SYS_SCREEN_PROP_LAST; prop++) {
    err_h e = vm_screen_adapter_bind(ref(prop, 0u), 3u, prop);
    if (prop == SYS_SCREEN_PROP_TEXT) {
      TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_PROP, e);
      err_free(e);
    } else {
      TEST_ASSERT_NULL(e);
    }
  }
  uint8_t bad[] = {0u, SYS_SCREEN_PROP_LAST + 1u};
  for (uint32_t i = 0u; i < ARRAY_LEN(bad); i++) {
    err_h e = vm_screen_adapter_bind(ref(10u, 0u), 4u, bad[i]);
    TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_PROP, e);
    TEST_ASSERT_EQUAL_UINT8(bad[i], ERR_DATA(e, ERR_VM_SCREEN_PROP)->prop);
    err_free(e);
  }
}

static void test_one_binding_per_widget_property(void) {
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE));
  err_h e = vm_screen_adapter_bind(ref(11u, 0u), 3u, SYS_SCREEN_PROP_VALUE);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_BIND_TAKEN, e);
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_VALUE, ERR_DATA(e, ERR_VM_SCREEN_BIND_TAKEN)->prop);
  err_free(e);
}

static void test_at_most_binds_max(void) {
  for (uint32_t i = 0u; i < CONFIG_VM_SCREEN_BINDS_MAX; i++) {
    TEST_ASSERT_NULL(vm_screen_adapter_bind(ref((uint16_t)i, 0u), (uint8_t)(i + 1u), SYS_SCREEN_PROP_VALUE));
  }
  err_h e = vm_screen_adapter_bind(ref(500u, 0u), 255u, SYS_SCREEN_PROP_VALUE);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_BINDS_FULL, e);
  TEST_ASSERT_EQUAL_UINT8(CONFIG_VM_SCREEN_BINDS_MAX, ERR_DATA(e, ERR_VM_SCREEN_BINDS_FULL)->max);
  err_free(e);
}

static void test_a_template_takes_a_value_for_each_place(void) {
  TEST_ASSERT_NULL(tmpl(2u, "temp " DEC("\x01") " C, " AS_IS));
  TEST_ASSERT_NULL(vm_screen_adapter_bind_place(ref(10u, 0u), 2u, 0u));
  TEST_ASSERT_NULL(vm_screen_adapter_bind_place(ref(11u, 3u), 2u, 1u));
  err_h e = vm_screen_adapter_bind_place(ref(12u, 0u), 2u, 2u);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_PLACE, e);
  TEST_ASSERT_EQUAL_UINT8(2u, ERR_DATA(e, ERR_VM_SCREEN_PLACE)->places);
  err_free(e);
  e = vm_screen_adapter_bind_place(ref(12u, 0u), 2u, 1u);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_PLACE_TAKEN, e);
  err_free(e);
  e = vm_screen_adapter_bind_place(ref(10u, 0u), 5u, 0u);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_NO_TEMPLATE, e);
  err_free(e);
}

static void test_one_template_per_label_and_a_wrong_one_refused(void) {
  TEST_ASSERT_NULL(tmpl(2u, AS_IS));
  err_h e = tmpl(2u, "x" AS_IS);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_BIND_TAKEN, e);
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_TEXT, ERR_DATA(e, ERR_VM_SCREEN_BIND_TAKEN)->prop);
  err_free(e);
  e = tmpl(3u, "temp \xFF");
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_TEMPLATE, e);
  TEST_ASSERT_EQUAL_UINT8(VM_SCREEN_TEMPLATE_CUT, ERR_DATA(e, ERR_VM_SCREEN_TEMPLATE)->reason);
  TEST_ASSERT_EQUAL_UINT8(5u, ERR_DATA(e, ERR_VM_SCREEN_TEMPLATE)->pos);
  err_free(e);
  for (uint32_t i = 1u; i < CONFIG_VM_SCREEN_TEMPLATES_MAX; i++) {
    TEST_ASSERT_NULL(tmpl((uint8_t)(10u + i), AS_IS));
  }
  e = tmpl(255u, AS_IS);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_TEMPLATES_FULL, e);
  err_free(e);
}

/* ---- values to the screen -------------------------------------------------------------------------------------- */

static void test_a_value_is_set_when_it_changes(void) {
  int32_t v = 42;
  obj_i32(0u, 10u, &v, 1u);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);
  TEST_ASSERT_EQUAL_UINT8(3u, last_set()->id);
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_VALUE, last_set()->prop);
  TEST_ASSERT_EQUAL_UINT32(4u, last_set()->len);
  TEST_ASSERT_EQUAL_INT32(42, i32_at(last_set(), 0u));
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);  // the same value: nothing set
  v = 43;
  obj_i32(0u, 10u, &v, 1u);
  pass();
  TEST_ASSERT_EQUAL_INT(2, s_set_n);
  TEST_ASSERT_EQUAL_INT32(43, i32_at(last_set(), 0u));
}

static void test_an_element_of_an_array_and_a_float_rounded(void) {
  const int32_t arr[] = {5, 6, 7};
  obj_i32(0u, 10u, arr, 3u);
  obj_f(1u, 11u, 2.6f);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 2u), 3u, SYS_SCREEN_PROP_VALUE));
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(11u, 0u), 4u, SYS_SCREEN_PROP_VALUE));
  pass();
  TEST_ASSERT_EQUAL_INT(2, s_set_n);
  TEST_ASSERT_EQUAL_INT32(7, i32_at(&s_sets[0], 0u));
  TEST_ASSERT_EQUAL_INT32(3, i32_at(&s_sets[1], 0u));
}

static void test_a_position_takes_two_elements_as_i16(void) {
  const int32_t xy[] = {0, 120, -8};
  obj_i32(0u, 10u, xy, 3u);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 1u), 3u, SYS_SCREEN_PROP_POS));
  pass();
  const set_t *s = last_set();
  TEST_ASSERT_EQUAL_UINT32(4u, s->len);
  int16_t x, y;
  memcpy(&x, &s->data[0], 2u);
  memcpy(&y, &s->data[2], 2u);
  TEST_ASSERT_EQUAL_INT16(120, x);
  TEST_ASSERT_EQUAL_INT16(-8, y);
}

static void test_a_value_that_is_not_there_sets_nothing(void) {
  const int32_t one[] = {1};
  obj_i32(0u, 10u, one, 1u);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_POS));    // needs two elements
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(99u, 0u), 4u, SYS_SCREEN_PROP_VALUE));  // no such object
  pass();
  TEST_ASSERT_EQUAL_INT(0, s_set_n);
}

static void test_a_template_renders_its_places(void) {
  obj_f(0u, 10u, 21.46f);
  obj_str(1u, 11u, "RUN");
  TEST_ASSERT_NULL(tmpl(2u, "temp " DEC("\x01") " C " AS_IS " " AS_IS));
  TEST_ASSERT_NULL(vm_screen_adapter_bind_place(ref(10u, 0u), 2u, 0u));
  TEST_ASSERT_NULL(vm_screen_adapter_bind_place(ref(11u, 7u), 2u, 1u));  // a text: its idx ignored
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_n);
  TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_PROP_TEXT, last_set()->prop);
  TEST_ASSERT_EQUAL_STRING_LEN("temp 21.5 C RUN ?", (const char *)last_set()->data, last_set()->len);
  TEST_ASSERT_EQUAL_UINT32(17u, last_set()->len);
  obj_str(1u, 11u, "STOP");
  pass();
  TEST_ASSERT_EQUAL_INT(2, s_set_n);
  TEST_ASSERT_EQUAL_STRING_LEN("temp 21.5 C STOP ?", (const char *)last_set()->data, last_set()->len);
}

static void test_a_refused_set_is_reported_once(void) {
  int32_t v = 1;
  obj_i32(0u, 10u, &v, 1u);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE));
  s_set_fails = true;
  pass();
  v = 2;
  obj_i32(0u, 10u, &v, 1u);
  pass();
  TEST_ASSERT_EQUAL_INT(1, s_set_failed_reports);  // the second refusal is not reported
  s_set_fails = false;
  v = 3;
  obj_i32(0u, 10u, &v, 1u);
  pass();
  s_set_fails = true;
  v = 4;
  obj_i32(0u, 10u, &v, 1u);
  pass();
  TEST_ASSERT_EQUAL_INT(2, s_set_failed_reports);  // a set passed between: reported again
}

static void test_the_vms_reset_drops_everything(void) {
  int32_t v = 1;
  obj_i32(0u, 10u, &v, 1u);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(10u, 0u), 3u, SYS_SCREEN_PROP_VALUE));
  TEST_ASSERT_NULL(tmpl(4u, AS_IS));
  s_hooks.reset();
  pass();
  TEST_ASSERT_EQUAL_INT(0, s_set_n);
  TEST_ASSERT_NULL(vm_screen_adapter_bind(ref(11u, 0u), 3u, SYS_SCREEN_PROP_VALUE));  // free again
  err_h e = vm_screen_adapter_bind_place(ref(11u, 0u), 4u, 0u);
  TEST_ASSERT_ERR_TAG(ERR_VM_SCREEN_NO_TEMPLATE, e);
  err_free(e);
}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_every_property_but_text_is_bound_directly);
  RUN_TEST(test_one_binding_per_widget_property);
  RUN_TEST(test_at_most_binds_max);
  RUN_TEST(test_a_template_takes_a_value_for_each_place);
  RUN_TEST(test_one_template_per_label_and_a_wrong_one_refused);
  RUN_TEST(test_a_value_is_set_when_it_changes);
  RUN_TEST(test_an_element_of_an_array_and_a_float_rounded);
  RUN_TEST(test_a_position_takes_two_elements_as_i16);
  RUN_TEST(test_a_value_that_is_not_there_sets_nothing);
  RUN_TEST(test_a_template_renders_its_places);
  RUN_TEST(test_a_refused_set_is_reported_once);
  RUN_TEST(test_the_vms_reset_drops_everything);
  return UNITY_END();
}
