#include "vm_screen_adapter.h"

#include <stdbool.h>
#include <string.h>

#include "sdkconfig.h"
#include "sys_event.h"
#include "sys_screen.h"
#include "vm_exec.h"
#include "vm_obj.h"
#include "vm_screen_events.h"
#include "vm_screen_source.h"

ERR_MODULE_DEFINE(MODULE_ID_VM_SCREEN, ERR_VM_SCREEN_MAP)

_Static_assert(CONFIG_VM_SCREEN_BINDS_MAX <= UINT8_MAX, "an error carries it in a u8");

typedef struct {
  uint16_t src;              // the VM object, or the template's index (is_template)
  uint16_t idx;              // the object's element; unused for a template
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

/* What the UI lane shares, without the mutex (atomic): each binding's state and the program's number. */
#define UI_WAITING  0x01u  // a LATEST SET waits in the UI lane: no other is sent
#define UI_REPORTED 0x02u  // its last set failed and was reported: the next failure is not
static uint8_t s_ui_state[CONFIG_VM_SCREEN_BINDS_MAX];
static uint32_t s_program_gen;  // moves on at each reset; a SET carries it, one of an older program is dropped

/* ---- bindings -------------------------------------------------------------------------------------------------- */

err_h vm_screen_adapter_bind(uint16_t obj_id, uint16_t idx, uint8_t widget_id, uint8_t prop, uint8_t mode) {
  uint8_t size;
  ERR_CHECK(sys_screen_prop_size(prop, &size) && size <= 4u, ERR_VM_SCREEN_PROP, .widget_id = widget_id, .prop = prop);
  ERR_CHECK(mode <= VM_SCREEN_MODE_LAST, ERR_VM_SCREEN_MODE, .widget_id = widget_id, .mode = mode);
  U_MUTEX_GUARD(vm_screen_mutex);
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    ERR_CHECK(s_binds[i].widget_id != widget_id || s_binds[i].prop != prop, ERR_VM_SCREEN_BIND_TAKEN,
              .widget_id = widget_id, .prop = prop);
  }
  ERR_CHECK(s_binds_n < CONFIG_VM_SCREEN_BINDS_MAX, ERR_VM_SCREEN_BINDS_FULL, .widget_id = widget_id,
            .max = CONFIG_VM_SCREEN_BINDS_MAX);
  s_binds[s_binds_n++] = (bind_t){.src = obj_id, .idx = idx, .widget_id = widget_id, .prop = prop,
                                  .every = mode == VM_SCREEN_MODE_EVERY, .dirty = 1u};
  return NULL;
}

err_h vm_screen_adapter_bind_template(uint8_t widget_id, uint8_t mode, uint8_t slot_n, const void *data,
                                      uint32_t data_len) {
  ERR_CHECK(mode <= VM_SCREEN_MODE_LAST, ERR_VM_SCREEN_MODE, .widget_id = widget_id, .mode = mode);
  const uint32_t slots_bytes = (uint32_t)slot_n * sizeof(vm_screen_slot_t);
  ERR_CHECK(data != NULL && data_len >= slots_bytes, ERR_VM_SCREEN_TEMPLATE, .widget_id = widget_id);
  U_MUTEX_GUARD(vm_screen_mutex);
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    ERR_CHECK(s_binds[i].widget_id != widget_id || s_binds[i].prop != SYS_SCREEN_PROP_TEXT, ERR_VM_SCREEN_BIND_TAKEN,
              .widget_id = widget_id, .prop = SYS_SCREEN_PROP_TEXT);
  }
  ERR_CHECK(s_binds_n < CONFIG_VM_SCREEN_BINDS_MAX, ERR_VM_SCREEN_BINDS_FULL, .widget_id = widget_id,
            .max = CONFIG_VM_SCREEN_BINDS_MAX);
  uint8_t tpl_idx;
  const uint8_t *raw = (const uint8_t *)data;
  ERR_TRY(vm_screen_template_add(widget_id, (const vm_screen_slot_t *)raw, slot_n, &raw[slots_bytes],
                                 data_len - slots_bytes, &tpl_idx));
  s_binds[s_binds_n++] = (bind_t){.src = tpl_idx, .widget_id = widget_id, .prop = SYS_SCREEN_PROP_TEXT,
                                  .every = mode == VM_SCREEN_MODE_EVERY, .is_template = 1u, .dirty = 1u};
  return NULL;
}

void vm_screen_adapter_clear(void) {
  U_MUTEX_GUARD(vm_screen_mutex);
  s_binds_n = 0u;
  s_unseen_pass = 0u;
  vm_screen_template_clear();
  __atomic_fetch_add(&s_program_gen, 1u, __ATOMIC_ACQ_REL);  // the SETs still waiting are dropped
  for (uint32_t i = 0u; i < CONFIG_VM_SCREEN_BINDS_MAX; i++) {
    __atomic_store_n(&s_ui_state[i], 0u, __ATOMIC_RELEASE);
  }
}

/* ---- the sample: on the VM task, at the end of a pass ---------------------------------------------------------- */

// Whether `b`'s source changed since `from`.
static bool bind_changed(const bind_t *b, uint32_t from) {
  return b->is_template ? vm_screen_template_changed((uint8_t)b->src, from) : vm_screen_source_changed(b->src, from);
}

// The property's bytes of `b`'s value, packed as sys_screen takes them (sys_screen_prop_size). False when it has none:
// no such value, a text for a number or a number for a text, a non-finite or out-of-range float.
static bool bind_encode(const bind_t *b, uint8_t *out, uint32_t *len) {
  const uint32_t room =
      VM_SCREEN_VALUE_MAX < CONFIG_SYS_SCREEN_TEXT_MAX ? VM_SCREEN_VALUE_MAX : CONFIG_SYS_SCREEN_TEXT_MAX;
  if (b->is_template) {
    *len = vm_screen_template_render((uint8_t)b->src, out, room);
    return true;
  }
  uint8_t type;
  uint8_t vlen;
  const uint8_t *data = vm_screen_source_read(b->src, b->idx, &type, &vlen);
  if (data == NULL) {
    return false;
  }
  uint8_t size;
  (void)sys_screen_prop_size(b->prop, &size);  // checked on bind (0 or 1..4)
  if (size == 0u) {  // a text
    if (type != VM_OBJ_STR) {
      return false;
    }
    *len = vm_screen_utf8_fit(data, vlen, room);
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

// Sends binding `i`'s value to the UI lane. False when the lane had no room: it stays dirty, the next pass tries again.
static bool send(uint32_t i, const bind_t *b) {
  evt_data_VM_SCREEN_EV_SET_t set = {.head = {.id = b->widget_id, .prop = b->prop}};
  uint32_t len;
  if (!bind_encode(b, set.value, &len)) {
    return true;  // nothing to show: nothing waits
  }
  const bool latest = !b->every;
  const sys_event_key_t key = {.tag = VM_SCREEN_EV_SET,
                               .source = (uint16_t)__atomic_load_n(&s_program_gen, __ATOMIC_ACQUIRE),
                               .channel = (uint16_t)i};
  if (latest) {
    __atomic_fetch_or(&s_ui_state[i], UI_WAITING, __ATOMIC_ACQ_REL);  // before the publish: the lane may take it now
  }
  err_h e = sys_event_publish(key, VM_SCREEN_EV_SET_FLAGS | SYS_EVENT_DEFER, &set, sizeof(sys_screen_set_t) + len);
  if (e != NULL) {
    if (latest) {
      __atomic_fetch_and(&s_ui_state[i], (uint8_t)~UI_WAITING, __ATOMIC_ACQ_REL);
    }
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
    const bool ready = b->every || !(__atomic_load_n(&s_ui_state[i], __ATOMIC_ACQUIRE) & UI_WAITING);
    if (b->dirty && ready && send(i, b)) {
      b->dirty = 0u;
    }
  }
  s_unseen_pass = vm_screen_source_pass();
}

/* ---- the UI lane: the widgets set -------------------------------------------------------------------------------- */

static err_h on_set(const sys_event_t *event, void *ctx) {
  (void)ctx;
  const uint32_t gen = __atomic_load_n(&s_program_gen, __ATOMIC_ACQUIRE);
  const uint16_t i = event->key.channel;
  if (event->key.source != (uint16_t)gen || i >= CONFIG_VM_SCREEN_BINDS_MAX || event->len < sizeof(sys_screen_set_t)) {
    return NULL;  // the program's before a reset
  }
  const evt_data_VM_SCREEN_EV_SET_t *set = SYS_EVENT_DATA(event, VM_SCREEN_EV_SET);
  err_h e = sys_screen_set(set->head.id, set->head.prop, set->value, event->len - sizeof(sys_screen_set_t));
  if (__atomic_load_n(&s_program_gen, __ATOMIC_ACQUIRE) != gen) {
    err_free(e);  // a reset meanwhile: the state is the new program's
    return NULL;
  }
  // after the set: what changed meanwhile goes next; a failure is reported once, until a set of the binding passes
  const uint8_t clear = e == NULL ? (uint8_t)(UI_WAITING | UI_REPORTED) : UI_WAITING;
  const uint8_t was = __atomic_fetch_and(&s_ui_state[i], (uint8_t)~clear, __ATOMIC_ACQ_REL);
  if (e != NULL && (was & UI_REPORTED)) {
    err_free(e);
  } else if (e != NULL) {
    __atomic_fetch_or(&s_ui_state[i], UI_REPORTED, __ATOMIC_ACQ_REL);
    err_report(ERR_WRAP(e, ERR_VM_SCREEN_SET_FAILED, .widget_id = set->head.id, .prop = set->head.prop));
  }
  return NULL;
}

err_h vm_screen_adapter_init(void) {
  uint16_t handle;
  const sys_event_key_t set = {.tag = VM_SCREEN_EV_SET, .source = SYS_EVENT_ANY_SOURCE,
                               .channel = SYS_EVENT_ANY_CHANNEL};
  ERR_TRY(sys_event_subscribe(set, on_set, NULL, SYS_EVENT_RUN_QUEUED_UI, &handle));
  return vm_exec_add_hooks((vm_exec_hooks_t){.sample = vm_screen_adapter_sample, .reset = vm_screen_adapter_clear});
}
