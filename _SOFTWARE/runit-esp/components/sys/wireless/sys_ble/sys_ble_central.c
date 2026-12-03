#include <stdlib.h>
#include <string.h>

#include "esp_log.h"
#include "host/ble_hs.h"
#include "host/ble_uuid.h"
#include "sdkconfig.h"
#include "sys_ble_internal.h"
#include "utils.h"

#define TAG __FILE_NAME__

#define ATT_HDR                 3u
#define SEND_POLL_MS            2u
#define NOMEM_RETRY_MS          10u
#define SCAN_DEFAULT_MS         3000u
#define SCAN_MAX_MS             10000u
#define SCAN_MAX_PEERS          16u
#define SCAN_NAME_MAX           16u
#define CENTRAL_CONN_TIMEOUT_MS 4000u
#define CENTRAL_RECONNECT_MS    1000u
#define UUID_CCCD               0x2902u
#define CONN_SCAN_ITVL          0x0060u  // 60 ms
#define CONN_SCAN_WINDOW        0x0010u  // 10 ms (fits between 15 ms concurrent peripheral events)
#define CONN_ITVL_MIN           12u      // 15 ms (1.25 ms units)
#define CONN_ITVL_MAX           24u      // 30 ms
#define CONN_TIMEOUT_UNITS      256u     // 2.56 s supervision timeout

typedef struct {
  uint8_t addr_type;
  uint8_t addr[6];
  int8_t rssi;
  char name[SCAN_NAME_MAX];
} scan_peer_t;

static struct {
  bool synced;
  uint8_t own_addr_type;
  uint16_t adv_service;

  // Scan state (protected by g_ble_lock)
  bool scanning;
  uint8_t scan_count;
  scan_peer_t scan_peers[SCAN_MAX_PEERS];

  // Central link state (protected by g_ble_lock)
  bool wanted;
  bool connecting;
  bool connected;
  bool ready;  // GATT discovered and CCCD subscribed
  bool up;     // last state reported to hook
  bool reconnect_pending;
  TickType_t reconnect_at;
  ble_addr_t target;
  uint16_t svc_uuid;
  uint16_t chr_uuid;
  uint16_t telem_uuid;
  uint16_t conn;
  uint16_t mtu;
  uint16_t svc_start;
  uint16_t svc_end;
  uint16_t session_val;
  uint16_t session_end;
  uint16_t session_cccd;
  uint16_t telem_val;
  uint16_t telem_end;
  uint16_t telem_cccd;
  uint8_t disc_prev_kind;  // 1 = session, 2 = telem
  uint16_t tx_size;
  RingbufHandle_t tx;
  ble_frag_t rx;  // host task only
  sys_ble_rx_f cb;
  void* ctx;
} s_cl = {.mtu = BLE_ATT_MTU_DFLT};

static uint8_t s_cl_item[CMD_FRAME_MAX];   // BLE task only
static uint8_t s_cl_pkt[BLE_ATT_MTU_MAX];  // BLE task only
static bool s_cl_tx_err_reported;

static void lock(void) {
  xSemaphoreTake(g_ble_lock, portMAX_DELAY);
}

static void unlock(void) {
  xSemaphoreGive(g_ble_lock);
}

static TickType_t until(bool pending, TickType_t at) {
  const TickType_t left = at - xTaskGetTickCount();
  return !pending ? portMAX_DELAY : (int32_t)left > 0 ? left : 0;
}

void sys_ble_central_on_sync(uint8_t own_addr_type, uint16_t adv_service) {
  lock();
  s_cl.synced = true;
  s_cl.own_addr_type = own_addr_type;
  s_cl.adv_service = adv_service;
  if (s_cl.wanted && !s_cl.connected && !s_cl.connecting) {
    s_cl.reconnect_pending = true;
    s_cl.reconnect_at = xTaskGetTickCount();
  }
  unlock();
  sys_ble_wake();
}

/* ----------------------------------------------------------------------------
 * Scan (BLE_OP_SCAN)
 * ------------------------------------------------------------------------- */

static bool has_adv_service(const struct ble_hs_adv_fields* fields, uint16_t uuid) {
  for (uint8_t i = 0; i < fields->num_uuids16; i++) {
    if (fields->uuids16[i].value == uuid) {
      return true;
    }
  }
  return false;
}

static int scan_gap_event(struct ble_gap_event* event, void* arg) {
  (void)arg;
  if (event->type == BLE_GAP_EVENT_DISC) {
    struct ble_hs_adv_fields fields;
    if (ble_hs_adv_parse_fields(&fields, event->disc.data, event->disc.length_data) != 0) {
      return 0;
    }
    lock();
    const uint16_t want = s_cl.adv_service;
    int idx = -1;
    for (uint8_t i = 0; i < s_cl.scan_count; i++) {
      if (s_cl.scan_peers[i].addr_type == event->disc.addr.type &&
          memcmp(s_cl.scan_peers[i].addr, event->disc.addr.val, 6) == 0) {
        idx = i;
        break;
      }
    }
    if (idx < 0 && has_adv_service(&fields, want) && s_cl.scan_count < SCAN_MAX_PEERS) {
      idx = s_cl.scan_count++;
      memset(&s_cl.scan_peers[idx], 0, sizeof(s_cl.scan_peers[idx]));
      s_cl.scan_peers[idx].addr_type = event->disc.addr.type;
      memcpy(s_cl.scan_peers[idx].addr, event->disc.addr.val, 6);
    }
    if (idx >= 0) {
      s_cl.scan_peers[idx].rssi = event->disc.rssi;
      if (fields.name != NULL && fields.name_len > 0) {
        const size_t n = fields.name_len < SCAN_NAME_MAX - 1u ? fields.name_len : SCAN_NAME_MAX - 1u;
        memcpy(s_cl.scan_peers[idx].name, fields.name, n);
        s_cl.scan_peers[idx].name[n] = '\0';
      }
    }
    unlock();
    return 0;
  }
  if (event->type == BLE_GAP_EVENT_DISC_COMPLETE) {
    lock();
    s_cl.scanning = false;
    if (s_cl.wanted && !s_cl.connected && !s_cl.connecting) {
      s_cl.reconnect_pending = true;
      s_cl.reconnect_at = xTaskGetTickCount();
    }
    unlock();
    sys_ble_wake();
    return 0;
  }
  return 0;
}

err_h sys_ble_scan_start(uint16_t duration_ms) {
  lock();
  const bool synced = s_cl.synced;
  const uint8_t own_addr_type = s_cl.own_addr_type;
  const bool was_connecting = s_cl.connecting;
  if (synced) {
    s_cl.connecting = false;
    s_cl.reconnect_pending = false;
    s_cl.scan_count = 0;
    s_cl.scanning = true;
  }
  unlock();
  ERR_CHECK(synced, ERR_BLE_STACK, .rc = BLE_HS_ENOTSYNCED);

  // NimBLE cannot scan while a connect attempt is pending; pause reconnect for the scan window.
  if (was_connecting || ble_gap_conn_active()) {
    (void)ble_gap_conn_cancel();
  }
  if (ble_gap_disc_active()) {
    (void)ble_gap_disc_cancel();
  }
  const uint32_t dur = duration_ms == 0 ? SCAN_DEFAULT_MS : duration_ms > SCAN_MAX_MS ? SCAN_MAX_MS : duration_ms;
  const struct ble_gap_disc_params params = {
      .itvl = BLE_GAP_SCAN_FAST_INTERVAL_MIN,
      .window = BLE_GAP_SCAN_FAST_WINDOW,
      .filter_policy = BLE_HCI_SCAN_FILT_NO_WL,
      .passive = 0,
      .filter_duplicates = 0,
  };
  const int rc = ble_gap_disc(own_addr_type, (int32_t)dur, &params, scan_gap_event, NULL);
  if (rc != 0) {
    lock();
    s_cl.scanning = false;
    if (s_cl.wanted && !s_cl.connected && !s_cl.connecting) {
      s_cl.reconnect_pending = true;
      s_cl.reconnect_at = xTaskGetTickCount();
    }
    unlock();
    sys_ble_wake();
    return ERR_NEW(ERR_BLE_STACK, .rc = rc);
  }
  return NULL;
}

err_h sys_ble_scan_read(cmd_out_t* out) {
  scan_peer_t copy[SCAN_MAX_PEERS];
  uint8_t count = 0;
  uint8_t scanning = 0;
  lock();
  scanning = s_cl.scanning ? 1u : 0u;
  count = s_cl.scan_count;
  if (count > 0) {
    memcpy(copy, s_cl.scan_peers, count * sizeof(copy[0]));
  }
  unlock();
  const uint8_t hdr[2] = {scanning, count};
  ERR_TRY(cmd_append(out, hdr, sizeof(hdr)));
  for (uint8_t i = 0; i < count; i++) {
    uint8_t row[8 + SCAN_NAME_MAX] = {0};
    row[0] = copy[i].addr_type;
    memcpy(row + 1, copy[i].addr, 6);
    row[7] = (uint8_t)copy[i].rssi;
    memcpy(row + 8, copy[i].name, SCAN_NAME_MAX);
    ERR_TRY(cmd_append(out, row, sizeof(row)));
  }
  return NULL;
}

/* ----------------------------------------------------------------------------
 * Central GATT discovery & subscription (host task)
 * ------------------------------------------------------------------------- */

static void central_fail(uint16_t conn) {
  (void)ble_gap_terminate(conn, BLE_ERR_REM_USER_CONN_TERM);
}

static void mark_ready(uint16_t conn) {
  xSemaphoreTake(g_ble_calls, portMAX_DELAY);
  lock();
  sys_ble_rx_f cb = NULL;
  void* ctx = NULL;
  if (s_cl.wanted && s_cl.connected && s_cl.conn == conn && !s_cl.ready && s_cl.cb != NULL) {
    s_cl.ready = true;
    s_cl.up = true;
    cb = s_cl.cb;
    ctx = s_cl.ctx;
  }
  unlock();
  if (cb != NULL) {
    ESP_LOGI(TAG, "central ready (conn %u, MTU %u)", conn, s_cl.mtu);
    cb(ctx, NULL, 1u);
  }
  xSemaphoreGive(g_ble_calls);
  sys_ble_wake();
}

static int on_sub_telem(uint16_t conn, const struct ble_gatt_error* error, struct ble_gatt_attr* attr, void* arg) {
  (void)attr;
  (void)arg;
  if (error->status != 0) {
    ESP_LOGW(TAG, "central telemetry subscribe failed: %d", error->status);
  }
  mark_ready(conn);
  return 0;
}

static int on_sub_session(uint16_t conn, const struct ble_gatt_error* error, struct ble_gatt_attr* attr, void* arg) {
  (void)attr;
  (void)arg;
  if (error->status != 0) {
    ESP_LOGW(TAG, "central session subscribe failed: %d", error->status);
    central_fail(conn);
    return 0;
  }
  lock();
  const uint16_t telem_cccd = (s_cl.connected && s_cl.conn == conn) ? s_cl.telem_cccd : 0u;
  unlock();
  if (telem_cccd != 0) {
    const uint8_t cccd[2] = {0x01, 0x00};
    if (ble_gattc_write_flat(conn, telem_cccd, cccd, sizeof(cccd), on_sub_telem, NULL) == 0) {
      return 0;
    }
  }
  mark_ready(conn);
  return 0;
}

static void subscribe_session(uint16_t conn) {
  lock();
  const uint16_t session_cccd = (s_cl.connected && s_cl.conn == conn) ? s_cl.session_cccd : 0u;
  unlock();
  if (session_cccd == 0) {
    central_fail(conn);
    return;
  }
  const uint8_t cccd[2] = {0x01, 0x00};
  if (ble_gattc_write_flat(conn, session_cccd, cccd, sizeof(cccd), on_sub_session, NULL) != 0) {
    central_fail(conn);
  }
}

static int on_disc_telem_dsc(uint16_t conn, const struct ble_gatt_error* error, uint16_t chr_val_handle,
                             const struct ble_gatt_dsc* dsc, void* arg) {
  (void)chr_val_handle;
  (void)arg;
  if (error->status == 0 && dsc != NULL) {
    if (ble_uuid_u16(&dsc->uuid.u) == UUID_CCCD) {
      lock();
      if (s_cl.connected && s_cl.conn == conn) {
        s_cl.telem_cccd = dsc->handle;
      }
      unlock();
    }
    return 0;
  }
  subscribe_session(conn);
  return 0;
}

static int on_disc_session_dsc(uint16_t conn, const struct ble_gatt_error* error, uint16_t chr_val_handle,
                               const struct ble_gatt_dsc* dsc, void* arg) {
  (void)chr_val_handle;
  (void)arg;
  if (error->status == 0 && dsc != NULL) {
    if (ble_uuid_u16(&dsc->uuid.u) == UUID_CCCD) {
      lock();
      if (s_cl.connected && s_cl.conn == conn) {
        s_cl.session_cccd = dsc->handle;
      }
      unlock();
    }
    return 0;
  }
  if (error->status != BLE_HS_EDONE) {
    central_fail(conn);
    return 0;
  }
  lock();
  const bool ok = s_cl.connected && s_cl.conn == conn && s_cl.session_cccd != 0;
  const uint16_t tv = s_cl.telem_val;
  const uint16_t te = s_cl.telem_end;
  unlock();
  if (!ok) {
    central_fail(conn);
    return 0;
  }
  if (tv != 0 && tv < te && ble_gattc_disc_all_dscs(conn, tv, te, on_disc_telem_dsc, NULL) == 0) {
    return 0;
  }
  subscribe_session(conn);
  return 0;
}

static int on_disc_chr(uint16_t conn, const struct ble_gatt_error* error, const struct ble_gatt_chr* chr, void* arg) {
  (void)arg;
  if (error->status == 0 && chr != NULL) {
    const uint16_t u16 = ble_uuid_u16(&chr->uuid.u);
    lock();
    if (s_cl.connected && s_cl.conn == conn) {
      if (s_cl.disc_prev_kind == 1u && chr->def_handle > 0) {
        s_cl.session_end = (uint16_t)(chr->def_handle - 1u);
      } else if (s_cl.disc_prev_kind == 2u && chr->def_handle > 0) {
        s_cl.telem_end = (uint16_t)(chr->def_handle - 1u);
      }
      if (u16 == s_cl.chr_uuid) {
        s_cl.session_val = chr->val_handle;
        s_cl.session_end = s_cl.svc_end;
        s_cl.disc_prev_kind = 1u;
      } else if (s_cl.telem_uuid != 0 && u16 == s_cl.telem_uuid) {
        s_cl.telem_val = chr->val_handle;
        s_cl.telem_end = s_cl.svc_end;
        s_cl.disc_prev_kind = 2u;
      } else {
        s_cl.disc_prev_kind = 0u;
      }
    }
    unlock();
    return 0;
  }
  if (error->status != BLE_HS_EDONE) {
    central_fail(conn);
    return 0;
  }
  lock();
  const bool ok = s_cl.connected && s_cl.conn == conn && s_cl.session_val != 0 && s_cl.session_val < s_cl.session_end;
  const uint16_t sv = s_cl.session_val;
  const uint16_t se = s_cl.session_end;
  unlock();
  if (!ok || ble_gattc_disc_all_dscs(conn, sv, se, on_disc_session_dsc, NULL) != 0) {
    central_fail(conn);
  }
  return 0;
}

static int on_disc_svc(uint16_t conn, const struct ble_gatt_error* error, const struct ble_gatt_svc* svc, void* arg) {
  (void)arg;
  if (error->status == 0 && svc != NULL) {
    lock();
    if (s_cl.connected && s_cl.conn == conn) {
      s_cl.svc_start = svc->start_handle;
      s_cl.svc_end = svc->end_handle;
    }
    unlock();
    return 0;
  }
  if (error->status != BLE_HS_EDONE) {
    central_fail(conn);
    return 0;
  }
  lock();
  const bool ok = s_cl.connected && s_cl.conn == conn && s_cl.svc_start != 0;
  const uint16_t start = s_cl.svc_start;
  const uint16_t end = s_cl.svc_end;
  s_cl.disc_prev_kind = 0;
  unlock();
  if (!ok || ble_gattc_disc_all_chrs(conn, start, end, on_disc_chr, NULL) != 0) {
    central_fail(conn);
  }
  return 0;
}

static int on_mtu(uint16_t conn, const struct ble_gatt_error* error, uint16_t mtu, void* arg) {
  (void)arg;
  lock();
  const bool ok = s_cl.connected && s_cl.conn == conn;
  const uint16_t svc_uuid = s_cl.svc_uuid;
  if (ok) {
    const uint16_t cur = error->status == 0 && mtu >= BLE_ATT_MTU_DFLT ? mtu : ble_att_mtu(conn);
    s_cl.mtu = cur >= BLE_ATT_MTU_DFLT ? cur : BLE_ATT_MTU_DFLT;
  }
  unlock();
  if (!ok) {
    return 0;
  }
  const ble_uuid16_t uuid = BLE_UUID16_INIT(svc_uuid);
  if (ble_gattc_disc_svc_by_uuid(conn, &uuid.u, on_disc_svc, NULL) != 0) {
    central_fail(conn);
  }
  return 0;
}

/* ----------------------------------------------------------------------------
 * Central GAP events (host task)
 * ------------------------------------------------------------------------- */

static int central_gap_event(struct ble_gap_event* event, void* arg) {
  (void)arg;
  switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
      if (event->connect.status == 0) {
        const uint16_t conn = event->connect.conn_handle;
        lock();
        const bool wanted = s_cl.wanted;
        s_cl.connecting = false;
        if (wanted) {
          s_cl.connected = true;
          s_cl.ready = false;
          s_cl.conn = conn;
          const uint16_t mtu = ble_att_mtu(conn);
          s_cl.mtu = mtu >= BLE_ATT_MTU_DFLT ? mtu : BLE_ATT_MTU_DFLT;
          s_cl.svc_start = 0;
          s_cl.svc_end = 0;
          s_cl.session_val = 0;
          s_cl.session_end = 0;
          s_cl.session_cccd = 0;
          s_cl.telem_val = 0;
          s_cl.telem_end = 0;
          s_cl.telem_cccd = 0;
          s_cl.disc_prev_kind = 0;
          s_cl.rx.active = false;
        }
        unlock();
        if (!wanted) {
          central_fail(conn);
          return 0;
        }
        ESP_LOGI(TAG, "central connected (handle %u)", conn);
        if (ble_gattc_exchange_mtu(conn, on_mtu, NULL) != 0) {
          central_fail(conn);
        }
      } else {
        lock();
        s_cl.connecting = false;
        if (s_cl.wanted && !s_cl.scanning) {
          s_cl.reconnect_pending = true;
          s_cl.reconnect_at = xTaskGetTickCount() + MSEC(CENTRAL_RECONNECT_MS);
        }
        unlock();
        sys_ble_wake();
      }
      return 0;

    case BLE_GAP_EVENT_DISCONNECT: {
      ESP_LOGI(TAG, "central disconnected (reason 0x%x)", event->disconnect.reason);
      xSemaphoreTake(g_ble_calls, portMAX_DELAY);
      lock();
      const bool was_up = s_cl.up;
      const sys_ble_rx_f cb = s_cl.cb;
      void* ctx = s_cl.ctx;
      s_cl.connected = false;
      s_cl.connecting = false;
      s_cl.ready = false;
      s_cl.up = false;
      s_cl.conn = 0;
      s_cl.mtu = BLE_ATT_MTU_DFLT;
      s_cl.rx.active = false;
      if (s_cl.tx != NULL) {
        u_ringbuf_clear(s_cl.tx);
      }
      if (s_cl.wanted && !s_cl.scanning) {
        s_cl.reconnect_pending = true;
        s_cl.reconnect_at = xTaskGetTickCount() + MSEC(CENTRAL_RECONNECT_MS);
      }
      unlock();
      if (was_up && cb != NULL) {
        cb(ctx, NULL, 0u);
      }
      xSemaphoreGive(g_ble_calls);
      sys_ble_wake();
      return 0;
    }

    case BLE_GAP_EVENT_NOTIFY_RX: {
      uint8_t buf[BLE_ATT_ATTR_MAX_LEN];
      uint32_t len = OS_MBUF_PKTLEN(event->notify_rx.om);
      if (len == 0 || len > sizeof(buf)) {
        return 0;
      }
      os_mbuf_copydata(event->notify_rx.om, 0, (int)len, buf);

      xSemaphoreTake(g_ble_calls, portMAX_DELAY);
      lock();
      const bool active = s_cl.connected && s_cl.conn == event->notify_rx.conn_handle && s_cl.ready && s_cl.cb != NULL;
      const bool is_session = active && event->notify_rx.attr_handle == s_cl.session_val;
      const bool is_telem = active && s_cl.telem_val != 0 && event->notify_rx.attr_handle == s_cl.telem_val;
      const sys_ble_rx_f cb = s_cl.cb;
      void* ctx = s_cl.ctx;
      const uint16_t chr_uuid = s_cl.chr_uuid;
      unlock();
      if (is_session) {
        len = sys_ble_frag_rx(&s_cl.rx, chr_uuid, buf, len);
        if (len > 0) {
          cb(ctx, s_cl.rx.buf, len);
        }
      } else if (is_telem) {
        cb(ctx, buf, len);
      }
      xSemaphoreGive(g_ble_calls);
      return 0;
    }

    case BLE_GAP_EVENT_MTU:
      lock();
      if (s_cl.connected && s_cl.conn == event->mtu.conn_handle && event->mtu.value >= BLE_ATT_MTU_DFLT) {
        s_cl.mtu = event->mtu.value;
      }
      unlock();
      return 0;

    case BLE_GAP_EVENT_CONN_UPDATE_REQ:
      // Keep central interval >= CONN_ITVL_MIN so slave does not starve the concurrent peripheral (app) link.
      if (event->conn_update_req.peer_params != NULL && event->conn_update_req.self_params != NULL) {
        *event->conn_update_req.self_params = *event->conn_update_req.peer_params;
        if (event->conn_update_req.self_params->itvl_min < CONN_ITVL_MIN) {
          event->conn_update_req.self_params->itvl_min = CONN_ITVL_MIN;
        }
        if (event->conn_update_req.self_params->itvl_max < CONN_ITVL_MAX) {
          event->conn_update_req.self_params->itvl_max = CONN_ITVL_MAX;
        }
      }
      return 0;

    default:
      return 0;
  }
}

/* ----------------------------------------------------------------------------
 * Open, close, send, and BLE task step
 * ------------------------------------------------------------------------- */

err_h sys_ble_central_open(uint8_t addr_type, const uint8_t addr[6], uint16_t svc, uint16_t chr, uint16_t telem,
                           uint16_t tx_bytes, sys_ble_rx_f cb, void* ctx) {
  ERR_CHECK(addr != NULL && svc != 0 && chr != 0 && tx_bytes > 0 && cb != NULL, ERR_BAD_ARG);
  RingbufHandle_t tx = xRingbufferCreate(tx_bytes, RINGBUF_TYPE_NOSPLIT);
  SYS_BLE_CHECK_MEM(tx != NULL, chr, tx_bytes);

  lock();
  const bool busy = s_cl.wanted || s_cl.cb != NULL;
  if (!busy) {
    s_cl.wanted = true;
    s_cl.target.type = addr_type;
    memcpy(s_cl.target.val, addr, 6);
    s_cl.svc_uuid = svc;
    s_cl.chr_uuid = chr;
    s_cl.telem_uuid = telem;
    s_cl.tx_size = tx_bytes;
    s_cl.tx = tx;
    s_cl.cb = cb;
    s_cl.ctx = ctx;
    s_cl.up = false;
    s_cl.ready = false;
    if (s_cl.synced && !s_cl.connected && !s_cl.connecting && !s_cl.scanning) {
      s_cl.reconnect_pending = true;
      s_cl.reconnect_at = xTaskGetTickCount();
    }
  }
  unlock();
  if (busy) {
    vRingbufferDelete(tx);
    return ERR_NEW(ERR_BLE_HOOK, .uuid = chr);
  }
  sys_ble_wake();
  return NULL;
}

void sys_ble_central_close(void* ctx) {
  lock();
  if (s_cl.ctx != ctx) {
    unlock();
    return;
  }
  const bool was_conn = s_cl.connected;
  const uint16_t conn = s_cl.conn;
  const bool was_connecting = s_cl.connecting;
  RingbufHandle_t tx = s_cl.tx;
  s_cl.wanted = false;
  s_cl.connecting = false;
  s_cl.ready = false;
  s_cl.up = false;
  s_cl.reconnect_pending = false;
  s_cl.cb = NULL;
  s_cl.ctx = NULL;
  s_cl.tx = NULL;
  unlock();

  // Wait for any hook callback in flight before returning to provider remove.
  xSemaphoreTake(g_ble_calls, portMAX_DELAY);
  xSemaphoreGive(g_ble_calls);

  if (was_connecting || ble_gap_conn_active()) {
    (void)ble_gap_conn_cancel();
  }
  if (was_conn) {
    (void)ble_gap_terminate(conn, BLE_ERR_REM_USER_CONN_TERM);
  }
  if (tx != NULL) {
    vRingbufferDelete(tx);
  }
}

static bool spare_refused(void) {
  const uint32_t frames = s_cl.tx_size / (CMD_FRAME_MAX + 8u);
  UBaseType_t waiting = 0;
  vRingbufferGetInfo(s_cl.tx, NULL, NULL, NULL, NULL, &waiting);
  return (waiting + 1u) * 2u > frames;
}

err_h sys_ble_central_send(cmd_in_t data, uint8_t flags, uint32_t wait_ms) {
  const TickType_t start = xTaskGetTickCount();
  while (data.len > 0) {
    err_h err = NULL;
    bool full = false;
    uint16_t uuid = 0;
    lock();
    uuid = s_cl.chr_uuid;
    if (!s_cl.ready || s_cl.tx == NULL) {
      data.len = 0;  // not connected/subscribed: dropped
    } else {
      size_t max = xRingbufferGetMaxItemSize(s_cl.tx);
      max = max < CMD_FRAME_MAX ? max : CMD_FRAME_MAX;
      if (data.len > max) {
        err = ERR_NEW(ERR_BLE_TOO_LONG, .uuid = uuid, .len = (uint16_t)data.len, .max = (uint16_t)max);
      } else if ((flags & CMD_SEND_SPARE) && spare_refused()) {
        err = ERR_NEW(ERR_BLE_TX_FULL, .uuid = uuid, .len = (uint16_t)data.len);
      } else {
        full = xRingbufferSend(s_cl.tx, data.data, data.len, NO_WAIT) != pdTRUE;
      }
    }
    unlock();
    ERR_TRY(err);
    ERR_CHECK(!full || xTaskGetTickCount() - start < MSEC(wait_ms), ERR_BLE_TX_FULL, .uuid = uuid,
              .len = (uint16_t)data.len);
    sys_ble_wake();
    if (!full) {
      return NULL;
    }
    vTaskDelay(MSEC(SEND_POLL_MS));
  }
  return NULL;
}

TickType_t sys_ble_central_wait(void) {
  lock();
  const TickType_t w = until(s_cl.reconnect_pending && s_cl.wanted && s_cl.synced && !s_cl.connected && !s_cl.connecting && !s_cl.scanning,
                             s_cl.reconnect_at);
  unlock();
  return w;
}

static bool central_write_pkt(uint16_t conn, uint16_t val_handle, uint32_t len) {
  int rc;
  while ((rc = ble_gattc_write_no_rsp_flat(conn, val_handle, s_cl_pkt, (uint16_t)len)) == BLE_HS_ENOMEM) {
    vTaskDelay(MSEC(NOMEM_RETRY_MS));
    lock();
    const bool same = s_cl.connected && s_cl.ready && s_cl.conn == conn;
    unlock();
    if (!same) {
      s_cl_tx_err_reported = false;
      return false;
    }
  }
  if (rc == 0 || rc == BLE_HS_ENOTCONN) {
    s_cl_tx_err_reported = false;
  } else if (!s_cl_tx_err_reported) {
    s_cl_tx_err_reported = true;
    err_report(ERR_NEW(ERR_BLE_STACK, .rc = rc));
  }
  return rc == 0;
}

static void central_send_item(uint16_t conn, uint16_t val_handle, uint16_t room, uint32_t len) {
  const uint32_t chunk = room - 1u;
  uint8_t count = 0;
  for (uint32_t off = 0; off < len; count++) {
    const uint32_t n = len - off < chunk ? len - off : chunk;
    s_cl_pkt[0] = (uint8_t)((off == 0 ? SYS_BLE_FRAG_FIRST : 0u) | (off + n == len ? SYS_BLE_FRAG_LAST : 0u) |
                            (count & SYS_BLE_FRAG_COUNT_MASK));
    memcpy(s_cl_pkt + 1u, s_cl_item + off, n);
    if (!central_write_pkt(conn, val_handle, n + 1u)) {
      return;
    }
    off += n;
  }
}

void sys_ble_central_step(void) {
  // 1. Start (re)connect when due.
  lock();
  const bool start_conn = s_cl.synced && s_cl.wanted && !s_cl.connected && !s_cl.connecting && !s_cl.scanning &&
                          s_cl.reconnect_pending && until(true, s_cl.reconnect_at) == 0;
  ble_addr_t target = s_cl.target;
  uint8_t own_addr_type = s_cl.own_addr_type;
  if (start_conn) {
    s_cl.reconnect_pending = false;
    s_cl.connecting = true;
  }
  unlock();

  if (start_conn) {
    const struct ble_gap_conn_params params = {
        .scan_itvl = CONN_SCAN_ITVL,
        .scan_window = CONN_SCAN_WINDOW,
        .itvl_min = CONN_ITVL_MIN,
        .itvl_max = CONN_ITVL_MAX,
        .latency = 0,
        .supervision_timeout = CONN_TIMEOUT_UNITS,
        .min_ce_len = 0,
        .max_ce_len = 0,
    };
    const int rc = ble_gap_connect(own_addr_type, &target, CENTRAL_CONN_TIMEOUT_MS, &params, central_gap_event, NULL);
    if (rc != 0) {
      ESP_LOGW(TAG, "ble_gap_connect rc=%d", rc);
      lock();
      s_cl.connecting = false;
      if (s_cl.wanted && !s_cl.scanning) {
        s_cl.reconnect_pending = true;
        s_cl.reconnect_at = xTaskGetTickCount() + MSEC(CENTRAL_RECONNECT_MS);
      }
      unlock();
    }
  }

  // 2. Drain queued TX frames onto the central link.
  uint32_t burst = 0;
  while (true) {
    uint32_t len = 0;
    uint16_t conn = 0;
    uint16_t val_handle = 0;
    uint16_t room = 0;
    lock();
    if (s_cl.ready && s_cl.connected && s_cl.tx != NULL && s_cl.session_val != 0) {
      size_t size = 0;
      void* item = xRingbufferReceive(s_cl.tx, &size, NO_WAIT);
      if (item != NULL) {
        memcpy(s_cl_item, item, size);
        vRingbufferReturnItem(s_cl.tx, item);
        len = (uint32_t)size;
        conn = s_cl.conn;
        val_handle = s_cl.session_val;
        room = (uint16_t)(s_cl.mtu - ATT_HDR);
      }
    }
    unlock();
    if (len == 0) {
      break;
    }
    central_send_item(conn, val_handle, room, len);
    if ((++burst & 15u) == 0u) {
      vTaskDelay(1);
    }
  }
}
