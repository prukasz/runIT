/* Host tests of vm_screen_template: a template made (each wrong one with its byte and reason) and rendered with the
 * VM's values (numbers of each type, a text, decimals, a cut that fits the room). A template is as the app compiles
 * it: AS_IS and DEC() below are its places.
 * Run: python test_host/run.py vm_screen_adapter -k template   (test_host/HOST_TESTS.MD) */
#include <string.h>

#include "sys_screen.h"
#include "unity.h"
#include "vm_exec.h"
#include "vm_obj.h"
#include "vm_screen_source.h"
#include "vm_screen_template.h"

#define AS_IS  "\xFF\xFF"  // a place, the value as it is
#define DEC(n) "\xFF" n    // a place with n decimals: DEC("\x01")

/* What the adapter, built into this suite too, needs of the VM and the screen: never called here */
err_h vm_exec_add_hooks(vm_exec_hooks_t hooks) {
  (void)hooks;
  return NULL;
}

bool vm_screen_source_read(vm_screen_ref_t ref, uint32_t count, vm_screen_value_t *out) {
  (void)ref;
  (void)count;
  (void)out;
  return false;
}

err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len) {
  (void)id;
  (void)prop;
  (void)data;
  (void)len;
  return NULL;
}

/* A literal's bytes: a format of 0 decimals is a 0 byte */
#define LEN(lit) ((uint32_t)sizeof(lit) - 1u)

static vm_screen_template_t make_len(const char *text, uint32_t len) {
  vm_screen_template_t t;
  uint32_t pos;
  TEST_ASSERT_EQUAL_MESSAGE(VM_SCREEN_TEMPLATE_OK, vm_screen_template_make(&t, text, len, &pos), text);
  return t;
}
#define make(lit) make_len(lit, LEN(lit))

static void assert_wrong(const char *text, uint32_t len, vm_screen_template_e reason, uint32_t pos) {
  vm_screen_template_t t;
  uint32_t at;
  TEST_ASSERT_EQUAL_MESSAGE(reason, vm_screen_template_make(&t, text, len, &at), text);
  TEST_ASSERT_EQUAL_UINT32_MESSAGE(pos, at, text);
}

/* The template rendered with the values into a room of cap, as a NUL-ended string */
static const char *render_len(const char *text, uint32_t len, const vm_screen_value_t *values, uint32_t cap) {
  static char out[128];
  vm_screen_template_t t = make_len(text, len);
  uint32_t n = vm_screen_template_render(&t, values, out, cap);
  TEST_ASSERT_TRUE(n <= cap);
  out[n] = '\0';
  return out;
}
#define render(lit, values, cap) render_len(lit, LEN(lit), values, cap)

static const float k_temp = 21.46f;
static const int32_t k_neg = -7;
static const uint32_t k_big = 4000000000u;
static const uint8_t k_u8 = 200u;
static const uint8_t k_true = 1u;

static vm_screen_value_t num(uint8_t type, const void *data, uint8_t len) {
  return (vm_screen_value_t){.type = type, .len = len, .data = data};
}

void setUp(void) {}

void tearDown(void) {}

static void test_the_places_are_counted(void) {
  TEST_ASSERT_EQUAL_UINT8(1u, make("temp " AS_IS " C").values);
  TEST_ASSERT_EQUAL_UINT8(2u, make(DEC("\x01") " of " AS_IS).values);
  TEST_ASSERT_EQUAL_UINT8(5u, make(AS_IS AS_IS AS_IS AS_IS AS_IS).values);
  TEST_ASSERT_EQUAL_UINT8(1u, make("{" DEC("\x06") "}").values);  // braces are text
}

static void test_a_wrong_template_names_its_byte(void) {
  assert_wrong("temp \xFF", 6u, VM_SCREEN_TEMPLATE_CUT, 5u);
  assert_wrong("ab" DEC("\x07"), 4u, VM_SCREEN_TEMPLATE_BAD_FORMAT, 2u);
  assert_wrong("plain", 5u, VM_SCREEN_TEMPLATE_NO_VALUE, 5u);
  assert_wrong("", 0u, VM_SCREEN_TEMPLATE_NO_VALUE, 0u);
  assert_wrong(AS_IS AS_IS AS_IS AS_IS AS_IS " " AS_IS, 13u, VM_SCREEN_TEMPLATE_TOO_MANY, 11u);
}

static void test_a_template_up_to_template_max(void) {
  char text[CONFIG_VM_SCREEN_TEMPLATE_MAX + 1];
  memset(text, 'x', sizeof(text));
  memcpy(text, AS_IS, 2u);
  vm_screen_template_t t;
  uint32_t pos;
  TEST_ASSERT_EQUAL(VM_SCREEN_TEMPLATE_OK, vm_screen_template_make(&t, text, CONFIG_VM_SCREEN_TEMPLATE_MAX, &pos));
  TEST_ASSERT_EQUAL(VM_SCREEN_TEMPLATE_TOO_LONG,
                    vm_screen_template_make(&t, text, CONFIG_VM_SCREEN_TEMPLATE_MAX + 1u, &pos));
}

static void test_numbers_of_each_type(void) {
  vm_screen_value_t v[] = {num(VM_OBJ_F, &k_temp, 4u), num(VM_OBJ_I32, &k_neg, 4u), num(VM_OBJ_U32, &k_big, 4u),
                           num(VM_OBJ_U8, &k_u8, 1u), num(VM_OBJ_B, &k_true, 1u)};
  TEST_ASSERT_EQUAL_STRING("21.46 -7 4000000000 200 1", render(AS_IS " " AS_IS " " AS_IS " " AS_IS " " AS_IS, v, 64u));
}

static void test_decimals_round_any_number(void) {
  vm_screen_value_t v[] = {num(VM_OBJ_F, &k_temp, 4u), num(VM_OBJ_I32, &k_neg, 4u)};
  TEST_ASSERT_EQUAL_STRING("temp 21.5 C, -7.00", render("temp " DEC("\x01") " C, " DEC("\x02"), v, 64u));
  TEST_ASSERT_EQUAL_STRING("21", render(DEC("\x00"), v, 64u));
}

static void test_a_text_as_it_is_up_to_its_nul(void) {
  static const char state[8] = "RUN";
  static const char full[4] = {'A', 'B', 'C', 'D'};  // no NUL: its length
  vm_screen_value_t v[] = {num(VM_OBJ_STR, state, sizeof(state)), num(VM_OBJ_STR, full, sizeof(full))};
  TEST_ASSERT_EQUAL_STRING("state: RUN [ABCD]", render("state: " DEC("\x02") " [" AS_IS "]", v, 64u));
}

static void test_a_value_it_cannot_read_is_a_question_mark(void) {
  vm_screen_value_t v[] = {num(VM_OBJ_F, &k_temp, 2u), num(VM_OBJ_PTR, &k_neg, 4u)};
  TEST_ASSERT_EQUAL_STRING("? ?", render(AS_IS " " AS_IS, v, 64u));
}

static void test_a_cut_keeps_whole_characters_and_stops(void) {
  static const char word[] = "\xC5\xBC\xC3\xB3\xC5\x82w";  // "zolw" with three 2-byte letters: 7 bytes
  vm_screen_value_t v[] = {num(VM_OBJ_STR, word, sizeof(word) - 1u), num(VM_OBJ_U8, &k_u8, 1u)};
  TEST_ASSERT_EQUAL_STRING("\xC5\xBC\xC3\xB3", render(AS_IS AS_IS, v, 5u));  // the third letter does not fit whole
  TEST_ASSERT_EQUAL_STRING("ab", render("ab" AS_IS "c" AS_IS, v, 3u));        // nothing after the cut
}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_the_places_are_counted);
  RUN_TEST(test_a_wrong_template_names_its_byte);
  RUN_TEST(test_a_template_up_to_template_max);
  RUN_TEST(test_numbers_of_each_type);
  RUN_TEST(test_decimals_round_any_number);
  RUN_TEST(test_a_text_as_it_is_up_to_its_nul);
  RUN_TEST(test_a_value_it_cannot_read_is_a_question_mark);
  RUN_TEST(test_a_cut_keeps_whole_characters_and_stops);
  return UNITY_END();
}
