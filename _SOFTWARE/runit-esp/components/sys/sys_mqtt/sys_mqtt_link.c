/**
 * @file sys_mqtt_link.c
 * @brief The board's MQTT link (DESIGN.md): the worker keeps Wi-Fi, TCP and the MQTT session up, publishes what the
 * channels queue and hands what comes in to the channel whose topic it is. Only the lock is static: the worker's stack
 * is made by init, the send queues when the link is first online, so a board that never starts MQTT holds neither.
 */
#include "sys_mqtt_link.h"

#include "board_id.h"
#include "board_time.h"
#include "cmd.h"
#include "kconfig/sys_mqtt.h"
#include "utils.h"

typedef enum {
    SYS_MQTT_LINK_STATE_OFFLINE = 0,
    SYS_MQTT_LINK_STATE_CONNECTING_WIFI,
    SYS_MQTT_LINK_STATE_CONNECTING_TCP,
    SYS_MQTT_LINK_STATE_CONNECTING_MQTT,
    SYS_MQTT_LINK_STATE_ONLINE,
    SYS_MQTT_LINK_STATE_RECONNECTING
} sys_mqtt_link_conn_state_t;

typedef struct {
    sys_mqtt_link_conn_state_t state;
    uint64_t reconnect_ready_ms;
} sys_mqtt_link_fsm_t;

/* A topic ending in "/+" holds one level a peer picks: a filter on the way in, and on the way out the level of the last
 * message the channel received (a session's id), so each reply goes to the one it answers. */
#define MQTT_PEER_MAX 24u

typedef struct {
    char pub_topic[SYS_MQTT_LINK_TOPIC_MAX];
    char sub_topic[SYS_MQTT_LINK_TOPIC_MAX];
    char peer[MQTT_PEER_MAX]; /* the level a "/+" topic has taken from the last message in; "" until one comes */
    sys_mqtt_link_rx_t rx;
    void *ctx;
    uint8_t id;
    bool in_use;
} sys_mqtt_link_channel_t;

typedef struct {
    sys_wifi_t *wifi;
    sys_mqtt_client_t *mqtt;
    char broker_host[SYS_MQTT_LINK_HOST_MAX];
    uint16_t broker_port;
    sys_mqtt_link_channel_t channels[CONFIG_SYS_MQTT_PROVIDERS_MAX];
    RingbufHandle_t tx_rb;     /* NULL until the link is first online; then for good (atomic: senders read it) */
    RingbufHandle_t urgent_rb; /* made with tx_rb, before it */
    TaskHandle_t worker_task;
    bool is_online;
    bool connect_enabled;
    bool initialized;
} sys_mqtt_link_t;

U_MUTEX_DEFINE(g_mqtt_link_lock); /* the channels, the broker, is_online */

static sys_mqtt_link_t s_mgr;
static sys_mqtt_link_fsm_t s_fsm;

static void step(void);
static void on_message(void *ctx, const char *topic, const uint8_t *payload, size_t payload_len);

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
        step();
        (void)ulTaskNotifyTake(pdTRUE, MSEC(CONFIG_SYS_MQTT_POLL_MS));
    }
    vTaskDelete(NULL); /* a FreeRTOS task never returns */
}

static err_h validate_init_args(const sys_wifi_t *wifi, const sys_mqtt_client_t *mqtt,
                                const char *broker_host, uint16_t broker_port, size_t *out_host_len)
{
    if (wifi == NULL || mqtt == NULL || broker_host == NULL || broker_port == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t host_len = strlen(broker_host);
    if (host_len == 0u || host_len >= SYS_MQTT_LINK_HOST_MAX) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    *out_host_len = host_len;
    return NULL;
}

static err_h register_mqtt_hooks(void)
{
    err_h err = sys_mqtt_client_set_transport(s_mgr.mqtt, &s_transport_ops, s_mgr.wifi);
    if (err != NULL) {
        return err;
    }
    return sys_mqtt_client_set_message_callback(s_mgr.mqtt, on_message, &s_mgr);
}

/* The send queues, made once, on the worker, when the link is first online: nothing is queued before. */
static err_h make_queues(void)
{
    if (s_mgr.tx_rb != NULL) {
        return NULL;
    }
    if (s_mgr.urgent_rb == NULL) {
        s_mgr.urgent_rb = xRingbufferCreate(CONFIG_SYS_MQTT_URGENT_RB_SIZE, RINGBUF_TYPE_NOSPLIT);
    }
    RingbufHandle_t tx = s_mgr.urgent_rb != NULL ? xRingbufferCreate(CONFIG_SYS_MQTT_TX_RB_SIZE, RINGBUF_TYPE_NOSPLIT)
                                                 : NULL;
    if (tx == NULL) {
        return ERR_NEW(ERR_MQTT_NO_MEM);
    }
    __atomic_store_n(&s_mgr.tx_rb, tx, __ATOMIC_RELEASE);
    return NULL;
}

static err_h validate_topics(const char *pub_topic, const char *sub_topic, size_t *out_pub_len, size_t *out_sub_len)
{
    if (pub_topic == NULL || sub_topic == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t pub_len = strlen(pub_topic);
    size_t sub_len = strlen(sub_topic);
    if (pub_len == 0u && sub_len == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    if (pub_len >= SYS_MQTT_LINK_TOPIC_MAX) {
        return ERR_NEW(ERR_MQTT_TOPIC_TOO_LONG, .len = (uint16_t)pub_len,
                       .max_len = (uint16_t)(SYS_MQTT_LINK_TOPIC_MAX - 1u));
    }
    if (sub_len >= SYS_MQTT_LINK_TOPIC_MAX) {
        return ERR_NEW(ERR_MQTT_TOPIC_TOO_LONG, .len = (uint16_t)sub_len,
                       .max_len = (uint16_t)(SYS_MQTT_LINK_TOPIC_MAX - 1u));
    }

    *out_pub_len = pub_len;
    *out_sub_len = sub_len;
    return NULL;
}

static sys_mqtt_link_channel_t *find_channel_locked(uint8_t id)
{
    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        if (s_mgr.channels[i].in_use && s_mgr.channels[i].id == id) {
            return &s_mgr.channels[i];
        }
    }
    return NULL;
}

static err_h find_free_channel_locked(uint8_t id, sys_mqtt_link_channel_t **out)
{
    sys_mqtt_link_channel_t *free_ch = NULL;
    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        if (s_mgr.channels[i].in_use) {
            if (s_mgr.channels[i].id == id) {
                return ERR_NEW(ERR_MQTT_PROVIDER_EXISTS, .id = id);
            }
        } else if (free_ch == NULL) {
            free_ch = &s_mgr.channels[i];
        }
    }

    if (free_ch == NULL) {
        return ERR_NEW(ERR_MQTT_PROVIDER_FULL, .count = (uint8_t)CONFIG_SYS_MQTT_PROVIDERS_MAX);
    }

    *out = free_ch;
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

/* The channel whose subscribe topic `topic` is: its reader; a "/+" topic takes the level as its peer. */
static bool find_channel_by_sub_topic(const char *topic, sys_mqtt_link_rx_t *out_rx, void **out_ctx)
{
    U_MUTEX_GUARD(g_mqtt_link_lock);
    for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
        sys_mqtt_link_channel_t *ch = &s_mgr.channels[i];
        if (!ch->in_use || ch->sub_topic[0] == '\0') {
            continue;
        }
        const char *level = topic_is_wild(ch->sub_topic) ? wild_level(ch->sub_topic, topic) : NULL;
        if (level != NULL || strcmp(ch->sub_topic, topic) == 0) {
            if (level != NULL) {
                strcpy(ch->peer, level);
            }
            *out_rx = ch->rx;
            *out_ctx = ch->ctx;
            return true;
        }
    }
    return false;
}

/* The link's state, kept and told to every channel's reader. */
static void set_connection_state(bool online)
{
    sys_mqtt_link_rx_t rx[CONFIG_SYS_MQTT_PROVIDERS_MAX];
    void *ctx[CONFIG_SYS_MQTT_PROVIDERS_MAX];
    size_t count = 0u;

    {
        U_MUTEX_GUARD(g_mqtt_link_lock);
        s_mgr.is_online = online;
        for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
            if (s_mgr.channels[i].in_use) {
                rx[count] = s_mgr.channels[i].rx;
                ctx[count] = s_mgr.channels[i].ctx;
                count++;
            }
        }
    }

    for (size_t i = 0u; i < count; i++) {
        rx[i](ctx[i], NULL, online ? 1u : 0u);
    }
}

static void enter_reconnecting(err_h err)
{
    if (err != NULL) {
        err_report(err);
    }
    set_connection_state(false);

    err_h close_err = sys_wifi_socket_close(s_mgr.wifi);
    if (close_err != NULL) {
        err_free(close_err);
    }

    s_fsm.state = SYS_MQTT_LINK_STATE_RECONNECTING;
    s_fsm.reconnect_ready_ms = board_time_uptime_ms() + CONFIG_SYS_MQTT_RECONNECT_BACKOFF_MS;
}

static err_h validate_topic_change_arg(const char *topic, size_t *out_len)
{
    if (!s_mgr.initialized || topic == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t len = strlen(topic);
    if (len >= SYS_MQTT_LINK_TOPIC_MAX) {
        return ERR_NEW(ERR_MQTT_TOPIC_TOO_LONG, .len = (uint16_t)len,
                       .max_len = (uint16_t)(SYS_MQTT_LINK_TOPIC_MAX - 1u));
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
        return sys_mqtt_client_subscribe(s_mgr.mqtt, new_sub, on_message, &s_mgr, NULL);
    }
    return NULL;
}

static bool lookup_pub_topic(uint8_t id, char *out_topic, size_t out_sz)
{
    U_MUTEX_GUARD(g_mqtt_link_lock);
    const sys_mqtt_link_channel_t *ch = find_channel_locked(id);
    if (ch == NULL || ch->pub_topic[0] == '\0') {
        return false;
    }
    if (!topic_is_wild(ch->pub_topic)) {
        memcpy(out_topic, ch->pub_topic, out_sz);
        return true;
    }
    /* "a/b/+" with the level of the last message in. */
    size_t head = strlen(ch->pub_topic) - 1u;
    if (ch->peer[0] == '\0' || head + strlen(ch->peer) >= out_sz) {
        return false;
    }
    memcpy(out_topic, ch->pub_topic, head);
    strcpy(&out_topic[head], ch->peer);
    return true;
}

static err_h drain_ringbuf(RingbufHandle_t rb)
{
    size_t item_len = 0u;
    void *item = xRingbufferReceive(rb, &item_len, NO_WAIT);
    while (item != NULL) {
        const uint8_t *raw = (const uint8_t *)item;
        err_h pub_err = NULL;

        if (item_len > 1u) {
            char pub_topic[SYS_MQTT_LINK_TOPIC_MAX];
            if (lookup_pub_topic(raw[0], pub_topic, sizeof(pub_topic))) {
                pub_err = sys_mqtt_client_publish(s_mgr.mqtt, pub_topic, &raw[1], item_len - 1u);
            }
        }

        vRingbufferReturnItem(rb, item);
        if (pub_err != NULL) {
            return pub_err;
        }
        item = xRingbufferReceive(rb, &item_len, NO_WAIT);
    }
    return NULL;
}

static err_h subscribe_all_active(void)
{
    char topics[CONFIG_SYS_MQTT_PROVIDERS_MAX][SYS_MQTT_LINK_TOPIC_MAX];
    size_t count = 0u;

    {
        U_MUTEX_GUARD(g_mqtt_link_lock);
        for (size_t i = 0u; i < CONFIG_SYS_MQTT_PROVIDERS_MAX; i++) {
            if (s_mgr.channels[i].in_use && s_mgr.channels[i].sub_topic[0] != '\0') {
                memcpy(topics[count], s_mgr.channels[i].sub_topic, sizeof(topics[count]));
                count++;
            }
        }
    }

    for (size_t i = 0u; i < count; i++) {
        err_h err = sys_mqtt_client_subscribe(s_mgr.mqtt, topics[i], on_message, &s_mgr, NULL);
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
        s_fsm.state = SYS_MQTT_LINK_STATE_CONNECTING_WIFI;
    }
}

static void step_connecting_wifi(void)
{
    if (sys_wifi_is_ip_acquired(s_mgr.wifi)) {
        s_fsm.state = SYS_MQTT_LINK_STATE_CONNECTING_TCP;
    }
}

static void step_connecting_tcp(void)
{
    char host[SYS_MQTT_LINK_HOST_MAX];
    uint16_t port = 0u;
    {
        U_MUTEX_GUARD(g_mqtt_link_lock);
        memcpy(host, s_mgr.broker_host, sizeof(host));
        port = s_mgr.broker_port;
    }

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
        s_fsm.state = SYS_MQTT_LINK_STATE_CONNECTING_MQTT;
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
        err = make_queues();
        if (err == NULL) {
            err = subscribe_all_active();
        }
        if (err != NULL) {
            enter_reconnecting(err);
            return;
        }
        s_fsm.state = SYS_MQTT_LINK_STATE_ONLINE;
        set_connection_state(true);
    }
}

static void step_online(void)
{
    if (!s_mgr.connect_enabled) {
        err_h err = sys_mqtt_client_disconnect(s_mgr.mqtt);
        if (err != NULL) {
            err_free(err);
        }
        set_connection_state(false);
        err = sys_wifi_socket_close(s_mgr.wifi);
        if (err != NULL) {
            err_free(err);
        }
        s_fsm.state = SYS_MQTT_LINK_STATE_OFFLINE;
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
        s_fsm.state = SYS_MQTT_LINK_STATE_OFFLINE;
        return;
    }
    if (board_time_uptime_ms() >= s_fsm.reconnect_ready_ms) {
        s_fsm.state = SYS_MQTT_LINK_STATE_OFFLINE;
    }
}

/* One turn of the connection's state machine and of the queues' draining, on the worker. */
static void step(void)
{
    switch (s_fsm.state) {
    case SYS_MQTT_LINK_STATE_OFFLINE:
        step_offline();
        break;
    case SYS_MQTT_LINK_STATE_CONNECTING_WIFI:
        step_connecting_wifi();
        break;
    case SYS_MQTT_LINK_STATE_CONNECTING_TCP:
        step_connecting_tcp();
        break;
    case SYS_MQTT_LINK_STATE_CONNECTING_MQTT:
        step_connecting_mqtt();
        break;
    case SYS_MQTT_LINK_STATE_ONLINE:
        step_online();
        break;
    case SYS_MQTT_LINK_STATE_RECONNECTING:
        step_reconnecting();
        break;
    default:
        s_fsm.state = SYS_MQTT_LINK_STATE_OFFLINE;
        break;
    }
}

/* A PUBLISH in, on the worker: to the reader of the channel whose subscribe topic it is, else dropped. */
static void on_message(void *ctx, const char *topic, const uint8_t *payload, size_t payload_len)
{
    (void)ctx;
    if (!s_mgr.initialized || topic == NULL || topic[0] == '\0' || payload == NULL || payload_len == 0u) {
        return;
    }

    sys_mqtt_link_rx_t rx = NULL;
    void *rx_ctx = NULL;
    if (find_channel_by_sub_topic(topic, &rx, &rx_ctx)) {
        rx(rx_ctx, payload, (uint32_t)payload_len);
    }
}

err_h sys_mqtt_link_init(sys_wifi_t *wifi, sys_mqtt_client_t *mqtt, const char *broker_host, uint16_t broker_port)
{
    size_t host_len = 0u;
    err_h err = validate_init_args(wifi, mqtt, broker_host, broker_port, &host_len);
    if (err != NULL) {
        return err;
    }
    if (s_mgr.initialized) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    s_mgr.wifi = wifi;
    s_mgr.mqtt = mqtt;
    memcpy(s_mgr.broker_host, broker_host, host_len + 1u);
    s_mgr.broker_port = broker_port;
    s_mgr.connect_enabled = true;
    ERR_TRY(register_mqtt_hooks());

    /* Set before the worker exists: it loops while this holds and may run before xTaskCreate returns. */
    s_mgr.initialized = true;
    if (xTaskCreate(mqtt_worker_task, "mqtt_worker", CONFIG_SYS_MQTT_WORKER_STACK_SIZE, NULL,
                    CONFIG_SYS_MQTT_WORKER_TASK_PRIO, &s_mgr.worker_task) != pdPASS) {
        s_mgr.initialized = false;
        return ERR_NEW(ERR_MQTT_NO_MEM);
    }
    return NULL;
}

const sys_mqtt_transport_ops_t *sys_mqtt_link_transport_ops(void)
{
    return &s_transport_ops;
}

err_h sys_mqtt_link_set_broker(const char *broker_host, uint16_t broker_port)
{
    if (!s_mgr.initialized || broker_host == NULL || broker_port == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t host_len = strlen(broker_host);
    if (host_len == 0u || host_len >= SYS_MQTT_LINK_HOST_MAX) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    U_MUTEX_GUARD(g_mqtt_link_lock);
    memset(s_mgr.broker_host, 0, sizeof(s_mgr.broker_host));
    memcpy(s_mgr.broker_host, broker_host, host_len + 1u);
    s_mgr.broker_port = broker_port;
    return NULL;
}

err_h sys_mqtt_link_get_broker(char *host_buf, size_t max_len, uint16_t *out_port)
{
    if (!s_mgr.initialized || host_buf == NULL || max_len == 0u || out_port == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    U_MUTEX_GUARD(g_mqtt_link_lock);
    size_t needed = strlen(s_mgr.broker_host) + 1u;
    if (needed > max_len) {
        return ERR_NEW(ERR_MQTT_BUFFER_FULL, .needed_len = (uint32_t)needed, .buffer_len = (uint32_t)max_len);
    }
    memcpy(host_buf, s_mgr.broker_host, needed);
    *out_port = s_mgr.broker_port;
    return NULL;
}

err_h sys_mqtt_link_connect(void)
{
    if (!s_mgr.initialized) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    s_mgr.connect_enabled = true;
    s_fsm.reconnect_ready_ms = 0u;
    xTaskNotifyGive(s_mgr.worker_task);
    return NULL;
}

err_h sys_mqtt_link_disconnect(void)
{
    if (!s_mgr.initialized) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    s_mgr.connect_enabled = false;
    xTaskNotifyGive(s_mgr.worker_task);
    return NULL;
}

sys_mqtt_client_t *sys_mqtt_link_client(void)
{
    return s_mgr.initialized ? s_mgr.mqtt : NULL;
}

bool sys_mqtt_link_is_online(void)
{
    return s_mgr.initialized && s_mgr.is_online;
}

err_h sys_mqtt_link_open(uint8_t id, const char *pub, const char *sub, sys_mqtt_link_rx_t rx, void *ctx)
{
    if (!s_mgr.initialized || rx == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t pub_len = 0u;
    size_t sub_len = 0u;
    ERR_TRY(validate_topics(pub, sub, &pub_len, &sub_len));

    sys_mqtt_link_channel_t *ch = NULL;
    bool should_sub = false;
    {
        U_MUTEX_GUARD(g_mqtt_link_lock);
        ERR_TRY(find_free_channel_locked(id, &ch));
        memset(ch, 0, sizeof(*ch));
        memcpy(ch->pub_topic, pub, pub_len + 1u);
        memcpy(ch->sub_topic, sub, sub_len + 1u);
        ch->rx = rx;
        ch->ctx = ctx;
        ch->id = id;
        ch->in_use = true;
        should_sub = (sub_len > 0u) && s_mgr.is_online;
    }

    if (should_sub) {
        err_h err = sys_mqtt_client_subscribe(s_mgr.mqtt, sub, on_message, &s_mgr, NULL);
        if (err != NULL) {
            U_MUTEX_GUARD(g_mqtt_link_lock);
            memset(ch, 0, sizeof(*ch));
            return err;
        }
    }

    return NULL;
}

void sys_mqtt_link_close(uint8_t id)
{
    if (!s_mgr.initialized) {
        return;
    }

    char sub_topic_copy[SYS_MQTT_LINK_TOPIC_MAX];
    bool should_unsub = false;
    {
        U_MUTEX_GUARD(g_mqtt_link_lock);
        sys_mqtt_link_channel_t *ch = find_channel_locked(id);
        if (ch != NULL) {
            if (ch->sub_topic[0] != '\0' && s_mgr.is_online) {
                memcpy(sub_topic_copy, ch->sub_topic, sizeof(sub_topic_copy));
                should_unsub = true;
            }
            memset(ch, 0, sizeof(*ch));
        }
    }

    if (should_unsub) {
        err_h err = sys_mqtt_client_unsubscribe(s_mgr.mqtt, sub_topic_copy, NULL);
        if (err != NULL) {
            err_free(err);
        }
    }
}

/* cppcheck-suppress constParameterCallback */
err_h sys_mqtt_link_send(uint8_t id, const uint8_t *data, uint32_t len, uint8_t flags, uint32_t wait_ms)
{
    if (!s_mgr.initialized || data == NULL || len == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    if (len > SYS_MQTT_MAX_MSG_SIZE) {
        return ERR_NEW(ERR_MQTT_BUFFER_FULL, .needed_len = len, .buffer_len = SYS_MQTT_MAX_MSG_SIZE);
    }
    /* Before the link is first online there is no queue: nothing is kept for later. */
    RingbufHandle_t tx_rb = __atomic_load_n(&s_mgr.tx_rb, __ATOMIC_ACQUIRE);
    if (tx_rb == NULL) {
        return ERR_NEW(ERR_MQTT_NOT_CONNECTED);
    }

    {
        U_MUTEX_GUARD(g_mqtt_link_lock);
        const sys_mqtt_link_channel_t *ch = find_channel_locked(id);
        if (ch == NULL) {
            return ERR_NEW(ERR_MQTT_BAD_ARG);
        }
        if (ch->pub_topic[0] == '\0') {
            return NULL;
        }
    }

    RingbufHandle_t rb = ((flags & CMD_SEND_URGENT) != 0u) ? s_mgr.urgent_rb : tx_rb;
    TickType_t wait = ((flags & CMD_SEND_NOWAIT) != 0u) ? NO_WAIT : MSEC(wait_ms);

    void *item = NULL;
    if (xRingbufferSendAcquire(rb, &item, 1u + (size_t)len, wait) != pdTRUE) {
        return ERR_NEW(ERR_BUSY);
    }

    uint8_t *buf = (uint8_t *)item;
    buf[0] = id;
    memcpy(&buf[1], data, (size_t)len);
    (void)xRingbufferSendComplete(rb, item);

    xTaskNotifyGive(s_mgr.worker_task);
    return NULL;
}

err_h sys_mqtt_link_set_topic(uint8_t id, bool pub, const char *topic)
{
    size_t len = 0u;
    ERR_TRY(validate_topic_change_arg(topic, &len));

    char old_sub[SYS_MQTT_LINK_TOPIC_MAX];
    bool online = false;
    {
        U_MUTEX_GUARD(g_mqtt_link_lock);
        sys_mqtt_link_channel_t *ch = find_channel_locked(id);
        if (ch == NULL) {
            return ERR_NEW(ERR_MQTT_BAD_ARG);
        }

        char *field = pub ? ch->pub_topic : ch->sub_topic;
        const char *other = pub ? ch->sub_topic : ch->pub_topic;
        if (len == 0u && other[0] == '\0') {
            return ERR_NEW(ERR_MQTT_BAD_ARG);
        }
        if (strcmp(field, topic) == 0) {
            return NULL;
        }

        memcpy(old_sub, ch->sub_topic, sizeof(old_sub));
        memcpy(field, topic, len + 1u);
        online = !pub && s_mgr.is_online;
    }

    return online ? sync_sub_topic_online(old_sub, topic) : NULL;
}

err_h sys_mqtt_link_get_topic(uint8_t id, bool pub, char *buf, size_t max_len)
{
    if (!s_mgr.initialized || buf == NULL || max_len == 0u) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    U_MUTEX_GUARD(g_mqtt_link_lock);
    const sys_mqtt_link_channel_t *ch = find_channel_locked(id);
    if (ch == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    const char *src = pub ? ch->pub_topic : ch->sub_topic;
    size_t needed = strlen(src) + 1u;
    if (needed > max_len) {
        return ERR_NEW(ERR_MQTT_BUFFER_FULL, .needed_len = (uint32_t)needed, .buffer_len = (uint32_t)max_len);
    }

    memcpy(buf, src, needed);
    return NULL;
}
