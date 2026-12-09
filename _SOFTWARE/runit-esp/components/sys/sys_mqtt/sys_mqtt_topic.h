/**
 * @file sys_mqtt_topic.h
 * @brief MQTT 3.1.1 topics and filters (4.7): their checks and the match of a topic to a filter, for the link's
 * channels.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>

/** @brief Whether `topic` ends in a level "+" after a "/" ("a/b/+"): a publish topic's peer. */
bool sys_mqtt_topic_is_wild(const char *topic);

/** @brief Whether `filter` is a subscribe filter: "+" only a whole level, "#" only the whole last level. */
bool sys_mqtt_topic_filter_ok(const char *filter);

/** @brief Whether `topic` is a channel's publish topic: no wildcard, but for a last level "+" after a "/". */
bool sys_mqtt_topic_pub_ok(const char *topic);

/**
 * @brief Whether `topic` (`len` bytes, no NUL) matches `filter`: "+" one level, "#" the rest and the parent level, a
 * topic starting with "$" never by a wildcard first level. `*out_level` / `*out_level_len` the level the filter's last
 * "+" took (length 0 when it has none).
 */
bool sys_mqtt_topic_matches(const char *filter, const char *topic, size_t len, const char **out_level,
                            size_t *out_level_len);
