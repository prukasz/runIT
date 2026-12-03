/* Host tests of sys_event_stream: the real sys_event_stream.c, sys_event and the data matrix; a spy port linked from
 * EVENTS stands for the app's session. Inline publishes reach the stream's listener before they return.
 * Run: python test_host/run.py sys_event_stream   (test_host/HOST_TESTS.MD) */
#include <string.h>

#include "cmd.h"
#include "data_matrix.h"
#include "host_assert.h"
#include "host_freertos.h"
#include "module_id.h"
#include "sys_event.h"
#include "sys_event_stream.h"
#include "sys_session_events.h"
#include "unity.h"

/* A module of the tests' own: an edge that drives code (flags 0) and an event that matters to the user. */
MODULE_ID_DECLARE(MODULE_ID_TESTEV, 0x3A)
#define TESTEV_EVENTS(X, P)                            \
  X(P, EDGE,  0x01, 0,                { int32_t v; }) \
  X(P, FAULT, 0x02, SYS_EVENT_NOTIFY, {})
SYS_EVENTS_DECLARE(TESTEV, MODULE_ID_TESTEV, SYS)

#define APP  0x80u  // the peer that follows
#define APP2 0x81u

static data_matrix_port_t s_app;
static int s_out;  // events that went out of EVENTS
static uint32_t s_last_tag;

static void app_in(data_matrix_port_t* self, data_matrix_port_id_t from, uint8_t flags, const uint8_t* data,
                   uint32_t len) {
  (void)self, (void)from, (void)flags;
  sys_event_t e;
  TEST_ASSERT_TRUE(len >= CMD_HEAD + sizeof(e));
  memcpy(&e, data + CMD_HEAD, sizeof(e));
  s_last_tag = e.key.tag;
  s_out++;
}

static const data_matrix_port_id_t k_events = DATA_MATRIX_PORT(DATA_MATRIX_PORT_MODULE, MODULE_ID_SYS_EVENT);

static sys_event_key_t key(uint32_t tag, uint16_t source, uint16_t channel) {
  return (sys_event_key_t){.tag = tag, .source = source, .channel = channel};
}

static void edge(uint16_t source, uint16_t channel) {
  TEST_ASSERT_NULL(SYS_EVENT_PUBLISH(TESTEV_EV_EDGE, source, channel, .v = 1));
  host_idle();
}

void setUp(void) {
  s_app = (data_matrix_port_t){.id = DATA_MATRIX_PORT(DATA_MATRIX_PORT_PROVIDER, 7), .in = app_in};
  TEST_ASSERT_NULL(data_matrix_register(&s_app));
  TEST_ASSERT_NULL(data_matrix_connect(&(data_matrix_link_t){k_events, s_app.id}));
  s_out = 0;
  s_last_tag = 0;
}

void tearDown(void) {
  TEST_ASSERT_NULL(SYS_EVENT_PUBLISH(SESSION_EV_GONE, APP, 0));  // the followers' sessions end: nothing stays
  TEST_ASSERT_NULL(SYS_EVENT_PUBLISH(SESSION_EV_GONE, APP2, 0));
  host_idle();
  TEST_ASSERT_NULL(data_matrix_disconnect(&(data_matrix_link_t){k_events, s_app.id}));
  TEST_ASSERT_NULL(data_matrix_unregister(&s_app));
}

static void test_a_notify_event_goes_out_and_an_unfollowed_one_does_not(void) {
  TEST_ASSERT_NULL(SYS_EVENT_PUBLISH(TESTEV_EV_FAULT, 1, 0));
  host_idle();
  TEST_ASSERT_EQUAL_INT(1, s_out);
  TEST_ASSERT_EQUAL_HEX32(TESTEV_EV_FAULT, s_last_tag);
  edge(2, 5);
  TEST_ASSERT_EQUAL_INT(1, s_out);
}

static void test_a_followed_key_sends_its_events_until_unfollowed(void) {
  const sys_event_key_t pin5 = key(EVT_TAG(MODULE_ID_TESTEV, SYS_EVENT_ANY_CODE), 2, 5);
  TEST_ASSERT_NULL(sys_event_stream_follow(APP, &pin5));
  TEST_ASSERT_NULL(sys_event_stream_follow(APP, &pin5));  // again: not a second slot
  edge(2, 5);
  TEST_ASSERT_EQUAL_INT(1, s_out);
  TEST_ASSERT_EQUAL_HEX32(TESTEV_EV_EDGE, s_last_tag);
  edge(2, 6);  // another pin
  TEST_ASSERT_EQUAL_INT(1, s_out);

  sys_event_stream_unfollow(APP, &pin5);
  edge(2, 5);
  TEST_ASSERT_EQUAL_INT(1, s_out);
}

static void test_the_keys_of_a_session_that_ends_go_with_it(void) {
  const sys_event_key_t any = key(SYS_EVENT_ANY_TAG, SYS_EVENT_ANY_SOURCE, SYS_EVENT_ANY_CHANNEL);
  TEST_ASSERT_NULL(sys_event_stream_follow(APP, &any));
  TEST_ASSERT_NULL(SYS_EVENT_PUBLISH(SESSION_EV_GONE, APP2, 0));  // another peer's end: the key stays
  host_idle();
  const int before = s_out;
  edge(3, 1);
  TEST_ASSERT_EQUAL_INT(before + 1, s_out);

  TEST_ASSERT_NULL(SYS_EVENT_PUBLISH(SESSION_EV_GONE, APP, 0));
  host_idle();
  const int after = s_out;
  edge(3, 1);
  TEST_ASSERT_EQUAL_INT(after, s_out);
}

static void test_a_full_table_refuses_one_more_key(void) {
  const sys_event_key_t one = key(TESTEV_EV_EDGE, 1, 1), two = key(TESTEV_EV_EDGE, 1, 2);
  TEST_ASSERT_NULL(sys_event_stream_follow(APP, &one));
  TEST_ASSERT_NULL(sys_event_stream_follow(APP2, &one));  // its own slot
  err_h e = sys_event_stream_follow(APP, &two);
  TEST_ASSERT_ERR_TAG(ERR_FULL, e);
  err_free(e);
}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_a_notify_event_goes_out_and_an_unfollowed_one_does_not);
  RUN_TEST(test_a_followed_key_sends_its_events_until_unfollowed);
  RUN_TEST(test_the_keys_of_a_session_that_ends_go_with_it);
  RUN_TEST(test_a_full_table_refuses_one_more_key);
  return UNITY_END();
}
