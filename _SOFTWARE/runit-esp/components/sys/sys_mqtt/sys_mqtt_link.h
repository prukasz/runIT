/**
 * @file sys_mqtt_link.h
 * @brief The board's MQTT link (DESIGN.md): TCP and the MQTT session kept up by one worker task while Wi-Fi is
 * connected, the broker, and channels: a pair of topics under a number, what comes in on one handed to its reader, what is sent on one
 * queued and published by the worker. provider_mqtt makes a channel of each MQTT provider; sys_mqtt_link_publish sends
 * on any topic without one. The MQTT client is the link's: nothing else reaches it. The worker's stack is made by
 * init, the send queues when the link is first online: a board that never starts MQTT holds neither.
 */
#ifndef SYS_MQTT_LINK_H
#define SYS_MQTT_LINK_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "sys_mqtt_client.h"
#include "sys_mqtt_errors.h"

#ifdef __cplusplus
extern "C" {
#endif

/** @brief The most bytes of a topic, its NUL included. */
#define SYS_MQTT_LINK_TOPIC_MAX 64u

/** @brief The most bytes of the broker's host name or address, its NUL included. */
#define SYS_MQTT_LINK_HOST_MAX 64u

/** @brief The most bytes kept per channel for polling the latest received payload (`sys_mqtt_link_poll_rx`). */
#define SYS_MQTT_LINK_RX_MAX SYS_MQTT_MAX_MSG_SIZE

/**
 * @brief A channel's reader, on the worker task: one message in (`data`, `len`), or with `data` NULL the link's
 * state (`len` != 0: online).
 */
typedef void (*sys_mqtt_link_rx_t)(void *ctx, const uint8_t *data, uint32_t len);

/**
 * @brief Sets the link up, once, over its TCP socket (sys_tcp.h): its client (the board's name its id), no worker yet.
 * It stays offline until sys_mqtt_link_connect (the app's or the boot record's), which makes the worker, then connects
 * as soon as Wi-Fi is connected (sys_wifi_connect is the app's or the boot's, never the link's).
 * @return ERR_MQTT_BAD_ARG for a bad argument or a second init.
 */
err_h sys_mqtt_link_init(const char *broker_host, uint16_t broker_port);

/** @brief The broker the next connect goes to. */
MUST_USE err_h sys_mqtt_link_set_broker(const char *broker_host, uint16_t broker_port);

/** @brief The broker's host and port. */
MUST_USE err_h sys_mqtt_link_get_broker(char *host_buf, size_t max_len, uint16_t *out_port);

/**
 * @brief Connects (TCP, MQTT) whenever Wi-Fi is connected, and reconnects after a loss. The first call makes the worker.
 * @return ERR_MQTT_NO_MEM when the worker is not made.
 */
MUST_USE err_h sys_mqtt_link_connect(void);

/** @brief Ends the session, closes the socket and stops reconnecting. */
MUST_USE err_h sys_mqtt_link_disconnect(void);

/** @brief The broker login the next connect gives ("" user: none) and the keepalive (0: none). */
MUST_USE err_h sys_mqtt_link_set_login(const char *username, const char *password, uint16_t keepalive_sec);

/** @brief The login's user name and the keepalive. */
MUST_USE err_h sys_mqtt_link_get_login(char *user_buf, size_t max_len, uint16_t *out_keepalive_sec);

/** @brief The client's state and id. */
MUST_USE err_h sys_mqtt_link_get_session(sys_mqtt_client_state_t *out_state, char *id_buf, size_t max_len);

/** @brief Whether the MQTT session is up. */
bool sys_mqtt_link_is_online(void);

/** @brief Whether the link is wanted: from sys_mqtt_link_connect to sys_mqtt_link_disconnect. */
bool sys_mqtt_link_is_enabled(void);

/**
 * @brief Opens channel `id`: `pub` the topic it publishes on, `sub` the filter it hears ("" = none; not both). `sub`
 * is a filter ("+" a level, "#" the rest; sys_mqtt_topic.h); every channel it matches gets a message, a filter shared
 * by channels is subscribed once and kept while one hears it. `pub` has no wildcard but for a last level "+", filled
 * when a message is sent with the level the last "+" of `sub` took from the last message in.
 * `id` is not open already (the registry's ids are unique); the calls below on it come only while it is open.
 * @return ERR_MQTT_BAD_ARG, ERR_MQTT_TOPIC_TOO_LONG, ERR_MQTT_BAD_TOPIC, ERR_MQTT_PROVIDER_FULL, or the subscribe's
 * error when online.
 */
err_h sys_mqtt_link_open(uint8_t id, const char *pub, const char *sub, sys_mqtt_link_rx_t rx, void *ctx);

/** @brief Closes channel `id`: its reader is not called again. */
void sys_mqtt_link_close(uint8_t id);

/**
 * @brief Queues a message on channel `id`'s publish topic (CMD_SEND_URGENT: before the others). No room: it waits up to
 * `wait_ms` (CMD_SEND_NOWAIT: not at all), then ERR_BUSY. Before the link is first online: ERR_MQTT_NOT_CONNECTED.
 */
err_h sys_mqtt_link_send(uint8_t id, const uint8_t *data, uint32_t len, uint8_t flags, uint32_t wait_ms);

/**
 * @brief Queues a message on `topic`, no channel needed: as sys_mqtt_link_send, plus ERR_MQTT_BAD_ARG for an empty
 * topic, ERR_MQTT_BAD_TOPIC for one with a wildcard, ERR_MQTT_TOPIC_TOO_LONG. Nothing comes in this way: receiving needs a channel.
 */
err_h sys_mqtt_link_publish(const char *topic, const uint8_t *data, uint32_t len, uint8_t flags, uint32_t wait_ms);

/** @brief Sets channel `id`'s publish (`pub`) or subscribe topic, checked as by open; the subscription follows when
 * online. */
MUST_USE err_h sys_mqtt_link_set_topic(uint8_t id, bool pub, const char *topic);

/** @brief Channel `id`'s publish (`pub`) or subscribe topic. */
MUST_USE err_h sys_mqtt_link_get_topic(uint8_t id, bool pub, char *buf, size_t max_len);

/**
 * @brief Reads the latest message received on channel `id` since `*seq` (0 = any message received so far).
 * Copies up to `max_len` bytes into `buf`, writes the copied byte count to `*out_len`, and advances `*seq`
 * to the channel's monotonic message counter. Non-blocking; safe to call from the VM task.
 * @return true when a newer message was copied; false when no channel `id` is open or no new message arrived.
 */
bool sys_mqtt_link_poll_rx(uint8_t id, uint32_t *seq, uint8_t *buf, size_t max_len, size_t *out_len);

#ifdef __cplusplus
}
#endif

#endif /* SYS_MQTT_LINK_H */
