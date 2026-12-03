#pragma once

/* Shared by the sources of sys_ble: the registry (sys_ble.c), NimBLE (sys_ble_stack.c) and the router. */

#include "freertos/FreeRTOS.h"
#include "freertos/ringbuf.h"
#include "freertos/semphr.h"
#include "host/ble_gatt.h"
#include "sys_ble.h"
#include "sys_ble_router.h"

/** A frame being joined from its packets (a framed characteristic the peer writes). */
typedef struct {
  uint8_t buf[CMD_FRAME_MAX];
  uint32_t len;
  uint8_t expected;  // the counter of the next packet
  bool active;       // inside a frame
} ble_frag_t;

typedef struct ble_char {
  uint16_t uuid;
  uint8_t flags;          // SYS_BLE_CHR_*
  uint16_t tx_size;       // its TX buffer's bytes
  char* name;             // NULL = none
  uint16_t val_handle;    // set by NimBLE when its service is registered
  bool subscribed;        // the client takes its notifications
  RingbufHandle_t tx;     // NULL = no TX
  ble_frag_t* rx;         // framed and written by the peer
  sys_ble_rx_f cb;        // the hook, NULL = none
  void* ctx;
  bool up;                // the state the hook was last told
  bool adding;            // until its service is next (re)compiled
  bool removing;          // gone for lookups; freed at the next sync (NimBLE still points at it)
  struct ble_char* next;
} ble_char_t;

typedef struct ble_svc {
  uint16_t uuid;
  bool primary;
  bool locked;     // the board's own: no change, no removal
  bool registered; // live in NimBLE
  bool removing;   // deleted at the next sync, invisible to lookups
  bool dirty;      // characteristics changed while live: rebuilt at the next sync
  ble_char_t* chars;
  struct ble_gatt_svc_def* def;  // owned after a run-time (re)add
  struct ble_svc* next;
} ble_svc_t;

typedef struct {
  ble_svc_t* services;
  bool connected;
  uint16_t conn;
  uint16_t mtu;
  bool apply_pending;
  TickType_t apply_at;
  bool mute;               // connected and the client has written nothing yet
  TickType_t mute_until;   // then the BLE task drops it (CONFIG_SYS_BLE_FIRST_WRITE_MS)
} ble_t;

extern ble_t g_ble;
extern SemaphoreHandle_t g_ble_lock;   // the registry and g_ble; released around NimBLE calls that wait on the host
extern SemaphoreHandle_t g_ble_calls;  // held while a hook is called, taken before g_ble_lock
extern SemaphoreHandle_t g_ble_wake;   // wakes the BLE task

/* sys_ble.c: the router's reads and shared helpers */
MUST_USE err_h sys_ble_status(sys_ble_status_t* out);
/** The LIST answer (sys_ble_router.h). */
MUST_USE err_h sys_ble_list(cmd_out_t* out);
/** Reassembles one fragment of a framed characteristic into `rx`; returns full frame length on LAST, else 0. */
uint32_t sys_ble_frag_rx(ble_frag_t* rx, uint16_t uuid, const uint8_t* data, uint32_t len);
/** Wakes the BLE task. */
void sys_ble_wake(void);

/* sys_ble_central.c: central link and scan */
void sys_ble_central_on_sync(uint8_t own_addr_type, uint16_t adv_service);
TickType_t sys_ble_central_wait(void);
void sys_ble_central_step(void);
MUST_USE err_h sys_ble_scan_start(uint16_t duration_ms);
MUST_USE err_h sys_ble_scan_read(cmd_out_t* out);

/* sys_ble_stack.c: persisted BLE advertising name */
MUST_USE err_h sys_ble_name_get(sys_ble_name_t* out);
MUST_USE err_h sys_ble_name_set(const sys_ble_name_t* in);

/* sys_ble.c: NimBLE's events (host task) */
void sys_ble_on_connect(uint16_t conn, uint16_t mtu);
void sys_ble_on_disconnect(void);
void sys_ble_on_mtu(uint16_t mtu);
void sys_ble_on_subscribe(uint16_t val_handle, bool subscribed);
/** A peer's write: an ATT error code, 0 when taken. */
int sys_ble_on_write(ble_char_t* c, const uint8_t* data, uint32_t len);
/** The BLE task's loop. */
void sys_ble_task(void* arg);

/* sys_ble_stack.c: the start in three steps (the host does not run until the third: no lock order to keep) */
MUST_USE err_h sys_ble_stack_init(uint16_t adv_service);
MUST_USE err_h sys_ble_stack_add_boot(struct ble_gatt_svc_def* svcs);
MUST_USE err_h sys_ble_stack_run(void);
/** On failure the partial definition stays in `def`: sys_ble_free_defs frees it. */
MUST_USE err_h sys_ble_compile(struct ble_gatt_svc_def* def, ble_svc_t* s);
void sys_ble_free_defs(struct ble_gatt_svc_def* svcs);
MUST_USE err_h sys_ble_stack_add(uint16_t uuid, struct ble_gatt_svc_def* svcs);
MUST_USE err_h sys_ble_stack_delete(uint16_t uuid);
/** One notification / indication: NimBLE's code (BLE_HS_ENOMEM: try again). */
int sys_ble_stack_notify(uint16_t conn, uint16_t val_handle, const uint8_t* data, uint32_t len, bool indicate);
/** Ends the connection from this side (the remote user ended it); NimBLE's code. */
int sys_ble_stack_terminate(uint16_t conn);

#define SYS_BLE_CHECK_MEM(cond, uuid_, size_)                                                           \
  do {                                                                                                  \
    if (!(cond)) {                                                                                      \
      return ERR_WRAP(ERR_NEW(ERR_NO_MEM, .size = (uint32_t)(size_)), ERR_BLE_UUID, .uuid = (uuid_));   \
    }                                                                                                   \
  } while (0)
