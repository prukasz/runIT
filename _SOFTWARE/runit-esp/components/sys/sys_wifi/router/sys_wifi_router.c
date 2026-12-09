#include "sys_wifi_router.h"

#include <string.h>

static err_h require_wifi(sys_wifi_t **out_wifi)
{
  sys_wifi_t *wifi = sys_wifi_get_default();
  ERR_CHECK(wifi != NULL, ERR_WIFI_BAD_STATE, .state = (uint8_t)SYS_WIFI_STATE_RESET);
  *out_wifi = wifi;
  return NULL;
}

ROUTER_READ(WIFI, OP_STATUS)
{
  sys_wifi_t *wifi = NULL;
  ERR_TRY(require_wifi(&wifi));

  sys_wifi_status_t st;
  memset(&st, 0, sizeof(st));
  st.state = (uint8_t)sys_wifi_get_state(wifi);
  st.ip_acquired = sys_wifi_is_ip_acquired(wifi) ? 1u : 0u;
  st.last_error = sys_wifi_get_last_error(wifi);

  err_h ip_err = sys_wifi_get_ip(wifi, st.ip, sizeof(st.ip));
  if (ip_err != NULL) {
    err_free(ip_err);
  }
  err_h ssid_err = sys_wifi_get_ssid(wifi, st.ssid, sizeof(st.ssid));
  if (ssid_err != NULL) {
    err_free(ssid_err);
  }

  return cmd_reply(out, &st, sizeof(st));
}

ROUTER_READ(WIFI, OP_CONFIG)
{
  sys_wifi_t *wifi = NULL;
  ERR_TRY(require_wifi(&wifi));

  sys_wifi_config_t cfg;
  memset(&cfg, 0, sizeof(cfg));
  err_h ssid_err = sys_wifi_get_ssid(wifi, cfg.ssid, sizeof(cfg.ssid));
  if (ssid_err != NULL) {
    err_free(ssid_err);
  }

  return cmd_reply(out, &cfg, sizeof(cfg));
}

ROUTER_WRITE(WIFI, OP_CONFIG)
{
  sys_wifi_t *wifi = NULL;
  ERR_TRY(require_wifi(&wifi));
  ERR_CHECK(memchr(args->ssid, '\0', sizeof(args->ssid)) != NULL &&
                memchr(args->password, '\0', sizeof(args->password)) != NULL,
            ERR_WIFI_BAD_ARG);
  return sys_wifi_configure(wifi, args->ssid, args->password);
}

ROUTER_WRITE(WIFI, OP_CONNECT)
{
  sys_wifi_t *wifi = NULL;
  ERR_TRY(require_wifi(&wifi));
  return sys_wifi_connect(wifi);
}

ROUTER_WRITE(WIFI, OP_DISCONNECT)
{
  sys_wifi_t *wifi = NULL;
  ERR_TRY(require_wifi(&wifi));
  return sys_wifi_disconnect(wifi);
}

static const router_op_t k_ops[] = {
    ROUTER_ENTRY_R(WIFI, OP_STATUS),
    ROUTER_ENTRY(WIFI, OP_CONFIG),
    ROUTER_ENTRY_W(WIFI, OP_CONNECT),
    ROUTER_ENTRY_W(WIFI, OP_DISCONNECT),
};

ROUTER_MODULE(sys_wifi_router, k_ops)
ROUTER_MODULE_REGISTER(MODULE_ID_WIFI, sys_wifi_router)
