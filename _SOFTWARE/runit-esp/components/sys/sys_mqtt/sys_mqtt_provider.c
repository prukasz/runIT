/**
 * @file sys_mqtt_provider.c
 * @brief Implementacja mediatora MQTT i sterownika dostawców danych sys_data_provider.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "freertos/FreeRTOS.h"
#include "board_id.h"
#include "board_time.h"
#include "cmd.h"
#include "data_matrix.h"
#include "freertos/ringbuf.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#include "kconfig/sys_mqtt.h"
#include "sys_data_provider_driver.h"
#include "sys_mqtt_provider.h"

#define MQTT_WORKER_STACK_SIZE     ((uint32_t)CONFIG_SYS_MQTT_WORKER_STACK_SIZE)
#define MQTT_WORKER_TASK_PRIO      ((UBaseType_t)CONFIG_SYS_MQTT_WORKER_TASK_PRIO)
#define MQTT_TX_WAIT_MS            100u
#define MQTT_RECONNECT_BACKOFF_MS  ((uint32_t)CONFIG_SYS_MQTT_RECONNECT_BACKOFF_MS)
#define MQTT_WORKER_NOTIFY_WAIT_MS 10u

typedef enum {
    SYS_MQTT_PROV_STATE_OFFLINE = 0,
    SYS_MQTT_PROV_STATE_CONNECTING_WIFI,
    SYS_MQTT_PROV_STATE_CONNECTING_TCP,
    SYS_MQTT_PROV_STATE_CONNECTING_MQTT,
    SYS_MQTT_PROV_STATE_ONLINE,
    SYS_MQTT_PROV_STATE_RECONNECTING
} sys_mqtt_prov_conn_state_t;

typedef struct {
    sys_mqtt_prov_conn_state_t state;
    uint64_t reconnect_ready_ms;
} sys_mqtt_prov_fsm_t;

typedef struct {
    sys_data_provider_t base;
    uint8_t slot;
    uint8_t rx_flags;
} sys_mqtt_prov_inst_t;

/* A topic ending in "/+" holds one level a peer picks: a filter on the way in, and on the way out the level of the last
 * message the provider received (a session's id), so each reply goes to the one it answers. */
#define MQTT_PEER_MAX 24u

typedef struct {
    char pub_topic[SYS_MQTT_PROVIDER_TOPIC_MAX];
    char sub_topic[SYS_MQTT_PROVIDER_TOPIC_MAX];
    char peer[MQTT_PEER_MAX]; /* the level a "/+" topic has taken from the last message in; "" until one comes */
    bool in_use;
} sys_mqtt_provider_driver_t;

typedef struct {
    sys_wifi_t *wifi;
    sys_mqtt_client_t *mqtt;
    char broker_host[SYS_MQTT_PROVIDER_HOST_MAX];
    uint16_t broker_port;
    sys_data_provider_t *providers[CONFIG_SYS_MQTT_PROVIDERS_MAX];
    sys_mqtt_provider_driver_t drivers[CONFIG_SYS_MQTT_PROVIDERS_MAX];
    RingbufHandle_t tx_rb;
    RingbufHandle_t urgent_rb;
    SemaphoreHandle_t mutex;
    TaskHandle_t worker_task;
    bool is_online;
    bool connect_enabled;
    bool initialized;
} sys_mqtt_provider_manager_t;

static sys_mqtt_provider_manager_t s_mgr;
static sys_mqtt_prov_fsm_t s_fsm;

static int transport_send_adapter(void *ctx, const uint8_t *data, size_t len)
{
    return sys_wifi_send((sys_wifi_t *)ctx, data, len);
}

static int transport_receive_adapter(void *ctx, uint8_t *buf, size_t max_len)
{
    return sys_wifi_receive((sys_wifi_t *)ctx, buf, max_len);
}

static const sys_mqtt_transport_ops_t s_transport_ops = {
    .send = transport_send_adapter,
    .receive = transport_receive_adapter,
};

static void mqtt_worker_task(void *arg)
{
    (void)arg;
    while (s_mgr.initialized) {
        sys_mqtt_provider_step();
        (void)ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(MQTT_WORKER_NOTIFY_WAIT_MS));
    }
    vTaskDelete(NULL); /* a FreeRTOS task never returns */
}

static void sys_mqtt_provider_driver_destroy(sys_data_provider_t *self)
{
    if (self == NULL) {
        return;
    }

    const sys_mqtt_prov_inst_t *inst = (const sys_mqtt_prov_inst_t *)self;
    if (inst->slot >= CONFIG_SYS_MQTT_PROVIDERS_MAX) {
        return;
    }

    sys_mqtt_provider_driver_t *drv = &s_mgr.drivers[inst->slot];
    char sub_topic_copy[SYS_MQTT_PROVIDER_TOPIC_MAX];
    bool should_unsub = false;

    if (s_mgr.mutex != NULL) {
        xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
    }

    if (drv->sub_topic[0] != '\0' && s_mgr.is_online && s_mgr.mqtt != NULL) {
        memcpy(sub_topic_copy, drv->sub_topic, sizeof(sub_topic_copy));
        should_unsub = true;
    }
    memset(drv, 0, sizeof(*drv));
    s_mgr.providers[inst->slot] = NULL;

    if (s_mgr.mutex != NULL) {
        xSemaphoreGive(s_mgr.mutex);
    }

    if (should_unsub) {
        err_h err = sys_mqtt_client_unsubscribe(s_mgr.mqtt, sub_topic_copy, NULL);
        if (err != NULL) {
            err_free(err);
        }
    }
}

static void cleanup_partial_init(void)
{
    if (s_mgr.worker_task != NULL) {
        vTaskDelete(s_mgr.worker_task);
    }
    if (s_mgr.urgent_rb != NULL) {
        vRingbufferDelete(s_mgr.urgent_rb);
    }
    if (s_mgr.tx_rb != NULL) {
        vRingbufferDelete(s_mgr.tx_rb);
    }
    if (s_mgr.mutex != NULL) {
        vSemaphoreDelete(s_mgr.mutex);
    }
    memset(&s_mgr, 0, sizeof(s_mgr));
    memset(&s_fsm, 0, sizeof(s_fsm));
}

static err_h validate_init_args(const sys_wifi_t *wifi, const sys_mqtt_client_t *mqtt,
                                const char *broker_host, uint16_t broker_port, size_t *out_host_len)
{
    if (wifi == NULL || mqtt == NULL || broker_host == NULL || broker_port == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t host_len = strlen(broker_host);
    if (host_len == 0u || host_len >= SYS_MQTT_PROVIDER_HOST_MAX) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    *out_host_len = host_len;
    return NULL;
}

static err_h create_rtos_resources(void)
{
    s_mgr.mutex = xSemaphoreCreateMutex();
    if (s_mgr.mutex == NULL) {
        return ERR_NEW(ERR_MQTT_NO_MEM);
    }

    s_mgr.tx_rb = xRingbufferCreate(CONFIG_SYS_MQTT_TX_RB_SIZE, RINGBUF_TYPE_NOSPLIT);
    if (s_mgr.tx_rb == NULL) {
        return ERR_NEW(ERR_MQTT_NO_MEM);
    }

    s_mgr.urgent_rb = xRingbufferCreate(CONFIG_SYS_MQTT_URGENT_RB_SIZE, RINGBUF_TYPE_NOSPLIT);
    if (s_mgr.urgent_rb == NULL) {
        return ERR_NEW(ERR_MQTT_NO_MEM);
    }

    return NULL;
}

static err_h register_mqtt_hooks(void)
{
    err_h err = sys_mqtt_client_set_transport(s_mgr.mqtt, &s_transport_ops, s_mgr.wifi);
    if (err != NULL) {
        return err;
    }
    err = sys_mqtt_client_set_message_callback(s_mgr.mqtt, sys_mqtt_provider_on_message, &s_mgr);
    if (err != NULL) {
        return err;
    }
    err = sys_mqtt_client_set_subscribe_callback(s_mgr.mqtt, sys_mqtt_provider_on_subscribe);
    if (err != NULL) {
        return err;
    }
    err = sys_mqtt_client_set_publish_callback(s_mgr.mqtt, sys_mqtt_provider_on_publish);
    if (err != NULL) {
        return err;
    }
    return sys_mqtt_client_set_unsubscribe_callback(s_mgr.mqtt, sys_mqtt_provider_on_unsubscribe);
}

static err_h validate_create_topics(const char *pub_topic, const char *sub_topic,
                                    size_t *out_pub_len, size_t *out_sub_len)
{
    if (pub_topic == NULL || sub_topic == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t pub_len = strlen(pub_topic);
    size_t sub_len = strlen(sub_topic);
    if (pub_len == 0u && sub_len == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    if (pub_len >= SYS_MQTT_PROVIDER_TOPIC_MAX) {
        return ERR_NEW(ERR_MQTT_TOPIC_TOO_LONG, .len = (uint16_t)pub_len,
                       .max_len = (uint16_t)(SYS_MQTT_PROVIDER_TOPIC_MAX - 1u));
    }
    if (sub_len >= SYS_MQTT_PROVIDER_TOPIC_MAX) {
        return ERR_NEW(ERR_MQTT_TOPIC_TOO_LONG, .len = (uint16_t)sub_len,
                       .max_len = (uint16_t)(SYS_MQTT_PROVIDER_TOPIC_MAX - 1u));
    }

    *out_pub_len = pub_len;
    *out_sub_len = sub_len;
    return NULL;
}

static err_h find_free_slot_locked(uint8_t id, size_t *out_slot)
{
    size_t free_slot = CONFIG_SYS_MQTT_PROVIDERS_MAX;
    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        if (s_mgr.drivers[i].in_use) {
            if (s_mgr.providers[i] != NULL && (uint8_t)s_mgr.providers[i]->port.id == id) {
                return ERR_NEW(ERR_MQTT_PROVIDER_EXISTS, .id = id);
            }
        } else if (free_slot == CONFIG_SYS_MQTT_PROVIDERS_MAX) {
            free_slot = i;
        }
    }

    if (free_slot == CONFIG_SYS_MQTT_PROVIDERS_MAX) {
        return ERR_NEW(ERR_MQTT_PROVIDER_FULL, .count = (uint8_t)CONFIG_SYS_MQTT_PROVIDERS_MAX);
    }

    *out_slot = free_slot;
    return NULL;
}

static void fill_slot_locked(size_t slot, sys_data_provider_t *prov, const sys_mqtt_provider_cfg_t *cfg)
{
    sys_mqtt_provider_driver_t *drv = &s_mgr.drivers[slot];
    sys_mqtt_prov_inst_t *inst = (sys_mqtt_prov_inst_t *)prov;
    size_t pub_len = strlen(cfg->pub_topic);
    size_t sub_len = strlen(cfg->sub_topic);

    memset(drv, 0, sizeof(*drv));
    memcpy(drv->pub_topic, cfg->pub_topic, pub_len + 1u);
    memcpy(drv->sub_topic, cfg->sub_topic, sub_len + 1u);
    drv->in_use = true;

    inst->slot = (uint8_t)slot;
    inst->rx_flags = cfg->rx_flags;
    s_mgr.providers[slot] = prov;
    uint8_t state_bits = (uint8_t)(((cfg->flags & PROVIDER_MQTT_FRAMED) != 0u ? SYS_DATA_PROVIDER_STATE_FRAMED : 0u) |
                                   (s_mgr.is_online ? SYS_DATA_PROVIDER_STATE_UP : 0u));
    (void)__atomic_fetch_or(&prov->state, state_bits, __ATOMIC_RELAXED);
}

static err_h sys_mqtt_provider_driver_create(sys_data_provider_t *prov, const void *cfg_in)
{
    if (!s_mgr.initialized || s_mgr.mutex == NULL || prov == NULL || cfg_in == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    const sys_mqtt_provider_cfg_t *cfg = (const sys_mqtt_provider_cfg_t *)cfg_in;
    if ((cfg->flags & (uint8_t)~PROVIDER_MQTT_FRAMED) != 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    if (memchr(cfg->pub_topic, '\0', sizeof(cfg->pub_topic)) == NULL ||
        memchr(cfg->sub_topic, '\0', sizeof(cfg->sub_topic)) == NULL) {
        return ERR_NEW(ERR_MQTT_TOPIC_TOO_LONG, .len = (uint16_t)SYS_MQTT_PROVIDER_TOPIC_MAX,
                       .max_len = (uint16_t)(SYS_MQTT_PROVIDER_TOPIC_MAX - 1u));
    }

    size_t pub_len = 0u;
    size_t sub_len = 0u;
    err_h err = validate_create_topics(cfg->pub_topic, cfg->sub_topic, &pub_len, &sub_len);
    if (err != NULL) {
        return err;
    }

    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);

    size_t slot = 0u;
    err = find_free_slot_locked((uint8_t)prov->port.id, &slot);
    if (err != NULL) {
        xSemaphoreGive(s_mgr.mutex);
        return err;
    }

    fill_slot_locked(slot, prov, cfg);
    bool should_sub = (sub_len > 0u) && s_mgr.is_online;
    xSemaphoreGive(s_mgr.mutex);

    if (should_sub) {
        err = sys_mqtt_client_subscribe(s_mgr.mqtt, cfg->sub_topic, sys_mqtt_provider_on_message,
                                        &s_mgr, NULL);
        if (err != NULL) {
            xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
            memset(&s_mgr.drivers[slot], 0, sizeof(s_mgr.drivers[slot]));
            s_mgr.providers[slot] = NULL;
            xSemaphoreGive(s_mgr.mutex);
            return err;
        }
    }

    return NULL;
}

static void sys_mqtt_provider_driver_in(data_matrix_port_t *self, data_matrix_port_id_t from,
                                        uint8_t flags, const uint8_t *data, uint32_t len)
{
    (void)from;
    sys_mqtt_prov_inst_t *inst = SYS_DATA_PROVIDER_OF(self, sys_mqtt_prov_inst_t);
    err_free(sys_mqtt_tx_f(&inst->base, data, len, flags));
}

static err_h op_pub_topic_read(void *ctx, cmd_in_t in, cmd_out_t *out)
{
    (void)in;
    const sys_data_provider_t *prov = (const sys_data_provider_t *)ctx;
    sys_mqtt_topic_t res;
    memset(&res, 0, sizeof(res));
    ERR_TRY(sys_mqtt_provider_get_topic_pub((uint8_t)prov->port.id, res.topic, sizeof(res.topic)));
    return cmd_reply(out, &res, sizeof(res));
}

static err_h op_pub_topic_write(void *ctx, cmd_in_t in, cmd_out_t *out)
{
    (void)out;
    ERR_CHECK(in.len == sizeof(sys_mqtt_topic_t) && in.data != NULL, ERR_CMD_BAD_LEN,
              .got = (uint16_t)in.len, .need = (uint16_t)sizeof(sys_mqtt_topic_t));
    const sys_mqtt_topic_t *args = (const sys_mqtt_topic_t *)in.data;
    ERR_CHECK(memchr(args->topic, '\0', sizeof(args->topic)) != NULL, ERR_MQTT_TOPIC_TOO_LONG,
              .len = (uint16_t)SYS_MQTT_PROVIDER_TOPIC_MAX,
              .max_len = (uint16_t)(SYS_MQTT_PROVIDER_TOPIC_MAX - 1u));
    const sys_data_provider_t *prov = (const sys_data_provider_t *)ctx;
    return sys_mqtt_provider_change_topic_pub((uint8_t)prov->port.id, args->topic);
}

static err_h op_sub_topic_read(void *ctx, cmd_in_t in, cmd_out_t *out)
{
    (void)in;
    const sys_data_provider_t *prov = (const sys_data_provider_t *)ctx;
    sys_mqtt_topic_t res;
    memset(&res, 0, sizeof(res));
    ERR_TRY(sys_mqtt_provider_get_topic_sub((uint8_t)prov->port.id, res.topic, sizeof(res.topic)));
    return cmd_reply(out, &res, sizeof(res));
}

static err_h op_sub_topic_write(void *ctx, cmd_in_t in, cmd_out_t *out)
{
    (void)out;
    ERR_CHECK(in.len == sizeof(sys_mqtt_topic_t) && in.data != NULL, ERR_CMD_BAD_LEN,
              .got = (uint16_t)in.len, .need = (uint16_t)sizeof(sys_mqtt_topic_t));
    const sys_mqtt_topic_t *args = (const sys_mqtt_topic_t *)in.data;
    ERR_CHECK(memchr(args->topic, '\0', sizeof(args->topic)) != NULL, ERR_MQTT_TOPIC_TOO_LONG,
              .len = (uint16_t)SYS_MQTT_PROVIDER_TOPIC_MAX,
              .max_len = (uint16_t)(SYS_MQTT_PROVIDER_TOPIC_MAX - 1u));
    const sys_data_provider_t *prov = (const sys_data_provider_t *)ctx;
    return sys_mqtt_provider_change_topic_sub((uint8_t)prov->port.id, args->topic);
}

static const sys_data_provider_op_t k_mqtt_prov_ops[] = {
    {.op = MQTT_PROV_OP_PUB_TOPIC, .read = op_pub_topic_read, .write = op_pub_topic_write},
    {.op = MQTT_PROV_OP_SUB_TOPIC, .read = op_sub_topic_read, .write = op_sub_topic_write},
};

SYS_DATA_PROVIDER_TYPE_DEFINE(SYS_DATA_PROVIDER_TYPE_MQTT, sys_mqtt_provider_cfg_t,
                              sys_mqtt_prov_inst_t, sys_mqtt_provider_driver_create,
                              sys_mqtt_provider_driver_destroy, sys_mqtt_provider_driver_in,
                              k_mqtt_prov_ops, ARRAY_LEN(k_mqtt_prov_ops))

static err_h validate_tx_args(const sys_data_provider_t *self, const uint8_t *data, uint32_t len)
{
    if (!s_mgr.initialized || s_mgr.tx_rb == NULL || s_mgr.urgent_rb == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    if (self == NULL || data == NULL || len == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    if (len > SYS_MQTT_MAX_MSG_SIZE) {
        return ERR_NEW(ERR_MQTT_BUFFER_FULL, .needed_len = len,
                       .buffer_len = SYS_MQTT_MAX_MSG_SIZE);
    }
    return NULL;
}

static bool topic_is_wild(const char *topic)
{
    size_t len = strlen(topic);
    return len >= 2u && topic[len - 2u] == '/' && topic[len - 1u] == '+';
}

/* The level `topic` has where `filter` ("a/b/+") has its "+", or NULL when it is not a topic of that filter. */
static const char *wild_level(const char *filter, const char *topic)
{
    size_t head = strlen(filter) - 1u;
    if (strncmp(filter, topic, head) != 0) {
        return NULL;
    }
    const char *level = &topic[head];
    return (level[0] != '\0' && strchr(level, '/') == NULL && strlen(level) < MQTT_PEER_MAX) ? level : NULL;
}

static sys_data_provider_t *find_provider_by_sub_topic(const char *topic, uint8_t *out_rx_flags,
                                                       bool *out_same_topic)
{
    sys_data_provider_t *target = NULL;
    if (out_same_topic != NULL) {
        *out_same_topic = false;
    }
    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        sys_mqtt_provider_driver_t *drv = &s_mgr.drivers[i];
        if (!drv->in_use || s_mgr.providers[i] == NULL || drv->sub_topic[0] == '\0') {
            continue;
        }
        const char *level = topic_is_wild(drv->sub_topic) ? wild_level(drv->sub_topic, topic) : NULL;
        if (level != NULL || strcmp(drv->sub_topic, topic) == 0) {
            if (level != NULL) {
                strcpy(drv->peer, level);
            }
            target = s_mgr.providers[i];
            if (out_rx_flags != NULL) {
                *out_rx_flags = ((const sys_mqtt_prov_inst_t *)target)->rx_flags;
            }
            if (out_same_topic != NULL) {
                *out_same_topic =
                    (strcmp(s_mgr.drivers[i].pub_topic, s_mgr.drivers[i].sub_topic) == 0);
            }
            break;
        }
    }
    xSemaphoreGive(s_mgr.mutex);
    return target;
}

static void enter_reconnecting(err_h err)
{
    if (err != NULL) {
        err_report(err);
    }
    sys_mqtt_provider_set_connection_state(false);

    err_h close_err = sys_wifi_socket_close(s_mgr.wifi);
    if (close_err != NULL) {
        err_free(close_err);
    }

    s_fsm.state = SYS_MQTT_PROV_STATE_RECONNECTING;
    s_fsm.reconnect_ready_ms = board_time_uptime_ms() + MQTT_RECONNECT_BACKOFF_MS;
}

static size_t find_slot_by_id_locked(uint8_t id)
{
    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        if (s_mgr.drivers[i].in_use && s_mgr.providers[i] != NULL &&
            (uint8_t)s_mgr.providers[i]->port.id == id) {
            return i;
        }
    }
    return CONFIG_SYS_MQTT_PROVIDERS_MAX;
}

static err_h validate_topic_change_arg(const char *topic, size_t *out_len)
{
    if (!s_mgr.initialized || s_mgr.mutex == NULL || topic == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t len = strlen(topic);
    if (len >= SYS_MQTT_PROVIDER_TOPIC_MAX) {
        return ERR_NEW(ERR_MQTT_TOPIC_TOO_LONG, .len = (uint16_t)len,
                       .max_len = (uint16_t)(SYS_MQTT_PROVIDER_TOPIC_MAX - 1u));
    }

    *out_len = len;
    return NULL;
}

static err_h sync_sub_topic_online(const char *old_sub, const char *new_sub)
{
    if (old_sub[0] != '\0') {
        err_h err = sys_mqtt_client_unsubscribe(s_mgr.mqtt, old_sub, NULL);
        if (err != NULL) {
            return err;
        }
    }
    if (new_sub[0] != '\0') {
        return sys_mqtt_client_subscribe(s_mgr.mqtt, new_sub, sys_mqtt_provider_on_message, &s_mgr,
                                         NULL);
    }
    return NULL;
}

static err_h get_topic_field(uint8_t id, bool is_pub, char *buf, size_t max_len)
{
    if (!s_mgr.initialized || s_mgr.mutex == NULL || buf == NULL || max_len == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);

    size_t slot = find_slot_by_id_locked(id);
    if (slot == CONFIG_SYS_MQTT_PROVIDERS_MAX) {
        xSemaphoreGive(s_mgr.mutex);
        return ERR_NEW(ERR_PROV_NOT_FOUND, .provider = id);
    }

    const char *src = is_pub ? s_mgr.drivers[slot].pub_topic : s_mgr.drivers[slot].sub_topic;
    size_t needed = strlen(src) + 1u;
    if (needed > max_len) {
        xSemaphoreGive(s_mgr.mutex);
        return ERR_NEW(ERR_MQTT_BUFFER_FULL, .needed_len = (uint32_t)needed,
                       .buffer_len = (uint32_t)max_len);
    }

    memcpy(buf, src, needed);
    xSemaphoreGive(s_mgr.mutex);
    return NULL;
}

static bool lookup_pub_topic(uint8_t provider_id, char *out_topic, size_t out_sz)
{
    bool found = false;
    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
    size_t slot = find_slot_by_id_locked(provider_id);
    if (slot < CONFIG_SYS_MQTT_PROVIDERS_MAX && s_mgr.drivers[slot].pub_topic[0] != '\0') {
        const sys_mqtt_provider_driver_t *drv = &s_mgr.drivers[slot];
        if (!topic_is_wild(drv->pub_topic)) {
            memcpy(out_topic, drv->pub_topic, out_sz);
            found = true;
        } else if (drv->peer[0] != '\0') {
            /* "a/b/+" with the level of the last message in. */
            size_t head = strlen(drv->pub_topic) - 1u;
            if (head + strlen(drv->peer) < out_sz) {
                memcpy(out_topic, drv->pub_topic, head);
                strcpy(&out_topic[head], drv->peer);
                found = true;
            }
        }
    }
    xSemaphoreGive(s_mgr.mutex);
    return found;
}

static err_h drain_ringbuf(RingbufHandle_t rb)
{
    size_t item_len = 0u;
    void *item = xRingbufferReceive(rb, &item_len, 0u);
    while (item != NULL) {
        const uint8_t *raw = (const uint8_t *)item;
        err_h pub_err = NULL;

        if (item_len > 1u) {
            char pub_topic[SYS_MQTT_PROVIDER_TOPIC_MAX];
            if (lookup_pub_topic(raw[0], pub_topic, sizeof(pub_topic))) {
                pub_err = sys_mqtt_client_publish(s_mgr.mqtt, pub_topic, &raw[1], item_len - 1u);
            }
        }

        vRingbufferReturnItem(rb, item);
        if (pub_err != NULL) {
            return pub_err;
        }
        item = xRingbufferReceive(rb, &item_len, 0u);
    }
    return NULL;
}

static err_h subscribe_all_active(void)
{
    char topics[CONFIG_SYS_MQTT_PROVIDERS_MAX][SYS_MQTT_PROVIDER_TOPIC_MAX];
    size_t count = 0u;

    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        if (s_mgr.drivers[i].in_use && s_mgr.drivers[i].sub_topic[0] != '\0') {
            memcpy(topics[count], s_mgr.drivers[i].sub_topic, sizeof(topics[count]));
            count++;
        }
    }
    xSemaphoreGive(s_mgr.mutex);

    for (size_t i = 0u; i < count; i++) {
        err_h err = sys_mqtt_client_subscribe(s_mgr.mqtt, topics[i], sys_mqtt_provider_on_message,
                                              &s_mgr, NULL);
        if (err != NULL) {
            return err;
        }
    }
    return NULL;
}

static void step_offline(void)
{
    if (!s_mgr.connect_enabled) {
        return;
    }

    char ssid[SYS_WIFI_SSID_MAX];
    err_h ssid_err = sys_wifi_get_ssid(s_mgr.wifi, ssid, sizeof(ssid));
    if (ssid_err != NULL) {
        err_free(ssid_err);
        return;
    }

    err_h err = sys_wifi_connect(s_mgr.wifi);
    if (err != NULL) {
        enter_reconnecting(err);
    } else {
        s_fsm.state = SYS_MQTT_PROV_STATE_CONNECTING_WIFI;
    }
}

static void step_connecting_wifi(void)
{
    if (sys_wifi_is_ip_acquired(s_mgr.wifi)) {
        s_fsm.state = SYS_MQTT_PROV_STATE_CONNECTING_TCP;
    }
}

static void step_connecting_tcp(void)
{
    char host[SYS_MQTT_PROVIDER_HOST_MAX];
    uint16_t port = 0u;
    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
    memcpy(host, s_mgr.broker_host, sizeof(host));
    port = s_mgr.broker_port;
    xSemaphoreGive(s_mgr.mutex);

    /* The client's id is the board's name, as it is now. */
    char name[BOARD_NAME_SIZE];
    board_name(name);
    err_h err = sys_mqtt_client_set_client_id(s_mgr.mqtt, name);
    if (err == NULL) {
        err = sys_wifi_socket_open(s_mgr.wifi, host, port);
    }
    if (err == NULL) {
        err = sys_mqtt_client_connect(s_mgr.mqtt);
    }
    if (err != NULL) {
        enter_reconnecting(err);
    } else {
        s_fsm.state = SYS_MQTT_PROV_STATE_CONNECTING_MQTT;
    }
}

static void step_connecting_mqtt(void)
{
    err_h err = sys_mqtt_client_yield(s_mgr.mqtt);
    if (err != NULL) {
        enter_reconnecting(err);
        return;
    }
    if (sys_mqtt_client_is_connected(s_mgr.mqtt)) {
        err = subscribe_all_active();
        if (err != NULL) {
            enter_reconnecting(err);
            return;
        }
        s_fsm.state = SYS_MQTT_PROV_STATE_ONLINE;
        sys_mqtt_provider_set_connection_state(true);
    }
}

static void step_online(void)
{
    if (!s_mgr.connect_enabled) {
        err_h err = sys_mqtt_client_disconnect(s_mgr.mqtt);
        if (err != NULL) {
            err_free(err);
        }
        sys_mqtt_provider_set_connection_state(false);
        err = sys_wifi_socket_close(s_mgr.wifi);
        if (err != NULL) {
            err_free(err);
        }
        s_fsm.state = SYS_MQTT_PROV_STATE_OFFLINE;
        return;
    }

    if (!sys_wifi_is_connected(s_mgr.wifi) || !sys_wifi_is_ip_acquired(s_mgr.wifi)) {
        enter_reconnecting(NULL);
        return;
    }

    err_h err = drain_ringbuf(s_mgr.urgent_rb);
    if (err == NULL) {
        err = drain_ringbuf(s_mgr.tx_rb);
    }
    if (err == NULL) {
        err = sys_mqtt_client_yield(s_mgr.mqtt);
    }
    if (err != NULL) {
        enter_reconnecting(err);
    }
}

static void step_reconnecting(void)
{
    if (!s_mgr.connect_enabled) {
        s_fsm.state = SYS_MQTT_PROV_STATE_OFFLINE;
        return;
    }
    if (board_time_uptime_ms() >= s_fsm.reconnect_ready_ms) {
        s_fsm.state = SYS_MQTT_PROV_STATE_OFFLINE;
    }
}

err_h sys_mqtt_provider_init(sys_wifi_t *wifi, sys_mqtt_client_t *mqtt, const char *broker_host,
                             uint16_t broker_port)
{
    size_t host_len = 0u;
    err_h err = validate_init_args(wifi, mqtt, broker_host, broker_port, &host_len);
    if (err != NULL) {
        return err;
    }

    memset(&s_mgr, 0, sizeof(s_mgr));
    memset(&s_fsm, 0, sizeof(s_fsm));
    s_mgr.wifi = wifi;
    s_mgr.mqtt = mqtt;
    memcpy(s_mgr.broker_host, broker_host, host_len + 1u);
    s_mgr.broker_port = broker_port;
    s_mgr.connect_enabled = true;

    err = create_rtos_resources();
    if (err == NULL) {
        err = register_mqtt_hooks();
    }
    if (err != NULL) {
        cleanup_partial_init();
        return err;
    }

    /* Set before the worker exists: it loops while this holds and may run before xTaskCreate returns. */
    s_mgr.initialized = true;
    BaseType_t task_ok = xTaskCreate(mqtt_worker_task, "mqtt_worker", MQTT_WORKER_STACK_SIZE, NULL,
                                     MQTT_WORKER_TASK_PRIO, &s_mgr.worker_task);
    if (task_ok != pdPASS) {
        cleanup_partial_init();
        return ERR_NEW(ERR_MQTT_NO_MEM);
    }
    return NULL;
}

err_h sys_mqtt_provider_deinit(void)
{
    if (!s_mgr.initialized) {
        return NULL;
    }

    if (s_mgr.worker_task != NULL) {
        vTaskDelete(s_mgr.worker_task);
        s_mgr.worker_task = NULL;
    }

    s_mgr.is_online = false;

    if (s_mgr.mqtt != NULL) {
        err_h err = sys_mqtt_client_disconnect(s_mgr.mqtt);
        if (err != NULL) {
            err_free(err);
        }
    }

    if (s_mgr.wifi != NULL) {
        err_h err = sys_wifi_socket_close(s_mgr.wifi);
        if (err != NULL) {
            err_free(err);
        }
    }

    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        if (s_mgr.drivers[i].in_use && s_mgr.providers[i] != NULL) {
            err_h err = sys_data_provider_remove_runtime((uint8_t)s_mgr.providers[i]->port.id);
            if (err != NULL) {
                err_free(err);
            }
        }
    }

    cleanup_partial_init();
    return NULL;
}

const sys_mqtt_transport_ops_t *sys_mqtt_provider_get_transport_ops(void)
{
    return &s_transport_ops;
}

err_h sys_mqtt_provider_set_broker(const char *broker_host, uint16_t broker_port)
{
    if (!s_mgr.initialized || s_mgr.mutex == NULL || broker_host == NULL || broker_port == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t host_len = strlen(broker_host);
    if (host_len == 0u || host_len >= SYS_MQTT_PROVIDER_HOST_MAX) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
    memset(s_mgr.broker_host, 0, sizeof(s_mgr.broker_host));
    memcpy(s_mgr.broker_host, broker_host, host_len + 1u);
    s_mgr.broker_port = broker_port;
    xSemaphoreGive(s_mgr.mutex);
    return NULL;
}

err_h sys_mqtt_provider_get_broker(char *host_buf, size_t max_len, uint16_t *out_port)
{
    if (!s_mgr.initialized || s_mgr.mutex == NULL || host_buf == NULL || max_len == 0u ||
        out_port == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
    size_t needed = strlen(s_mgr.broker_host) + 1u;
    if (needed > max_len) {
        xSemaphoreGive(s_mgr.mutex);
        return ERR_NEW(ERR_MQTT_BUFFER_FULL, .needed_len = (uint32_t)needed,
                       .buffer_len = (uint32_t)max_len);
    }
    memcpy(host_buf, s_mgr.broker_host, needed);
    *out_port = s_mgr.broker_port;
    xSemaphoreGive(s_mgr.mutex);
    return NULL;
}

err_h sys_mqtt_provider_connect(void)
{
    if (!s_mgr.initialized) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    s_mgr.connect_enabled = true;
    s_fsm.reconnect_ready_ms = 0u;
    if (s_mgr.worker_task != NULL) {
        xTaskNotifyGive(s_mgr.worker_task);
    }
    return NULL;
}

err_h sys_mqtt_provider_disconnect(void)
{
    if (!s_mgr.initialized) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    s_mgr.connect_enabled = false;
    if (s_mgr.worker_task != NULL) {
        xTaskNotifyGive(s_mgr.worker_task);
    }
    return NULL;
}

sys_mqtt_client_t *sys_mqtt_provider_get_client(void)
{
    return s_mgr.initialized ? s_mgr.mqtt : NULL;
}

err_h sys_mqtt_provider_create(const char *pub_topic, const char *sub_topic, uint8_t id)
{
    if (!s_mgr.initialized || s_mgr.mutex == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t pub_len = 0u;
    size_t sub_len = 0u;
    err_h err = validate_create_topics(pub_topic, sub_topic, &pub_len, &sub_len);
    if (err != NULL) {
        return err;
    }

    sys_mqtt_provider_cfg_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    memcpy(cfg.pub_topic, pub_topic, pub_len + 1u);
    memcpy(cfg.sub_topic, sub_topic, sub_len + 1u);
    cfg.flags = PROVIDER_MQTT_FRAMED;
    cfg.rx_flags = CMD_SEND_NOWAIT;

    return sys_data_provider_create_runtime(id, SYS_DATA_PROVIDER_TYPE_MQTT, &cfg, sizeof(cfg));
}

err_h sys_mqtt_provider_destroy(uint8_t id)
{
    return sys_data_provider_remove_runtime(id);
}

void sys_mqtt_provider_set_connection_state(bool online)
{
    if (!s_mgr.initialized || s_mgr.mutex == NULL) {
        return;
    }

    sys_data_provider_t *active[CONFIG_SYS_MQTT_PROVIDERS_MAX];
    size_t count = 0u;

    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);
    s_mgr.is_online = online;
    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        if (s_mgr.drivers[i].in_use && s_mgr.providers[i] != NULL) {
            active[count++] = s_mgr.providers[i];
        }
    }
    xSemaphoreGive(s_mgr.mutex);

    for (size_t i = 0u; i < count; i++) {
        sys_data_provider_set_up(active[i], online);
    }
}

bool sys_mqtt_provider_is_online(void)
{
    return s_mgr.initialized && s_mgr.is_online;
}

/* cppcheck-suppress constParameterCallback */
err_h sys_mqtt_tx_f(sys_data_provider_t *self, const uint8_t *data, uint32_t len, uint8_t flags)
{
    err_h err = validate_tx_args(self, data, len);
    if (err != NULL) {
        return err;
    }

    const sys_mqtt_prov_inst_t *inst = (const sys_mqtt_prov_inst_t *)self;
    if (inst->slot >= CONFIG_SYS_MQTT_PROVIDERS_MAX || !s_mgr.drivers[inst->slot].in_use) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    const sys_mqtt_provider_driver_t *drv = &s_mgr.drivers[inst->slot];
    if (drv->pub_topic[0] == '\0') {
        return NULL;
    }

    RingbufHandle_t rb =
        ((flags & CMD_SEND_URGENT) != 0u) ? s_mgr.urgent_rb : s_mgr.tx_rb;
    TickType_t wait_ticks =
        ((flags & CMD_SEND_NOWAIT) != 0u) ? 0u : pdMS_TO_TICKS(MQTT_TX_WAIT_MS);

    void *item = NULL;
    if (xRingbufferSendAcquire(rb, &item, 1u + (size_t)len, wait_ticks) != pdTRUE) {
        return ERR_NEW(ERR_BUSY);
    }

    uint8_t *buf = (uint8_t *)item;
    buf[0] = (uint8_t)self->port.id;
    memcpy(&buf[1], data, (size_t)len);
    (void)xRingbufferSendComplete(rb, item);

    if (s_mgr.worker_task != NULL) {
        xTaskNotifyGive(s_mgr.worker_task);
    }
    return NULL;
}

void sys_mqtt_provider_on_message(void *ctx, const char *topic, const uint8_t *payload,
                                  size_t payload_len)
{
    (void)ctx;
    if (!s_mgr.initialized || topic == NULL || topic[0] == '\0' || payload == NULL ||
        payload_len == 0u) {
        return;
    }

    uint8_t rx_flags = 0u;
    bool same_topic = false;
    sys_data_provider_t *target = find_provider_by_sub_topic(topic, &rx_flags, &same_topic);
    if (target != NULL) {
        /* When pub and sub share one topic (e.g. "runit/session/{mac}/+"), the MQTT 3.1.1 broker echoes
         * our own published frames back to us; drop framed self-echoes by comparing hdr.src. */
        if (same_topic &&
            (__atomic_load_n(&target->state, __ATOMIC_RELAXED) & SYS_DATA_PROVIDER_STATE_FRAMED) !=
                0u &&
            payload_len >= CMD_HEAD) {
            cmd_hdr_t hdr;
            memcpy(&hdr, payload, CMD_HEAD);
            if (hdr.src == board_id()) {
                return;
            }
        }
        data_matrix_send(&target->port, rx_flags, payload, (uint32_t)payload_len);
    }
}

void sys_mqtt_provider_on_subscribe(sys_mqtt_client_t *client, uint16_t msg_id, uint8_t return_code,
                                    void *user_ctx)
{
    (void)client;
    (void)msg_id;
    (void)return_code;
    (void)user_ctx;
}

void sys_mqtt_provider_on_publish(sys_mqtt_client_t *client, uint16_t msg_id, void *user_ctx)
{
    (void)client;
    (void)msg_id;
    (void)user_ctx;
}

void sys_mqtt_provider_on_unsubscribe(sys_mqtt_client_t *client, uint16_t msg_id, void *user_ctx)
{
    (void)client;
    (void)msg_id;
    (void)user_ctx;
}

void sys_mqtt_provider_step(void)
{
    if (!s_mgr.initialized) {
        return;
    }

    switch (s_fsm.state) {
    case SYS_MQTT_PROV_STATE_OFFLINE:
        step_offline();
        break;
    case SYS_MQTT_PROV_STATE_CONNECTING_WIFI:
        step_connecting_wifi();
        break;
    case SYS_MQTT_PROV_STATE_CONNECTING_TCP:
        step_connecting_tcp();
        break;
    case SYS_MQTT_PROV_STATE_CONNECTING_MQTT:
        step_connecting_mqtt();
        break;
    case SYS_MQTT_PROV_STATE_ONLINE:
        step_online();
        break;
    case SYS_MQTT_PROV_STATE_RECONNECTING:
        step_reconnecting();
        break;
    default:
        s_fsm.state = SYS_MQTT_PROV_STATE_OFFLINE;
        break;
    }
}

MUST_USE err_h sys_mqtt_provider_change_topic_pub(uint8_t id, const char *topic)
{
    size_t len = 0u;
    err_h err = validate_topic_change_arg(topic, &len);
    if (err != NULL) {
        return err;
    }

    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);

    size_t slot = find_slot_by_id_locked(id);
    if (slot == CONFIG_SYS_MQTT_PROVIDERS_MAX) {
        xSemaphoreGive(s_mgr.mutex);
        return ERR_NEW(ERR_PROV_NOT_FOUND, .provider = id);
    }

    if (len == 0u && s_mgr.drivers[slot].sub_topic[0] == '\0') {
        xSemaphoreGive(s_mgr.mutex);
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    memcpy(s_mgr.drivers[slot].pub_topic, topic, len + 1u);
    xSemaphoreGive(s_mgr.mutex);
    return NULL;
}

err_h sys_mqtt_provider_change_topic_sub(uint8_t id, const char *topic)
{
    size_t len = 0u;
    err_h err = validate_topic_change_arg(topic, &len);
    if (err != NULL) {
        return err;
    }

    char old_sub[SYS_MQTT_PROVIDER_TOPIC_MAX];
    bool online = false;

    xSemaphoreTake(s_mgr.mutex, portMAX_DELAY);

    size_t slot = find_slot_by_id_locked(id);
    if (slot == CONFIG_SYS_MQTT_PROVIDERS_MAX) {
        xSemaphoreGive(s_mgr.mutex);
        return ERR_NEW(ERR_PROV_NOT_FOUND, .provider = id);
    }

    if (len == 0u && s_mgr.drivers[slot].pub_topic[0] == '\0') {
        xSemaphoreGive(s_mgr.mutex);
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    if (strcmp(s_mgr.drivers[slot].sub_topic, topic) == 0) {
        xSemaphoreGive(s_mgr.mutex);
        return NULL;
    }

    memcpy(old_sub, s_mgr.drivers[slot].sub_topic, sizeof(old_sub));
    memcpy(s_mgr.drivers[slot].sub_topic, topic, len + 1u);
    online = s_mgr.is_online;

    xSemaphoreGive(s_mgr.mutex);

    return online ? sync_sub_topic_online(old_sub, topic) : NULL;
}

err_h sys_mqtt_provider_get_topic_pub(uint8_t id, char *buf, size_t max_len)
{
    return get_topic_field(id, true, buf, max_len);
}

err_h sys_mqtt_provider_get_topic_sub(uint8_t id, char *buf, size_t max_len)
{
    return get_topic_field(id, false, buf, max_len);
}
