/**
 * @file sys_mqtt_topic.c
 * @brief MQTT 3.1.1 topics and filters (4.7): their checks and the match of a topic to a filter.
 */
#include "sys_mqtt_topic.h"

#include <string.h>

bool sys_mqtt_topic_is_wild(const char *topic)
{
    size_t len = strlen(topic);
    return len >= 2u && topic[len - 2u] == '/' && topic[len - 1u] == '+';
}

bool sys_mqtt_topic_filter_ok(const char *filter)
{
    for (const char *c = filter; *c != '\0'; c++) {
        bool level_start = c == filter || c[-1] == '/';
        if ((*c == '+' && !(level_start && (c[1] == '\0' || c[1] == '/'))) ||
            (*c == '#' && !(level_start && c[1] == '\0'))) {
            return false;
        }
    }
    return true;
}

bool sys_mqtt_topic_pub_ok(const char *topic)
{
    size_t len = strlen(topic);
    return strcspn(topic, "+#") >= (sys_mqtt_topic_is_wild(topic) ? len - 1u : len);
}

bool sys_mqtt_topic_matches(const char *filter, const char *topic, size_t len, const char **out_level,
                            size_t *out_level_len)
{
    if (len > 0u && topic[0] == '$' && (filter[0] == '+' || filter[0] == '#')) {
        return false;
    }
    const char *end = &topic[len];
    bool filter_left = true;
    bool topic_left = true; /* a level of the topic starts at `topic` */
    bool same = true;
    *out_level_len = 0u;
    while (same && filter_left) {
        size_t f_len = strcspn(filter, "/");
        if (f_len == 1u && filter[0] == '#') {
            return true;
        }
        if (!topic_left) {
            return false;
        }
        const char *slash = memchr(topic, '/', (size_t)(end - topic));
        size_t t_len = (size_t)((slash != NULL ? slash : end) - topic);
        if (f_len == 1u && filter[0] == '+') {
            *out_level = topic;
            *out_level_len = t_len;
        } else {
            same = f_len == t_len && memcmp(filter, topic, f_len) == 0;
        }
        topic_left = slash != NULL;
        topic = slash != NULL ? &slash[1] : end;
        filter_left = filter[f_len] == '/';
        filter = &filter[f_len + (filter_left ? 1u : 0u)];
    }
    return same && !topic_left;
}
