#include "runit_connectivity.h"

#include <stdio.h>

#include "board_id.h"
#include "errors_id.h"
#include "esp_mac.h"
#include "kconfig/sys_mqtt.h"
#include "kconfig/sys_session.h"
#include "kconfig/sys_system.h"
#include "kconfig/sys_wifi.h"
#include "provider_ble.h"
#include "provider_console.h"
#include "provider_mqtt.h"
#include "router_id.h"
#include "runit_ids.h"
#include "sys_ble.h"
#include "sys_data_provider.h"
#include "sys_device_remote_id.h"
#include "sys_event_id.h"
#include "sys_log_id.h"
#include "sys_mqtt_link.h"
#include "sys_session.h"
#include "sys_session_events.h"
#include "sys_watch_id.h"
#include "sys_wifi.h"
#include "vm_id.h"
#include "utils.h"

static sys_wifi_t s_wifi;
static sys_mqtt_client_t s_mqtt;

static const provider_console_cfg_t k_console = {.rx_flags = CMD_SEND_NOWAIT};
// The characteristics of both providers are in the one runIT service, made below.
static const provider_ble_cfg_t k_ble = {
    .svc = RUNIT_BLE_SERVICE, .chr = RUNIT_BLE_SESSION, .flags = PROVIDER_BLE_FRAMED,
    .rx_flags = CMD_SEND_NOWAIT, .name = "runit"};
// The way through this board to another one: no session and no link at boot (RUNIT.MD "The bridge").
static const provider_ble_cfg_t k_ble_bridge = {
    .svc = RUNIT_BLE_SERVICE, .chr = RUNIT_BLE_BRIDGE, .flags = PROVIDER_BLE_FRAMED,
    .rx_flags = CMD_SEND_NOWAIT, .name = "bridge"};
static const provider_ble_cfg_t k_ble_logs = {
    .svc = RUNIT_BLE_SERVICE, .chr = RUNIT_BLE_LOGS, .name = "logs"};
static const provider_ble_cfg_t k_ble_telemetry = {
    .svc = RUNIT_BLE_SERVICE, .chr = RUNIT_BLE_TELEMETRY, .name = "telemetry"};
// The MQTT providers' configs: their topics hold the board's MAC, so they are made at boot (mqtt_topics).
static provider_mqtt_cfg_t k_mqtt = {.flags = PROVIDER_MQTT_FRAMED, .rx_flags = CMD_SEND_NOWAIT};
static provider_mqtt_cfg_t k_mqtt_bridge = {.flags = PROVIDER_MQTT_FRAMED, .rx_flags = CMD_SEND_NOWAIT};
static provider_mqtt_cfg_t k_mqtt_logs = {.flags = 0u, .rx_flags = 0u};
static provider_mqtt_cfg_t k_mqtt_telemetry = {.flags = 0u, .rx_flags = 0u};

// A provider of the board's own: its id, its type and the driver's CREATE config.
typedef struct {
  uint8_t id;
  uint8_t type;
  const void* cfg;
  uint8_t cfg_len;
} provider_row_t;

static const provider_row_t k_providers[] = {
    {RUNIT_PROVIDER_CONSOLE, SYS_DATA_PROVIDER_TYPE_CONSOLE, &k_console, sizeof(k_console)},
    {RUNIT_PROVIDER_BLE, SYS_DATA_PROVIDER_TYPE_BLE, &k_ble, sizeof(k_ble)},
    {RUNIT_PROVIDER_BLE_LOGS, SYS_DATA_PROVIDER_TYPE_BLE, &k_ble_logs, sizeof(k_ble_logs)},
    {RUNIT_PROVIDER_BLE_TELEMETRY, SYS_DATA_PROVIDER_TYPE_BLE, &k_ble_telemetry, sizeof(k_ble_telemetry)},
    {RUNIT_PROVIDER_BLE_BRIDGE, SYS_DATA_PROVIDER_TYPE_BLE, &k_ble_bridge, sizeof(k_ble_bridge)},
    {RUNIT_PROVIDER_MQTT, SYS_DATA_PROVIDER_TYPE_MQTT, &k_mqtt, sizeof(k_mqtt)},
    {RUNIT_PROVIDER_MQTT_LOGS, SYS_DATA_PROVIDER_TYPE_MQTT, &k_mqtt_logs, sizeof(k_mqtt_logs)},
    {RUNIT_PROVIDER_MQTT_TELEMETRY, SYS_DATA_PROVIDER_TYPE_MQTT, &k_mqtt_telemetry, sizeof(k_mqtt_telemetry)},
    {RUNIT_PROVIDER_MQTT_BRIDGE, SYS_DATA_PROVIDER_TYPE_MQTT, &k_mqtt_bridge, sizeof(k_mqtt_bridge)},
};

// A sub-port of a session and its links: IN, the sub-port to its module's port (what the peer sends: commands, other
// boards' records and events, entries); OUT, the module's port to the sub-port (what the peer hears).
#define IN  1u
#define OUT 2u

typedef struct {
  uint8_t module;
  uint8_t ways;
} sub_row_t;

// The runIT BLE pair (the app): its commands, the errors, the events and the remote devices' frames; logs and
// telemetry have their own characteristics, raw. REMOTE is IN only: its frames out go to the sub-port by name. VM is OUT only: the program's telemetry.
static const sub_row_t k_ble_subs[] = {
    {MODULE_ID_ROUTER, IN}, {MODULE_ID_ERRORS, IN | OUT}, {MODULE_ID_SYS_EVENT, IN | OUT}, {MODULE_ID_REMOTE, IN},
    {MODULE_ID_VM, OUT}};

// The console (the app or a board): everything, the logs, the watches' entries and the remote devices' frames too.
static const sub_row_t k_console_subs[] = {
    {MODULE_ID_ROUTER, IN},      {MODULE_ID_ERRORS, IN | OUT}, {MODULE_ID_SYS_EVENT, IN | OUT},
    {MODULE_ID_WATCH, IN | OUT}, {MODULE_ID_LOG, OUT},         {MODULE_ID_REMOTE, IN},
    {MODULE_ID_VM, OUT}};

// A board's session (a slave's or a master's, made at run time by ATTACH with SYS_SESSION_SLAVE / _MASTER): the same
// rows for every board, the records going up the tree. A slave's errors, events and entries come in and are passed on
// to the app's session (never back); this board's own go up to its master. Its commands come in, so does the remote
// devices' frames; a call to the peer goes to its router sub-port by name.
static const sys_session_sub_t k_slave_subs[] = {
    {MODULE_ID_ROUTER, SYS_SESSION_IN}, {MODULE_ID_ERRORS, SYS_SESSION_IN}, {MODULE_ID_SYS_EVENT, SYS_SESSION_IN},
    {MODULE_ID_WATCH, SYS_SESSION_IN},  {MODULE_ID_REMOTE, SYS_SESSION_IN}, {MODULE_ID_VM, SYS_SESSION_IN}};
static const sys_session_sub_t k_master_subs[] = {
    {MODULE_ID_ROUTER, SYS_SESSION_IN},  {MODULE_ID_ERRORS, SYS_SESSION_OUT}, {MODULE_ID_SYS_EVENT, SYS_SESSION_OUT},
    {MODULE_ID_WATCH, SYS_SESSION_OUT},  {MODULE_ID_REMOTE, SYS_SESSION_IN},  {MODULE_ID_VM, SYS_SESSION_OUT}};

// A session of the board's own and its dead-man: the default (a safety one when there is a time), or, on BLE with no
// default, BLE_SILENCE_MS with no safety: only to notice the app that is gone (RUNIT.MD "The app's BLE link").
typedef struct {
  uint8_t provider;
  const sub_row_t* subs;
  uint8_t count;
  uint16_t deadman_ms;
  uint8_t flags;
} session_row_t;

#define BLE_SILENCE_MS 5000u  // the app pings at a third of it (SYS_SESSION.MD "The dead-man")
#define DEADMAN_MS     CONFIG_SYS_SYSTEM_DEADMAN_DEFAULT_MS
#define DEADMAN_FLAGS  (DEADMAN_MS > 0 ? SYS_SESSION_SAFETY : 0u)
#define BLE_DEADMAN_MS (DEADMAN_MS > 0 ? DEADMAN_MS : BLE_SILENCE_MS)

static const session_row_t k_sessions[] = {
    {RUNIT_PROVIDER_CONSOLE, k_console_subs, ARRAY_LEN(k_console_subs), DEADMAN_MS,     DEADMAN_FLAGS},
    {RUNIT_PROVIDER_BLE,     k_ble_subs,     ARRAY_LEN(k_ble_subs),     BLE_DEADMAN_MS, DEADMAN_FLAGS},
    {RUNIT_PROVIDER_MQTT,    k_ble_subs,     ARRAY_LEN(k_ble_subs),     BLE_DEADMAN_MS, DEADMAN_FLAGS},
};

#define MODULE_PORT(module) DATA_MATRIX_PORT(DATA_MATRIX_PORT_MODULE, (module))

static err_h connect(data_matrix_port_id_t from, data_matrix_port_id_t to) {
  return data_matrix_connect(&(data_matrix_link_t){.from = from, .to = to});
}

// A session of the board's own: attached with its sub-ports, each linked its ways.
static err_h attach(const session_row_t* row) {
  uint8_t modules[CONFIG_SYS_SESSION_PORTS];
  for (uint32_t m = 0; m < row->count; m++) {
    modules[m] = row->subs[m].module;
  }
  ERR_TRY(sys_session_attach(row->provider, row->deadman_ms, row->flags, modules, row->count));
  for (uint32_t m = 0; m < row->count; m++) {
    const data_matrix_port_id_t sub = SYS_SESSION_PORT(row->provider, row->subs[m].module);
    const data_matrix_port_id_t module = MODULE_PORT(row->subs[m].module);
    if (row->subs[m].ways & IN) {
      ERR_TRY(connect(sub, module));
    }
    if (row->subs[m].ways & OUT) {
      ERR_TRY(connect(module, sub));
    }
  }
  return NULL;
}

// The app on BLE left (its BYE) or went silent: the board drops the link. The PC's Bluetooth keeps it up for many
// seconds after the app is gone, and while it lasts the board does not advertise: the app started again can't find it.
// Queued, not inline: BYE's answer goes out first.
static err_h on_app_gone(const sys_event_t* event, void* ctx) {
  (void)ctx;
  const bool left = event->key.tag == SESSION_EV_LEFT;
  const uint8_t provider =
      left ? SYS_EVENT_DATA(event, SESSION_EV_LEFT)->provider : SYS_EVENT_DATA(event, SESSION_EV_GONE)->provider;
  if (provider == RUNIT_PROVIDER_BLE && (left || SYS_EVENT_DATA(event, SESSION_EV_GONE)->silent != 0u)) {
    sys_ble_disconnect();
  }
  return NULL;
}

// The MQTT topics of this board: its Bluetooth MAC in each, so the app finds it by the address it knows it by.
static err_h mqtt_topics(void) {
  uint8_t mac[6];
  ERR_TRY_ESP(esp_read_mac(mac, ESP_MAC_BT));
  char text[13];
  snprintf(text, sizeof(text), "%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  snprintf(k_mqtt.pub_topic.topic, sizeof(k_mqtt.pub_topic.topic), RUNIT_MQTT_TOPIC_SESSION, text);
  snprintf(k_mqtt.sub_topic.topic, sizeof(k_mqtt.sub_topic.topic), RUNIT_MQTT_TOPIC_SESSION, text);
  snprintf(k_mqtt_bridge.pub_topic.topic, sizeof(k_mqtt_bridge.pub_topic.topic), RUNIT_MQTT_TOPIC_BRIDGE, text);
  snprintf(k_mqtt_bridge.sub_topic.topic, sizeof(k_mqtt_bridge.sub_topic.topic), RUNIT_MQTT_TOPIC_BRIDGE, text);
  snprintf(k_mqtt_logs.pub_topic.topic, sizeof(k_mqtt_logs.pub_topic.topic), RUNIT_MQTT_TOPIC_LOGS, text);
  snprintf(k_mqtt_telemetry.pub_topic.topic, sizeof(k_mqtt_telemetry.pub_topic.topic), RUNIT_MQTT_TOPIC_TELEMETRY,
           text);
  return NULL;
}

// The board's data (RUNIT.MD "The board's data"): the providers, the sessions and their links, then BLE, once its
// characteristics are in the table. The modules' ports are registered by their modules before (runit.c).
err_h runit_data_matrix_setup(void) {
  ERR_TRY(sys_session_set_boards(k_slave_subs, ARRAY_LEN(k_slave_subs), k_master_subs, ARRAY_LEN(k_master_subs)));
  ERR_TRY(sys_wifi_init(&s_wifi));
  sys_wifi_set_default(&s_wifi);
  if (CONFIG_SYS_WIFI_DEFAULT_SSID[0] != '\0') {
    ERR_TRY(sys_wifi_configure(&s_wifi, CONFIG_SYS_WIFI_DEFAULT_SSID, CONFIG_SYS_WIFI_DEFAULT_PASSWORD));
  }
  ERR_TRY(mqtt_topics());
  char name[BOARD_NAME_SIZE];
  board_name(name);  // the client's id: the link takes the board's name again at each connect
  ERR_TRY(sys_mqtt_client_init(&s_mqtt, sys_mqtt_link_transport_ops(), &s_wifi, name));
  ERR_TRY(sys_mqtt_link_init(&s_wifi, &s_mqtt, CONFIG_SYS_MQTT_DEFAULT_BROKER_HOST,
                             CONFIG_SYS_MQTT_DEFAULT_BROKER_PORT));
  ERR_TRY(sys_ble_service_create(RUNIT_BLE_SERVICE, true));  // the providers' characteristics join it
  for (uint32_t i = 0; i < ARRAY_LEN(k_providers); i++) {
    ERR_TRY(sys_data_provider_create_system(k_providers[i].id, k_providers[i].type, k_providers[i].cfg,
                                            k_providers[i].cfg_len));
  }
  for (uint32_t i = 0; i < ARRAY_LEN(k_sessions); i++) {
    ERR_TRY(attach(&k_sessions[i]));
  }
  uint16_t handle;
  ERR_TRY(sys_event_subscribe(SESSION_LEFT_FILTER, on_app_gone, NULL, SYS_EVENT_RUN_QUEUED_SYS, &handle));
  ERR_TRY(sys_event_subscribe(SESSION_GONE_FILTER, on_app_gone, NULL, SYS_EVENT_RUN_QUEUED_SYS, &handle));
  // The raw characteristics and raw MQTT topics, with no session: log lines as text, watches' entries as they are.
  ERR_TRY(connect(MODULE_PORT(MODULE_ID_LOG), DATA_MATRIX_PORT(DATA_MATRIX_PORT_PROVIDER, RUNIT_PROVIDER_BLE_LOGS)));
  ERR_TRY(connect(MODULE_PORT(MODULE_ID_WATCH),
                  DATA_MATRIX_PORT(DATA_MATRIX_PORT_PROVIDER, RUNIT_PROVIDER_BLE_TELEMETRY)));
  ERR_TRY(connect(MODULE_PORT(MODULE_ID_LOG), DATA_MATRIX_PORT(DATA_MATRIX_PORT_PROVIDER, RUNIT_PROVIDER_MQTT_LOGS)));
  ERR_TRY(connect(MODULE_PORT(MODULE_ID_WATCH),
                  DATA_MATRIX_PORT(DATA_MATRIX_PORT_PROVIDER, RUNIT_PROVIDER_MQTT_TELEMETRY)));
  // The board's own service: nothing is added or removed after its characteristics.
  ERR_TRY(sys_ble_service_lock(RUNIT_BLE_SERVICE));
  return sys_ble_start(RUNIT_BLE_SERVICE);
}
