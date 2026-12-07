#include "vm_screen_adapter.h"

#include <stdbool.h>
#include <string.h>

#include "cmd.h"
#include "router_queue.h"
#include "sdkconfig.h"
#include "sys_screen.h"
#include "sys_screen_router.h"
#include "sys_session.h"
#include "vm_exec.h"
#include "vm_obj.h"

ERR_MODULE_DEFINE(MODULE_ID_VM_SCREEN, ERR_VM_SCREEN_MAP)

_Static_assert(CONFIG_VM_SCREEN_BINDS_MAX <= UINT8_MAX, "an error and a call's ctx carry it in a u8");

/* A SET as sys_screen's router takes it: [MODULE_ID_SCREEN][write][OP_SET][sys_screen_set_t][the value's bytes]. */
#define SET_HEAD (3u + sizeof(sys_screen_set_t))
_Static_assert(SET_HEAD + VM_SCREEN_VALUE_MAX <= CMD_DATA_MAX + 1u, "a SET is one request");

typedef struct {
  uint16_t src;              // the VM object, or the template's index (is_template)
  uint16_t idx;              // the object's element; unused for a template
  uint8_t board;             // the screen's board: CMD_SRC_SELF this one, else a board of a session
  uint8_t widget_id;
  uint8_t prop;
  uint8_t every       : 1;   // VM_SCREEN_MODE_EVERY, else LATEST
  uint8_t is_template : 1;   // src is a template's index, else a VM object
  uint8_t dirty       : 1;   // changed since its last SET went out (set on bind for the initial value)
} bind_t;

/* The table: bound on the router's task, sampled on the VM's, dropped under the program barrier. */
static bind_t s_binds[CONFIG_VM_SCREEN_BINDS_MAX];
static uint32_t s_binds_n;
static uint32_t s_unseen_pass;  // the first VM pass whose changes the sample has not seen yet
U_MUTEX_DEFINE(vm_screen_mutex);

/* What the answers share, without the mutex (atomic): they come on the router's tasks. */
static uint8_t s_waiting[CONFIG_VM_SCREEN_BINDS_MAX];  // a LATEST binding's SET is on its way: no other is sent
static uint32_t s_calls;                                // SETs on their way, of every binding
static uint16_t s_program_gen;                          // moves on at each reset: an older SET's answer frees nothing

#define CALL_CTX(i, gen) ((void *)(uintptr_t)((uint32_t)(i) | ((uint32_t)(gen) << 8)))

/* ---- bindings -------------------------------------------------------------------------------------------------- */

// Room for one more binding, of `prop` of widget `widget_id` on `board`: no binding sets it yet, the table is not full.
// Under the mutex.
static err_h bind_room(uint8_t board, uint8_t widget_id, uint8_t prop) {
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    const bind_t *b = &s_binds[i];
    ERR_CHECK(b->board != board || b->widget_id != widget_id || b->prop != prop, ERR_VM_SCREEN_BIND_TAKEN,
              .widget_id = widget_id, .prop = prop);
  }
  ERR_CHECK(s_binds_n < CONFIG_VM_SCREEN_BINDS_MAX, ERR_VM_SCREEN_BINDS_FULL, .widget_id = widget_id,
            .max = CONFIG_VM_SCREEN_BINDS_MAX);
  return NULL;
}

err_h vm_screen_adapter_bind(uint16_t obj_id, uint16_t idx, uint8_t board, uint8_t widget_id, uint8_t prop,
                             uint8_t mode) {
  uint8_t size;
  ERR_CHECK(sys_screen_prop_size(prop, &size) && size <= 4u, ERR_VM_SCREEN_PROP, .widget_id = widget_id, .prop = prop);
  ERR_CHECK(mode <= VM_SCREEN_MODE_LAST, ERR_VM_SCREEN_MODE, .widget_id = widget_id, .mode = mode);
  U_MUTEX_GUARD(vm_screen_mutex);
  ERR_TRY(bind_room(board, widget_id, prop));
  s_binds[s_binds_n++] = (bind_t){.src = obj_id, .idx = idx, .board = board, .widget_id = widget_id, .prop = prop,
                                  .every = mode == VM_SCREEN_MODE_EVERY, .dirty = 1u};
  return NULL;
}

err_h vm_screen_adapter_bind_template(uint8_t board, uint8_t widget_id, uint8_t mode, uint8_t slot_n,
                                      const void *data, uint32_t data_len) {
  ERR_CHECK(mode <= VM_SCREEN_MODE_LAST, ERR_VM_SCREEN_MODE, .widget_id = widget_id, .mode = mode);
  const uint32_t slots_bytes = (uint32_t)slot_n * sizeof(vm_screen_slot_t);
  ERR_CHECK(data != NULL && data_len >= slots_bytes, ERR_VM_SCREEN_TEMPLATE, .widget_id = widget_id);
  U_MUTEX_GUARD(vm_screen_mutex);
  ERR_TRY(bind_room(board, widget_id, SYS_SCREEN_PROP_TEXT));
  uint8_t tpl_idx;
  const uint8_t *raw = (const uint8_t *)data;
  ERR_TRY(vm_screen_template_add(widget_id, (const vm_screen_slot_t *)raw, slot_n, &raw[slots_bytes],
                                 data_len - slots_bytes, &tpl_idx));
  s_binds[s_binds_n++] = (bind_t){.src = tpl_idx, .board = board, .widget_id = widget_id,
                                  .prop = SYS_SCREEN_PROP_TEXT, .every = mode == VM_SCREEN_MODE_EVERY,
                                  .is_template = 1u, .dirty = 1u};
  return NULL;
}

void vm_screen_adapter_clear(void) {
  U_MUTEX_GUARD(vm_screen_mutex);
  s_binds_n = 0u;
  s_unseen_pass = 0u;
  vm_screen_template_clear();
  __atomic_fetch_add(&s_program_gen, 1u, __ATOMIC_ACQ_REL);  // the answers still on their way free nothing
  for (uint32_t i = 0u; i < CONFIG_VM_SCREEN_BINDS_MAX; i++) {
    __atomic_store_n(&s_waiting[i], 0u, __ATOMIC_RELEASE);
  }
}

/* ---- the sample: on the VM task, at the end of a pass ---------------------------------------------------------- */

// Whether `b`'s source changed since `from`.
static bool bind_changed(const bind_t *b, uint32_t from) {
  return b->is_template ? vm_screen_template_changed((uint8_t)b->src, from) : vm_screen_value_changed(b->src, from);
}

// The property's bytes of `b`'s value, packed as sys_screen takes them (sys_screen_prop_size). False when it has none:
// no such value, a text for a number or a number for a text, a non-finite or out-of-range float.
static bool bind_encode(const bind_t *b, uint8_t *out, uint32_t *len) {
  if (b->is_template) {
    *len = vm_screen_template_render((uint8_t)b->src, out, VM_SCREEN_VALUE_MAX);
    return true;
  }
  uint8_t type;
  uint8_t vlen;
  const uint8_t *data = vm_screen_value(b->src, b->idx, &type, &vlen);
  if (data == NULL) {
    return false;
  }
  uint8_t size;
  (void)sys_screen_prop_size(b->prop, &size);  // checked on bind (0 or 1..4)
  if (size == 0u) {  // a text
    if (type != VM_OBJ_STR) {
      return false;
    }
    *len = vm_screen_utf8_fit(data, vlen, VM_SCREEN_VALUE_MAX);
    memcpy(out, data, *len);
    return true;
  }
  double x;  // a finite float rounded within u32/i32 range, an integer or a bool as it is
  if (!vm_screen_number(type, data, &x) || x < -2147483648.0 || x >= 4294967296.0) {
    return false;
  }
  const int64_t n = (int64_t)(x < 0.0 ? x - 0.5 : x + 0.5);
  for (uint32_t i = 0u; i < size; i++) {
    out[i] = (uint8_t)((uint64_t)n >> (8u * i));
  }
  *len = size;
  return true;
}

// A SET's answer, on a router task: the binding may send again (what changed meanwhile goes in its next SET). A refused
// SET was reported where it ran, by that board's router.
static err_h on_answer(void *ctx, const cmd_req_t *cmd, uint8_t status, const uint8_t *data, uint32_t len) {
  (void)cmd, (void)status, (void)data, (void)len;
  const uint32_t c = (uint32_t)(uintptr_t)ctx;
  if ((uint16_t)(c >> 8) == __atomic_load_n(&s_program_gen, __ATOMIC_ACQUIRE)) {
    __atomic_store_n(&s_waiting[c & 0xFFu], 0u, __ATOMIC_RELEASE);
  }
  __atomic_fetch_sub(&s_calls, 1u, __ATOMIC_ACQ_REL);
  return NULL;
}

// Sends binding `i`'s value as sys_screen's SET to its board's router. False when it can't go now (every call taken, a
// full queue, no session to its board): it stays dirty, a later pass sends its newest value.
static bool send(uint32_t i, const bind_t *b) {
  uint8_t req[SET_HEAD + VM_SCREEN_VALUE_MAX] = {MODULE_ID_SCREEN, CMD_DIR_WRITE, SCREEN_OP_SET};
  const sys_screen_set_t head = {.id = b->widget_id, .prop = b->prop};
  memcpy(&req[3], &head, sizeof(head));
  uint32_t len;
  if (!bind_encode(b, &req[SET_HEAD], &len)) {
    return true;  // nothing to show: nothing waits
  }
  if (__atomic_add_fetch(&s_calls, 1u, __ATOMIC_ACQ_REL) > CONFIG_VM_SCREEN_CALLS_MAX) {
    __atomic_fetch_sub(&s_calls, 1u, __ATOMIC_ACQ_REL);
    return false;
  }
  if (!b->every) {
    __atomic_store_n(&s_waiting[i], 1u, __ATOMIC_RELEASE);  // before the call: its answer may come at once
  }
  void *ctx = CALL_CTX(i, __atomic_load_n(&s_program_gen, __ATOMIC_ACQUIRE));
  const cmd_in_t set = {req, SET_HEAD + len};
  err_h e = b->board == CMD_SRC_SELF ? router_inject(set, 0u, on_answer, ctx)
                                     : sys_session_request(b->board, set, 0u, 0u, on_answer, ctx);
  if (e != NULL) {
    __atomic_store_n(&s_waiting[i], 0u, __ATOMIC_RELEASE);
    __atomic_fetch_sub(&s_calls, 1u, __ATOMIC_ACQ_REL);
    err_free(e);
    return false;
  }
  return true;
}

void vm_screen_adapter_sample(void) {
  U_MUTEX_GUARD(vm_screen_mutex);
  const uint32_t from = s_unseen_pass;
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    bind_t *b = &s_binds[i];
    if (bind_changed(b, from)) {
      b->dirty = 1u;
    }
    const bool ready = b->every || !__atomic_load_n(&s_waiting[i], __ATOMIC_ACQUIRE);
    if (b->dirty && ready && send(i, b)) {
      b->dirty = 0u;
    }
  }
  s_unseen_pass = g_vm_pass;
}

err_h vm_screen_adapter_init(void) {
  return vm_exec_add_hooks((vm_exec_hooks_t){.sample = vm_screen_adapter_sample, .reset = vm_screen_adapter_clear});
}
