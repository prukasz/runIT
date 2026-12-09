/**
 * @file sys_mqtt_link.h
 * @brief The board's MQTT link (DESIGN.md): Wi-Fi, TCP and the MQTT session kept up by one worker task, the broker,
 * and channels: a pair of topics under a number, what comes in on one handed to its reader, what is sent on one
 * queued and published by the worker. provider_mqtt makes a channel of each MQTT provider. The worker's stack is made
 * by init, the send queues when the link is first online: a board that never starts MQTT holds neither.
 */
#ifndef SYS_MQTT_LINK_H
#define SYS_MQTT_LINK_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "sys_mqtt_client.h"
#include "sys_mqtt_errors.h"
#include "sys_wifi.h"

#ifdef __cplusplus
extern "C" {
#endif

/** @brief The most bytes of a topic, its NUL included. */
#define SYS_MQTT_LINK_TOPIC_MAX 64u

/** @brief The most bytes of the broker's host name or address, its NUL included. */
#define SYS_MQTT_LINK_HOST_MAX 64u

/**
 * @brief A channel's reader, on the worker task: one message in (`data`, `len`), or with `data` NULL the link's
 * state (`len` != 0: online).
 */
typedef void (*sys_mqtt_link_rx_t)(void *ctx, const uint8_t *data, uint32_t len);

/**
 * @brief Starts the link, once: the client's transport and callback, the worker (which connects at once).
 * @return ERR_MQTT_BAD_ARG for a bad argument or a second init, ERR_MQTT_NO_MEM when the worker is not made.
 */
err_h sys_mqtt_link_init(sys_wifi_t *wifi, sys_mqtt_client_t *mqtt, const char *broker_host, uint16_t broker_port);

/** @brief The transport the client is made with: sys_wifi's socket. */
const sys_mqtt_transport_ops_t *sys_mqtt_link_transport_ops(void);

/** @brief The broker the next connect goes to. */
MUST_USE err_h sys_mqtt_link_set_broker(const char *broker_host, uint16_t broker_port);

/** @brief The broker's host and port. */
MUST_USE err_h sys_mqtt_link_get_broker(char *host_buf, size_t max_len, uint16_t *out_port);

/** @brief Connects (Wi-Fi, TCP, MQTT) and reconnects after a loss. */
MUST_USE err_h sys_mqtt_link_connect(void);

/** @brief Ends the session, closes the socket and stops reconnecting. */
MUST_USE err_h sys_mqtt_link_disconnect(void);

/** @brief The link's client, NULL before init. */
sys_mqtt_client_t *sys_mqtt_link_client(void);

/** @brief Whether the MQTT session is up. */
bool sys_mqtt_link_is_online(void);

/**
 * @brief Opens channel `id`: `pub` the topic it publishes on, `sub` the one it hears ("" = none; not both). A topic
 * ending in "/+" holds one level: a filter on the way in, on the way out the level of the last message in.
 * @return ERR_MQTT_BAD_ARG, ERR_MQTT_TOPIC_TOO_LONG, ERR_MQTT_PROVIDER_EXISTS, ERR_MQTT_PROVIDER_FULL, or the
 *         subscribe's error when online.
 */
err_h sys_mqtt_link_open(uint8_t id, const char *pub, const char *sub, sys_mqtt_link_rx_t rx, void *ctx);

/** @brief Closes channel `id`: its reader is not called again. */
void sys_mqtt_link_close(uint8_t id);

/**
 * @brief Queues a message on channel `id`'s publish topic (CMD_SEND_URGENT: before the others). No room: it waits up to
 * `wait_ms` (CMD_SEND_NOWAIT: not at all), then ERR_BUSY. Before the link is first online: ERR_MQTT_NOT_CONNECTED.
 */
err_h sys_mqtt_link_send(uint8_t id, const uint8_t *data, uint32_t len, uint8_t flags, uint32_t wait_ms);

/** @brief Sets channel `id`'s publish (`pub`) or subscribe topic; the subscription follows when online. */
MUST_USE err_h sys_mqtt_link_set_topic(uint8_t id, bool pub, const char *topic);

/** @brief Channel `id`'s publish (`pub`) or subscribe topic. */
MUST_USE err_h sys_mqtt_link_get_topic(uint8_t id, bool pub, char *buf, size_t max_len);

#ifdef __cplusplus
}
#endif

#endif /* SYS_MQTT_LINK_H */
