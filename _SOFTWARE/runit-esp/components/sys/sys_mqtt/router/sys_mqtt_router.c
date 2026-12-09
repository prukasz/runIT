#include "sys_mqtt_router.h"

#include <string.h>

static err_h require_client(sys_mqtt_client_t **out_client)
{
  sys_mqtt_client_t *client = sys_mqtt_provider_get_client();
  ERR_CHECK(client != NULL, ERR_MQTT_BAD_ARG);
  *out_client = client;
  return NULL;
}

ROUTER_READ(MQTT, OP_STATUS)
{
  sys_mqtt_client_t *client = NULL;
  ERR_TRY(require_client(&client));

  sys_mqtt_status_t st;
  memset(&st, 0, sizeof(st));
  st.online = sys_mqtt_provider_is_online() ? 1u : 0u;
  st.client_state = (uint8_t)sys_mqtt_client_get_state(client);
  uint16_t port = 0u;
  ERR_TRY(sys_mqtt_provider_get_broker(st.broker_host, sizeof(st.broker_host), &port));
  st.broker_port = port;

  const char *cid = sys_mqtt_client_get_client_id(client);
  if (cid != NULL) {
    size_t cid_len = strlen(cid);
    if (cid_len >= sizeof(st.client_id)) {
      cid_len = sizeof(st.client_id) - 1u;
    }
    memcpy(st.client_id, cid, cid_len);
  }

  return cmd_reply(out, &st, sizeof(st));
}

ROUTER_READ(MQTT, OP_CONFIG)
{
  sys_mqtt_client_t *client = NULL;
  ERR_TRY(require_client(&client));

  sys_mqtt_config_t cfg;
  memset(&cfg, 0, sizeof(cfg));
  uint16_t port = 0u;
  ERR_TRY(sys_mqtt_provider_get_broker(cfg.broker_host, sizeof(cfg.broker_host), &port));
  cfg.broker_port = port;
  cfg.keepalive_sec = sys_mqtt_client_get_keepalive(client);

  const char *cid = sys_mqtt_client_get_client_id(client);
  if (cid != NULL) {
    size_t cid_len = strlen(cid);
    if (cid_len >= sizeof(cfg.client_id)) {
      cid_len = sizeof(cfg.client_id) - 1u;
    }
    memcpy(cfg.client_id, cid, cid_len);
  }

  return cmd_reply(out, &cfg, sizeof(cfg));
}

ROUTER_WRITE(MQTT, OP_CONFIG)
{
  sys_mqtt_client_t *client = NULL;
  ERR_TRY(require_client(&client));
  ERR_CHECK(memchr(args->broker_host, '\0', sizeof(args->broker_host)) != NULL &&
                memchr(args->client_id, '\0', sizeof(args->client_id)) != NULL,
            ERR_MQTT_BAD_ARG);

  ERR_TRY(sys_mqtt_provider_set_broker(args->broker_host, args->broker_port));
  ERR_TRY(sys_mqtt_client_set_keepalive(client, args->keepalive_sec));

  if (args->client_id[0] != '\0') {
    size_t cid_len = strlen(args->client_id);
    ERR_CHECK(cid_len < sizeof(client->client_id), ERR_MQTT_BAD_ARG);
    memset(client->client_id, 0, sizeof(client->client_id));
    memcpy(client->client_id, args->client_id, cid_len + 1u);
  }

  return NULL;
}

ROUTER_WRITE(MQTT, OP_CONNECT)
{
  return sys_mqtt_provider_connect();
}

ROUTER_WRITE(MQTT, OP_DISCONNECT)
{
  return sys_mqtt_provider_disconnect();
}

static const router_op_t k_ops[] = {
    ROUTER_ENTRY_R(MQTT, OP_STATUS),
    ROUTER_ENTRY(MQTT, OP_CONFIG),
    ROUTER_ENTRY_W(MQTT, OP_CONNECT),
    ROUTER_ENTRY_W(MQTT, OP_DISCONNECT),
};

ROUTER_MODULE(sys_mqtt_router, k_ops)
ROUTER_MODULE_REGISTER(MODULE_ID_MQTT, sys_mqtt_router)
