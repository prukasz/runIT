/* Host tests of sys_mqtt's topics: the match of a topic to a filter (MQTT 3.1.1, 4.7), the level of the last "+", the
 * checks of a subscribe filter and of a publish topic. */
#include <string.h>

#include "sys_mqtt_topic.h"
#include "unity.h"

void setUp(void) {}

void tearDown(void) {}

static bool matches(const char *filter, const char *topic) {
  const char *level = NULL;
  size_t level_len = 0;
  return sys_mqtt_topic_matches(filter, topic, strlen(topic), &level, &level_len);
}

static void test_literal_filter_matches_only_its_topic(void) {
  TEST_ASSERT_TRUE(matches("a/b", "a/b"));
  TEST_ASSERT_FALSE(matches("a/b", "a/b/c"));
  TEST_ASSERT_FALSE(matches("a/b", "a"));
  TEST_ASSERT_FALSE(matches("a/b", "a/c"));
}

static void test_plus_is_one_whole_level_anywhere(void) {
  TEST_ASSERT_TRUE(matches("a/+", "a/x"));
  TEST_ASSERT_TRUE(matches("a/+", "a/"));
  TEST_ASSERT_FALSE(matches("a/+", "a/x/y"));
  TEST_ASSERT_FALSE(matches("a/+", "a"));
  TEST_ASSERT_TRUE(matches("+/+/c", "x/y/c"));
  TEST_ASSERT_FALSE(matches("a/+/c", "a/b/d"));
  TEST_ASSERT_TRUE(matches("+", "a"));
  TEST_ASSERT_FALSE(matches("+", "a/b"));
}

static void test_hash_is_the_rest_and_the_parent(void) {
  TEST_ASSERT_TRUE(matches("a/#", "a"));
  TEST_ASSERT_TRUE(matches("a/#", "a/b/c"));
  TEST_ASSERT_TRUE(matches("#", "x/y"));
  TEST_ASSERT_TRUE(matches("a/+/#", "a/s1/z"));
  TEST_ASSERT_FALSE(matches("a/#", "b/c"));
}

static void test_empty_levels_count(void) {
  TEST_ASSERT_TRUE(matches("a/", "a/"));
  TEST_ASSERT_FALSE(matches("a/", "a"));
  TEST_ASSERT_TRUE(matches("/+", "/x"));
}

static void test_dollar_topic_not_by_a_wildcard_first_level(void) {
  TEST_ASSERT_FALSE(matches("#", "$SYS/x"));
  TEST_ASSERT_FALSE(matches("+/x", "$SYS/x"));
  TEST_ASSERT_TRUE(matches("$SYS/#", "$SYS/x"));
}

static void test_level_of_the_last_plus(void) {
  const char *level = NULL;
  size_t level_len = 0;
  const char *topic = "runit/a/b/s1";
  TEST_ASSERT_TRUE(sys_mqtt_topic_matches("runit/+/b/+", topic, strlen(topic), &level, &level_len));
  TEST_ASSERT_EQUAL_UINT(2, level_len);
  TEST_ASSERT_EQUAL_STRING_LEN("s1", level, level_len);

  topic = "a/b/c";
  TEST_ASSERT_TRUE(sys_mqtt_topic_matches("a/#", topic, strlen(topic), &level, &level_len));
  TEST_ASSERT_EQUAL_UINT(0, level_len);
}

static void test_topic_given_by_length_not_nul(void) {
  const char *level = NULL;
  size_t level_len = 0;
  TEST_ASSERT_TRUE(sys_mqtt_topic_matches("a/+", "a/xyz/more", 5, &level, &level_len));
  TEST_ASSERT_EQUAL_STRING_LEN("xyz", level, level_len);
}

static void test_filter_check(void) {
  TEST_ASSERT_TRUE(sys_mqtt_topic_filter_ok("a/+"));
  TEST_ASSERT_TRUE(sys_mqtt_topic_filter_ok("+/x/+"));
  TEST_ASSERT_TRUE(sys_mqtt_topic_filter_ok("#"));
  TEST_ASSERT_TRUE(sys_mqtt_topic_filter_ok("a/#"));
  TEST_ASSERT_TRUE(sys_mqtt_topic_filter_ok(""));
  TEST_ASSERT_FALSE(sys_mqtt_topic_filter_ok("a/b#"));
  TEST_ASSERT_FALSE(sys_mqtt_topic_filter_ok("a/+b"));
  TEST_ASSERT_FALSE(sys_mqtt_topic_filter_ok("a/#/c"));
}

static void test_publish_topic_check(void) {
  TEST_ASSERT_TRUE(sys_mqtt_topic_pub_ok("a/b"));
  TEST_ASSERT_TRUE(sys_mqtt_topic_pub_ok("a/+"));
  TEST_ASSERT_TRUE(sys_mqtt_topic_pub_ok(""));
  TEST_ASSERT_FALSE(sys_mqtt_topic_pub_ok("+"));
  TEST_ASSERT_FALSE(sys_mqtt_topic_pub_ok("a/+/c"));
  TEST_ASSERT_FALSE(sys_mqtt_topic_pub_ok("a/#"));
  TEST_ASSERT_FALSE(sys_mqtt_topic_pub_ok("a+"));
  TEST_ASSERT_TRUE(sys_mqtt_topic_is_wild("a/+"));
  TEST_ASSERT_FALSE(sys_mqtt_topic_is_wild("a/b"));
}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_literal_filter_matches_only_its_topic);
  RUN_TEST(test_plus_is_one_whole_level_anywhere);
  RUN_TEST(test_hash_is_the_rest_and_the_parent);
  RUN_TEST(test_empty_levels_count);
  RUN_TEST(test_dollar_topic_not_by_a_wildcard_first_level);
  RUN_TEST(test_level_of_the_last_plus);
  RUN_TEST(test_topic_given_by_length_not_nul);
  RUN_TEST(test_filter_check);
  RUN_TEST(test_publish_topic_check);
  return UNITY_END();
}
