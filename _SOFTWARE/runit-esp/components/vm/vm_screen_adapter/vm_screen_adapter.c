#include "vm_screen_adapter.h"

#include <math.h>
#include <stdbool.h>
#include <string.h>

#include "sdkconfig.h"
#include "sys_event.h"
#include "sys_screen.h"
#include "vm_exec.h"
#include "vm_obj.h"
#include "vm_screen_events.h"

ERR_MODULE_DEFINE(MODULE_ID_VM_SCREEN, ERR_VM_SCREEN_MAP)

_Static_assert(CONFIG_VM_SCREEN_BINDS_MAX <= UINT8_MAX, "an error carries it in a u8");

typedef struct {
  vm_screen_ref_t ref;  // direct: VM ref; template: ref.obj_id holds the template index
  uint8_t screen_id;
  uint8_t prop;
  uint8_t mode;         // vm_screen_mode_e: LATEST or EVERY
  bool is_template;
  bool dirty;           // changed since its last SET went out (true on bind for the initial value)
} bind_t;

/* The table: bound on the router's task, sampled on the VM's, dropped under the program barrier. The UI lane never
   takes the mutex: it gets the value in the SET and gives the binding back through s_in_flight. */
static bind_t s_binds[CONFIG_VM_SCREEN_BINDS_MAX];
static uint32_t s_binds_n;
static uint32_t s_from;  // the window the last sample looked at (vm_screen_source_pass)
U_MUTEX_DEFINE(vm_screen_mutex);

static bool s_in_flight[CONFIG_VM_SCREEN_BINDS_MAX];  // a LATEST SET waits in the UI lane
static uint32_t s_gen;                                // the table's generation, the SET's source

/* The UI lane's own: a binding whose last set failed and was reported, for the generation `s_reported_gen`. */
static bool s_reported[CONFIG_VM_SCREEN_BINDS_MAX];
static uint32_t s_reported_gen;

/* ---- bindings -------------------------------------------------------------------------------------------------- */

err_h vm_screen_adapter_bind(vm_screen_ref_t ref, uint8_t screen_id, uint8_t prop, uint8_t mode) {
  uint8_t size;
  ERR_CHECK(sys_screen_prop_size(prop, &size) && size <= 4u, ERR_VM_SCREEN_PROP, .screen_id = screen_id, .prop = prop);
  ERR_CHECK(mode <= VM_SCREEN_MODE_LAST, ERR_VM_SCREEN_MODE, .screen_id = screen_id, .mode = mode);
  U_MUTEX_GUARD(vm_screen_mutex);
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    ERR_CHECK(s_binds[i].screen_id != screen_id || s_binds[i].prop != prop, ERR_VM_SCREEN_BIND_TAKEN,
              .screen_id = screen_id, .prop = prop);
  }
  ERR_CHECK(s_binds_n < CONFIG_VM_SCREEN_BINDS_MAX, ERR_VM_SCREEN_BINDS_FULL, .screen_id = screen_id,
            .max = CONFIG_VM_SCREEN_BINDS_MAX);
  s_binds[s_binds_n++] = (bind_t){.ref = ref, .screen_id = screen_id, .prop = prop, .mode = mode, .dirty = true};
  return NULL;
}

err_h vm_screen_adapter_bind_template(uint8_t screen_id, uint8_t mode, uint8_t slot_n, const void *data,
                                      uint32_t data_len) {
  ERR_CHECK(mode <= VM_SCREEN_MODE_LAST, ERR_VM_SCREEN_MODE, .screen_id = screen_id, .mode = mode);
  const uint32_t slots_bytes = (uint32_t)slot_n * sizeof(vm_screen_slot_t);
  ERR_CHECK(data != NULL && data_len >= slots_bytes, ERR_VM_SCREEN_TEMPLATE, .screen_id = screen_id);
  U_MUTEX_GUARD(vm_screen_mutex);
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    ERR_CHECK(s_binds[i].screen_id != screen_id || s_binds[i].prop != SYS_SCREEN_PROP_TEXT, ERR_VM_SCREEN_BIND_TAKEN,
              .screen_id = screen_id, .prop = SYS_SCREEN_PROP_TEXT);
  }
  ERR_CHECK(s_binds_n < CONFIG_VM_SCREEN_BINDS_MAX, ERR_VM_SCREEN_BINDS_FULL, .screen_id = screen_id,
            .max = CONFIG_VM_SCREEN_BINDS_MAX);
  uint8_t tpl_idx;
  const uint8_t *raw = (const uint8_t *)data;
  ERR_TRY(vm_screen_template_add(screen_id, (const vm_screen_slot_t *)raw, slot_n, &raw[slots_bytes],
                                 data_len - slots_bytes, &tpl_idx));
  s_binds[s_binds_n++] = (bind_t){.ref = {.obj_id = tpl_idx, .idx = 0u},
                                  .screen_id = screen_id,
                                  .prop = SYS_SCREEN_PROP_TEXT,
                                  .mode = mode,
                                  .is_template = true,
                                  .dirty = true};
  return NULL;
}

void vm_screen_adapter_clear(void) {
  U_MUTEX_GUARD(vm_screen_mutex);
  s_binds_n = 0u;
  s_from = 0u;
  vm_screen_template_clear();
  __atomic_store_n(&s_gen, __atomic_load_n(&s_gen, __ATOMIC_ACQUIRE) + 1u, __ATOMIC_RELEASE);  // drop waiting SETs
  for (uint32_t i = 0u; i < CONFIG_VM_SCREEN_BINDS_MAX; i++) {
    __atomic_store_n(&s_in_flight[i], false, __ATOMIC_RELEASE);
  }
}

/* ---- the sample: on the VM task, at the end of a pass ---------------------------------------------------------- */

// A number as an integer: a finite float rounded (within u32/i32 range), a bool or an integer as it is.
static bool number(uint8_t type, const uint8_t *p, int64_t *out) {
  switch (type) {
    case VM_OBJ_U8:
    case VM_OBJ_B:  *out = p[0]; return true;
    case VM_OBJ_U32: { uint32_t v; memcpy(&v, p, 4u); *out = v; return true; }
    case VM_OBJ_I32: { int32_t v; memcpy(&v, p, 4u); *out = v; return true; }
    case VM_OBJ_F: {
      float v;
      memcpy(&v, p, 4u);
      if (!isfinite(v) || v < -2147483648.0f || v >= 4294967296.0f) {
        return false;
      }
      *out = (int64_t)(v < 0.0f ? v - 0.5f : v + 0.5f);
      return true;
    }
    default: return false;
  }
}

// A text's bytes, at most `room`, cut only between UTF-8 characters.
static uint32_t text(const vm_screen_value_t *v, uint8_t *out, uint32_t room) {
  uint32_t n = v->len < room ? v->len : room;
  const uint8_t *p = v->data;
  if (n < v->len) {
    while (n > 0u && (p[n] & 0xC0u) == 0x80u) {
      n--;  // p[n] continues a character: cut before it
    }
  }
  memcpy(out, p, n);
  return n;
}

// Whether `b`'s source changed since `from`.
static bool bind_changed(const bind_t *b, uint32_t from) {
  return b->is_template ? vm_screen_template_changed((uint8_t)b->ref.obj_id, from)
                        : vm_screen_source_changed(b->ref, from);
}

// The property's bytes of `b`'s value, packed as sys_screen takes them (sys_screen_prop_size). False when it has none:
// no such value, a text for a number or a number for a text, a non-finite or out-of-range float.
static bool bind_encode(const bind_t *b, uint8_t *out, uint32_t *len) {
  if (b->is_template) {
    const uint32_t room =
        VM_SCREEN_VALUE_MAX < CONFIG_SYS_SCREEN_TEXT_MAX ? VM_SCREEN_VALUE_MAX : CONFIG_SYS_SCREEN_TEXT_MAX;
    *len = vm_screen_template_render((uint8_t)b->ref.obj_id, out, room);
    return true;
  }
  vm_screen_value_t v;
  uint8_t size;
  (void)sys_screen_prop_size(b->prop, &size);  // checked on bind (0 or 1..4)
  if (!vm_screen_source_read(b->ref, &v) || v.data == NULL) {
    return false;
  }
  if (size == 0u) {  // a text
    if (v.type != VM_OBJ_STR) {
      return false;
    }
    const uint32_t room =
        VM_SCREEN_VALUE_MAX < CONFIG_SYS_SCREEN_TEXT_MAX ? VM_SCREEN_VALUE_MAX : CONFIG_SYS_SCREEN_TEXT_MAX;
    *len = text(&v, out, room);
    return true;
  }
  const uint8_t elem = v.type == VM_OBJ_U8 || v.type == VM_OBJ_B ? 1u : 4u;
  int64_t n;
  if (v.type == VM_OBJ_STR || v.len < elem || !number(v.type, v.data, &n)) {
    return false;
  }
  for (uint32_t i = 0u; i < size; i++) {
    out[i] = (uint8_t)((uint64_t)n >> (8u * i));
  }
  *len = size;
  return true;
}

// Sends binding `i`'s value to the UI lane. False when the lane had no room: it stays dirty, the next pass tries again.
static bool send(uint32_t i, const bind_t *b) {
  evt_data_VM_SCREEN_EV_SET_t set = {.head = {.id = b->screen_id, .prop = b->prop}};
  uint32_t len;
  if (!bind_encode(b, set.value, &len)) {
    return true;  // nothing to show: nothing waits
  }
  const bool latest = b->mode == VM_SCREEN_MODE_LATEST;
  const sys_event_key_t key = {.tag = VM_SCREEN_EV_SET,
                               .source = (uint16_t)__atomic_load_n(&s_gen, __ATOMIC_ACQUIRE),
                               .channel = (uint16_t)i};
  if (latest) {
    __atomic_store_n(&s_in_flight[i], true, __ATOMIC_RELEASE);  // before the publish: the lane may take it at once
  }
  err_h e = sys_event_publish(key, VM_SCREEN_EV_SET_FLAGS | SYS_EVENT_DEFER, &set, sizeof(sys_screen_set_t) + len);
  if (e != NULL) {
    if (latest) {
      __atomic_store_n(&s_in_flight[i], false, __ATOMIC_RELEASE);
    }
    err_free(e);
    return false;
  }
  return true;
}

void vm_screen_adapter_sample(void) {
  U_MUTEX_GUARD(vm_screen_mutex);
  const uint32_t from = s_from;
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    bind_t *b = &s_binds[i];
    if (bind_changed(b, from)) {
      b->dirty = true;
    }
    const bool ready = b->mode == VM_SCREEN_MODE_EVERY || !__atomic_load_n(&s_in_flight[i], __ATOMIC_ACQUIRE);
    if (b->dirty && ready && send(i, b)) {
      b->dirty = false;
    }
  }
  s_from = vm_screen_source_pass();
}

/* ---- the UI lane: the widgets set -------------------------------------------------------------------------------- */

static err_h on_set(const sys_event_t *event, void *ctx) {
  (void)ctx;
  const uint32_t gen = __atomic_load_n(&s_gen, __ATOMIC_ACQUIRE);
  const uint16_t i = event->key.channel;
  if (event->key.source != (uint16_t)gen || i >= CONFIG_VM_SCREEN_BINDS_MAX || event->len < sizeof(sys_screen_set_t)) {
    return NULL;  // the program's before a reset
  }
  if (gen != s_reported_gen) {
    memset(s_reported, 0, sizeof(s_reported));
    s_reported_gen = gen;
  }
  const evt_data_VM_SCREEN_EV_SET_t *set = SYS_EVENT_DATA(event, VM_SCREEN_EV_SET);
  err_h e = sys_screen_set(set->head.id, set->head.prop, set->value, event->len - sizeof(sys_screen_set_t));
  if (__atomic_load_n(&s_gen, __ATOMIC_ACQUIRE) == gen) {
    __atomic_store_n(&s_in_flight[i], false, __ATOMIC_RELEASE);  // after the set: what changed meanwhile goes next
  }
  if (e == NULL) {
    s_reported[i] = false;
  } else if (s_reported[i]) {
    err_free(e);
  } else {
    s_reported[i] = true;
    err_report(ERR_WRAP(e, ERR_VM_SCREEN_SET_FAILED, .screen_id = set->head.id, .prop = set->head.prop));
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
