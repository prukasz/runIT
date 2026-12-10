/* Host tests of sys_actions' draft: owned by the peer that began it, replaced by any BEGIN, so a write cut off with
   its link never blocks the next one and two writers never mix an image; and of the firmware version every record is
   stored behind: a record of another version never runs. The router's origin is a stub the test sets. */
#include <string.h>

#include "crc.h"
#include "kconfig/sys_actions.h"
#include "nvs_store.h"
#include "host_assert.h"
#include "router_queue.h"
#include "sys_actions.h"
#include "sys_actions_errors.h"
#include "unity.h"

extern void host_nvs_store_reset(void);

#define APP_A  0xF0u  // two clients, e.g. the app over BLE and a script over UART
#define APP_B  0xF1u
#define REC_ID SYS_ACTIONS_ID(SYS_ACTIONS_CLASS_USER, 0x42)

/* ---- Stubs of router_queue: the command being routed (its sender), and the queue nothing here uses ---- */
static cmd_req_t s_origin;
static bool s_on_task;

const cmd_req_t* router_origin(void) {
  return s_on_task ? &s_origin : NULL;
}

err_h router_inject(cmd_in_t req, uint8_t flags, router_done_f done, void* ctx) {
  (void)req, (void)flags, (void)done, (void)ctx;
  return NULL;
}

static void as_peer(uint8_t src) {
  s_on_task = true;
  s_origin = (cmd_req_t){.src = src};
}

// One frame of 3 bytes, [u16 len][key][dir][code]: framing is all the store checks.
static const uint8_t k_image[] = {3, 0, 0x10, 0x01, 0x02};
static const uint8_t k_other[] = {3, 0, 0x20, 0x01, 0x03};

static err_h write_whole(const uint8_t* image, uint16_t len) {
  ERR_TRY(sys_actions_record_begin(REC_ID, len));
  ERR_TRY(sys_actions_record_write(0, image, len));
  return sys_actions_record_commit(crc32_ieee(0, image, len));
}

static void assert_stored(const uint8_t* image, uint16_t len) {
  uint8_t buf[16];
  uint32_t got = 0;
  TEST_ASSERT_NULL(sys_actions_read(REC_ID, 0, buf, sizeof(buf), &got));
  TEST_ASSERT_EQUAL_UINT32(len, got);
  TEST_ASSERT_EQUAL_MEMORY(image, buf, len);
}

void setUp(void) {
  host_nvs_store_reset();
  s_on_task = false;
  TEST_ASSERT_NULL(sys_actions_init());
  as_peer(APP_A);
  sys_actions_abort();
}

void tearDown(void) {}

static void test_a_write_is_stored(void) {
  TEST_ASSERT_NULL(write_whole(k_image, sizeof(k_image)));
  assert_stored(k_image, sizeof(k_image));
}

/* A write cut off (its link ended before COMMIT) leaves a draft: the next BEGIN, from anyone, replaces it. */
static void test_a_draft_left_open_never_blocks(void) {
  TEST_ASSERT_NULL(sys_actions_record_begin(REC_ID, sizeof(k_image)));
  TEST_ASSERT_NULL(sys_actions_record_write(0, k_image, 2));  // the link ends here

  as_peer(APP_B);
  TEST_ASSERT_NULL(write_whole(k_other, sizeof(k_other)));
  assert_stored(k_other, sizeof(k_other));

  as_peer(APP_A);  // the same peer again, on a new link
  TEST_ASSERT_NULL(write_whole(k_image, sizeof(k_image)));
  assert_stored(k_image, sizeof(k_image));
}

/* Two peers at once: the one replaced is refused at its next step; what is stored is one whole image. */
static void test_a_replaced_writer_is_refused_never_mixed(void) {
  TEST_ASSERT_NULL(sys_actions_record_begin(REC_ID, sizeof(k_image)));
  as_peer(APP_B);
  TEST_ASSERT_NULL(sys_actions_record_begin(REC_ID, sizeof(k_other)));

  as_peer(APP_A);
  TEST_ASSERT_ERR_TAG(ERR_ACTION_NO_DRAFT, sys_actions_record_write(0, k_image, sizeof(k_image)));
  TEST_ASSERT_ERR_TAG(ERR_ACTION_NO_DRAFT, sys_actions_record_commit(crc32_ieee(0, k_image, sizeof(k_image))));
  sys_actions_abort();  // not A's draft: left to B

  as_peer(APP_B);
  TEST_ASSERT_NULL(sys_actions_record_write(0, k_other, sizeof(k_other)));
  TEST_ASSERT_NULL(sys_actions_record_commit(crc32_ieee(0, k_other, sizeof(k_other))));
  assert_stored(k_other, sizeof(k_other));
}

/* REMOVE_ALL is never refused for a draft: it drops it, and the writer's COMMIT finds none. */
static void test_remove_all_drops_a_draft(void) {
  TEST_ASSERT_NULL(write_whole(k_image, sizeof(k_image)));
  TEST_ASSERT_NULL(sys_actions_record_begin(REC_ID, sizeof(k_other)));
  TEST_ASSERT_NULL(sys_actions_record_write(0, k_other, sizeof(k_other)));

  TEST_ASSERT_NULL(sys_actions_remove_all());
  TEST_ASSERT_ERR_TAG(ERR_ACTION_NO_DRAFT, sys_actions_record_commit(crc32_ieee(0, k_other, sizeof(k_other))));
  uint32_t ids[4];
  uint16_t count = 0;
  TEST_ASSERT_NULL(sys_actions_list(0, ids, 4, &count, NULL));
  TEST_ASSERT_EQUAL_UINT16(0, count);
}

/* A record stored by another firmware version (its frames may name other ops) is neither run nor copied; it can still be
   read, and written again it runs. */
static void test_a_record_of_another_firmware_never_runs(void) {
  uint8_t blob[2 + sizeof(k_image)] = {(uint8_t)(SYS_ACTIONS_FIRMWARE_VERSION + 1), 0};
  memcpy(blob + 2, k_image, sizeof(k_image));
  nvs_store_ns_t ns;
  TEST_ASSERT_NULL(nvs_store_open(CONFIG_SYS_ACTIONS_PARTITION, "actions", &ns));
  TEST_ASSERT_NULL(nvs_store_set(ns, "a00000042", blob, sizeof(blob)));

  TEST_ASSERT_ERR_TAG(ERR_ACTION_FIRMWARE, sys_actions_run(REC_ID, true));
  TEST_ASSERT_ERR_TAG(ERR_ACTION_FIRMWARE, sys_actions_copy(REC_ID, REC_ID + 1));
  assert_stored(k_image, sizeof(k_image));

  TEST_ASSERT_NULL(write_whole(k_image, sizeof(k_image)));
  TEST_ASSERT_NULL(sys_actions_copy(REC_ID, REC_ID + 1));
}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_a_write_is_stored);
  RUN_TEST(test_a_draft_left_open_never_blocks);
  RUN_TEST(test_a_replaced_writer_is_refused_never_mixed);
  RUN_TEST(test_remove_all_drops_a_draft);
  RUN_TEST(test_a_record_of_another_firmware_never_runs);
  return UNITY_END();
}
