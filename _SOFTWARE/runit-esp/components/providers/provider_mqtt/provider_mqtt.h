#pragma once

#include <stdint.h>

#include "sys_data_provider_driver.h"

/**
 * @file provider_mqtt.h
 * @brief The CREATE config of provider_mqtt (PROVIDER_MQTT.MD) and the frame of its own ops: the only things the driver
 * publishes. Whoever makes an MQTT provider (app/runit) fills the cfg; the driver is reached through the registry,
 * never called.
 */

/** @brief The most bytes of a topic, its NUL included (sys_mqtt_link's). */
#define PROVIDER_MQTT_TOPIC_MAX 64u

//#ref-defines provider_mqtt_flag @alias MQTT provider flags @prefix PROVIDER_MQTT_
#define PROVIDER_MQTT_FRAMED (1u << 0)  //@alias Framed @description Carries framed runIT session packets; else raw bytes

/** @brief The provider's own ops (the PROVIDER router's op 0xFFxx), both read and write, frame provider_mqtt_topic_t. */
#define PROVIDER_MQTT_OP_PUB_TOPIC SYS_DATA_PROVIDER_OWN_OP(0x01u)
#define PROVIDER_MQTT_OP_SUB_TOPIC SYS_DATA_PROVIDER_OWN_OP(0x02u)

/** @brief A topic, 64 B, NUL-ended ("" = none on that side): each of the cfg's two, the frame of the own ops. */
typedef struct __attribute__((packed)) {
  char topic[PROVIDER_MQTT_TOPIC_MAX];
} provider_mqtt_topic_t;

_Static_assert(sizeof(provider_mqtt_topic_t) == PROVIDER_MQTT_TOPIC_MAX, "provider_mqtt_topic_t wire size");

/** @brief CREATE cfg, 130 B: the topic it publishes on and the one it hears (not both ""). */
typedef struct __attribute__((packed)) {
  provider_mqtt_topic_t pub_topic;  /**< What the port takes is published here; "" = nothing out */
  provider_mqtt_topic_t sub_topic;  /**< What comes in here goes out of the port; "" = nothing in */
  uint8_t flags;                    /**< PROVIDER_MQTT_FRAMED, or 0 */
  uint8_t rx_flags;                 /**< CMD_SEND_* of each message out of the port (CMD_SEND_NOWAIT) */
} provider_mqtt_cfg_t;

_Static_assert(sizeof(provider_mqtt_cfg_t) == 130u, "provider_mqtt CREATE cfg");
  