/* Host tests of core/board_id (default ID and name, NVS load/save, range and name validation, corrupt value fallback). */
#include <string.h>

#include "board_id.h"
#include "board_id_port.h"
#include "cmd.h"
#include "host_assert.h"
#include "kconfig/board_id.h"
#include "nvs_store.h"
#include "unity.h"

extern void host_nvs_store_reset(void);

static uint32_t s_rand = 0x12345678u;
static uint32_t s_build = 0xABCDEF01u;
uint32_t board_id_port_random(void) { return s_rand; }
uint32_t board_id_port_build(void) { return s_build; }

void setUp(void) {
  host_nvs_store_reset();
}

void tearDown(void) {}

static void test_default_id_and_boot_build_ids(void) {
  TEST_ASSERT_NULL(board_id_init());
  TEST_ASSERT_EQUAL_UINT8(CONFIG_BOARD_ID_DEFAULT, board_id());
  char name[BOARD_NAME_SIZE];
  board_name(name);
  TEST_ASSERT_EQUAL_STRING(CONFIG_BOARD_NAME_DEFAULT, name);
  TEST_ASSERT_EQUAL_HEX32(s_rand, board_boot_id());
  TEST_ASSERT_EQUAL_HEX32(s_build, board_build_id());
}

static void test_save_reload_and_validation(void) {
  TEST_ASSERT_NULL(board_id_init());

  /* Client & reserved IDs refused (0xF0..0xFF) */
  err_h e = board_id_save(CMD_SRC_CLIENT_FIRST, "a");
  TEST_ASSERT_ERR_TAG(ERR_BAD_ARG, e);
  err_free(e);

  e = board_id_save(CMD_SRC_SELF, "a");
  TEST_ASSERT_ERR_TAG(ERR_BAD_ARG, e);
  err_free(e);

  e = board_id_save(CMD_SRC_ALL, "a");
  TEST_ASSERT_ERR_TAG(ERR_BAD_ARG, e);
  err_free(e);

  /* Valid board ID persisted and loaded on next init */
  TEST_ASSERT_NULL(board_id_save(0x42u, "Arm"));
  TEST_ASSERT_EQUAL_UINT8(CONFIG_BOARD_ID_DEFAULT, board_id());  /* not until it is taken */
  TEST_ASSERT_TRUE(board_id_pending());
  board_id_apply();
  TEST_ASSERT_EQUAL_UINT8(0x42u, board_id());
  TEST_ASSERT_FALSE(board_id_pending());
  TEST_ASSERT_NULL(board_id_init());
  TEST_ASSERT_EQUAL_UINT8(0x42u, board_id());
  char name[BOARD_NAME_SIZE];
  board_name(name);
  TEST_ASSERT_EQUAL_STRING("Arm", name);

  /* CMD_SRC_NONE (0) is also valid */
  TEST_ASSERT_NULL(board_id_save(CMD_SRC_NONE, ""));
  TEST_ASSERT_NULL(board_id_init());
  TEST_ASSERT_EQUAL_UINT8(CMD_SRC_NONE, board_id());
  board_name(name);
  TEST_ASSERT_EQUAL_STRING(CONFIG_BOARD_NAME_DEFAULT, name);  /* an empty name is the default's */
}

static void test_name_is_saved_with_the_id_and_taken_with_it(void) {
  TEST_ASSERT_NULL(board_id_init());
  TEST_ASSERT_NULL(board_id_save(CMD_SRC_BOARD_FIRST, "Arm"));
  char name[BOARD_NAME_SIZE];
  board_name(name);
  TEST_ASSERT_EQUAL_STRING(CONFIG_BOARD_NAME_DEFAULT, name);  /* not until it is taken */
  board_id_apply();
  board_name(name);
  TEST_ASSERT_EQUAL_STRING("Arm", name);

  /* A new name under the same id is pending too. */
  TEST_ASSERT_NULL(board_id_save(CMD_SRC_BOARD_FIRST, "Leg"));
  TEST_ASSERT_TRUE(board_id_pending());
  board_id_apply();
  TEST_ASSERT_FALSE(board_id_pending());
  board_name(name);
  TEST_ASSERT_EQUAL_STRING("Leg", name);

  /* The longest name fits; one longer, one with a control character or without its NUL is refused, and the saved stays. */
  TEST_ASSERT_NULL(board_id_save(CMD_SRC_BOARD_FIRST, "123456789012345"));
  char long_name[BOARD_NAME_SIZE];
  memset(long_name, 'x', sizeof(long_name));
  err_h e = board_id_save(CMD_SRC_BOARD_FIRST, long_name);
  TEST_ASSERT_ERR_TAG(ERR_BAD_ARG, e);
  err_free(e);
  e = board_id_save(CMD_SRC_BOARD_FIRST, "a	b");
  TEST_ASSERT_ERR_TAG(ERR_BAD_ARG, e);
  err_free(e);
  TEST_ASSERT_NULL(board_id_init());
  board_name(name);
  TEST_ASSERT_EQUAL_STRING("123456789012345", name);
}

static void test_corrupt_stored_id_falls_back_to_default(void) {
  nvs_store_ns_t ns = 0;
  TEST_ASSERT_NULL(nvs_store_open("nvs", "board_id", &ns));
  const uint8_t bad = 0xF5u;
  TEST_ASSERT_NULL(nvs_store_set(ns, "id", &bad, sizeof(bad)));
  const char bad_name[] = "a	b";
  TEST_ASSERT_NULL(nvs_store_set(ns, "name", bad_name, sizeof(bad_name)));

  TEST_ASSERT_NULL(board_id_init());
  TEST_ASSERT_EQUAL_UINT8(CONFIG_BOARD_ID_DEFAULT, board_id());
  char name[BOARD_NAME_SIZE];
  board_name(name);
  TEST_ASSERT_EQUAL_STRING(CONFIG_BOARD_NAME_DEFAULT, name);
}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_default_id_and_boot_build_ids);
  RUN_TEST(test_save_reload_and_validation);
  RUN_TEST(test_name_is_saved_with_the_id_and_taken_with_it);
  RUN_TEST(test_corrupt_stored_id_falls_back_to_default);
  return UNITY_END();
}
