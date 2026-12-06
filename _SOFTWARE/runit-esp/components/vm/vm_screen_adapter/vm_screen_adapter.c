#include "vm_screen_adapter.h"

#include <stdbool.h>
#include <string.h>

#include "sys_event.h"
#include "sys_screen.h"
#include "vm_exec.h"
#include "vm_obj.h"
#include "vm_screen_events.h"

ERR_MODULE_DEFINE(MODULE_ID_VM_SCREEN, ERR_VM_SCREEN_MAP)

#define BINDS_MAX     CONFIG_VM_SCREEN_BINDS_MAX
#define TEMPLATES_MAX CONFIG_VM_SCREEN_TEMPLATES_MAX
#define HELD_MAX      CONFIG_VM_SCREEN_TEXT_VALUE_MAX
#define PLACES        VM_SCREEN_TEMPLATE_VALUES_MAX

_Static_assert(BINDS_MAX <= UINT8_MAX && TEMPLATES_MAX <= UINT8_MAX, "an error carries them in a u8");
_Static_assert(HELD_MAX >= 8, "a direct value holds two elements of 4 B");
_Static_assert(PLACES <= 8u, "a bit per place in a u8");

/* A property's value as sys_screen takes it (sys_screen_prop_e): how many numbers, of how many bytes. */
typedef struct {
  uint8_t count;
  uint8_t width;
} shape_t;

static const shape_t k_shapes[SYS_SCREEN_PROP_LAST + 1] = {
    [SYS_SCREEN_PROP_POS]             = {2, 2},
    [SYS_SCREEN_PROP_SIZE]            = {2, 2},
    [SYS_SCREEN_PROP_VALUE]           = {1, 4},
    [SYS_SCREEN_PROP_TEXT_COLOR]      = {1, 4},
    [SYS_SCREEN_PROP_BG_COLOR]        = {1, 4},
    [SYS_SCREEN_PROP_BORDER_COLOR]    = {1, 4},
    [SYS_SCREEN_PROP_INDICATOR_COLOR] = {1, 4},
    [SYS_SCREEN_PROP_FONT]            = {1, 1},
    [SYS_SCREEN_PROP_RANGE]           = {2, 4},
    [SYS_SCREEN_PROP_POINTS]          = {1, 2},
};

/* The last value read of a reference: a copy, so the UI lane never reads the program. */
typedef struct {
  bool have;  // false: no such value (vm_screen_source_read)
  uint8_t type;
  uint8_t len;
  uint8_t bytes[HELD_MAX];
} held_t;

typedef struct {
  vm_screen_ref_t ref;
  uint8_t screen_id;
  uint8_t prop;
  bool dirty;     // changed since the UI lane set it
  bool reported;  // its last set failed and was reported: the next failure is not
  held_t value;
} bind_t;

typedef struct {
  uint8_t screen_id;
  uint8_t bound;  // a bit per place that has its value
  bool dirty;
  bool reported;
  vm_screen_ref_t refs[PLACES];
  held_t values[PLACES];
  vm_screen_template_t tmpl;
} template_t;

static bind_t s_binds[BINDS_MAX];
static uint32_t s_binds_n;
static template_t s_templates[TEMPLATES_MAX];
static uint32_t s_templates_n;
static bool s_posted;             // a CHANGED waits for the UI lane
U_MUTEX_DEFINE(vm_screen_mutex);  // all of the above: bound on the router's task, sampled on the VM's, set on the UI's

/* ---- bindings -------------------------------------------------------------------------------------------------- */

static template_t *template_of(uint8_t screen_id) {
  for (uint32_t i = 0u; i < s_templates_n; i++) {
    if (s_templates[i].screen_id == screen_id) {
      return &s_templates[i];
    }
  }
  return NULL;
}

err_h vm_screen_adapter_bind(vm_screen_ref_t ref, uint8_t screen_id, uint8_t prop) {
  ERR_CHECK(prop >= 1u && prop <= SYS_SCREEN_PROP_LAST && prop != SYS_SCREEN_PROP_TEXT, ERR_VM_SCREEN_PROP,
            .screen_id = screen_id, .prop = prop);
  U_MUTEX_GUARD(vm_screen_mutex);
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    ERR_CHECK(s_binds[i].screen_id != screen_id || s_binds[i].prop != prop, ERR_VM_SCREEN_BIND_TAKEN,
              .screen_id = screen_id, .prop = prop);
  }
  ERR_CHECK(s_binds_n < BINDS_MAX, ERR_VM_SCREEN_BINDS_FULL, .screen_id = screen_id, .max = BINDS_MAX);
  s_binds[s_binds_n++] = (bind_t){.ref = ref, .screen_id = screen_id, .prop = prop};
  return NULL;
}

err_h vm_screen_adapter_template(uint8_t screen_id, const char *tmpl, uint32_t len) {
  ERR_CHECK(tmpl != NULL || len == 0u, ERR_NULL_PTR);
  vm_screen_template_t made;
  uint32_t pos;
  vm_screen_template_e wrong = vm_screen_template_make(&made, tmpl, len, &pos);
  ERR_CHECK(wrong == VM_SCREEN_TEMPLATE_OK, ERR_VM_SCREEN_TEMPLATE, .screen_id = screen_id, .pos = (uint8_t)pos,
            .reason = (uint8_t)wrong);
  U_MUTEX_GUARD(vm_screen_mutex);
  ERR_CHECK(template_of(screen_id) == NULL, ERR_VM_SCREEN_BIND_TAKEN, .screen_id = screen_id,
            .prop = SYS_SCREEN_PROP_TEXT);
  ERR_CHECK(s_templates_n < TEMPLATES_MAX, ERR_VM_SCREEN_TEMPLATES_FULL, .screen_id = screen_id,
            .max = TEMPLATES_MAX);
  s_templates[s_templates_n++] = (template_t){.screen_id = screen_id, .dirty = true, .tmpl = made};
  return NULL;
}

err_h vm_screen_adapter_bind_place(vm_screen_ref_t ref, uint8_t screen_id, uint8_t place) {
  U_MUTEX_GUARD(vm_screen_mutex);
  template_t *t = template_of(screen_id);
  ERR_CHECK(t != NULL, ERR_VM_SCREEN_NO_TEMPLATE, .screen_id = screen_id);
  ERR_CHECK(place < t->tmpl.values, ERR_VM_SCREEN_PLACE, .screen_id = screen_id, .place = place,
            .places = t->tmpl.values);
  uint8_t bit = (uint8_t)(1u << place);
  ERR_CHECK((t->bound & bit) == 0u, ERR_VM_SCREEN_PLACE_TAKEN, .screen_id = screen_id, .place = place);
  t->refs[place] = ref;
  t->bound |= bit;
  return NULL;
}

void vm_screen_adapter_clear(void) {
  U_MUTEX_GUARD(vm_screen_mutex);
  s_binds_n = 0u;
  s_templates_n = 0u;
}

/* ---- the sample: on the VM task, at the end of a pass ---------------------------------------------------------- */

// Reads `ref` into `held`; true when it is not what it was.
static bool take(held_t *held, vm_screen_ref_t ref, uint32_t count) {
  vm_screen_value_t v;
  held_t now = {0};
  if (vm_screen_source_read(ref, count, &v) && v.data != NULL) {
    now.have = true;
    now.type = v.type;
    now.len = v.len < HELD_MAX ? v.len : HELD_MAX;  // a text is cut here, the render cuts it between characters
    memcpy(now.bytes, v.data, now.len);
  }
  bool changed = now.have != held->have || now.type != held->type || now.len != held->len ||
                 memcmp(now.bytes, held->bytes, now.len) != 0;
  if (changed) {
    *held = now;
  }
  return changed;
}

void vm_screen_adapter_sample(void) {
  U_MUTEX_GUARD(vm_screen_mutex);
  bool any = false;
  for (uint32_t i = 0u; i < s_binds_n; i++) {
    bind_t *b = &s_binds[i];
    if (take(&b->value, b->ref, k_shapes[b->prop].count)) {
      b->dirty = true;
    }
    any |= b->dirty;
  }
  for (uint32_t i = 0u; i < s_templates_n; i++) {
    template_t *t = &s_templates[i];
    for (uint32_t p = 0u; p < t->tmpl.values; p++) {
      if ((t->bound & (1u << p)) != 0u && take(&t->values[p], t->refs[p], 1u)) {
        t->dirty = true;
      }
    }
    any |= t->dirty;
  }
  if (any && !s_posted) {
    err_h e = SYS_EVENT_PUBLISH_DEFER(VM_SCREEN_EV_CHANGED, 0, 0);
    s_posted = e == NULL;  // a full lane: the marks stay, the next pass tries again
    err_free(e);
  }
}

/* ---- the UI lane: the widgets set -------------------------------------------------------------------------------- */

// A held number as an integer: a float rounded, a bool or an integer as it is.
static int64_t number(uint8_t type, const uint8_t *p) {
  switch (type) {
    case VM_OBJ_U8:
    case VM_OBJ_B: return p[0];
    case VM_OBJ_U32: { uint32_t v; memcpy(&v, p, 4u); return v; }
    case VM_OBJ_I32: { int32_t v; memcpy(&v, p, 4u); return v; }
    case VM_OBJ_F: { float v; memcpy(&v, p, 4u); return (int64_t)(v < 0.0f ? v - 0.5f : v + 0.5f); }
    default: return 0;
  }
}

// The property's bytes of a held value: its numbers, each of the shape's width, little-endian. 0 when it has none.
static uint32_t encode(const held_t *v, shape_t shape, uint8_t *out) {
  uint8_t elem = v->type == VM_OBJ_U8 || v->type == VM_OBJ_B ? 1u : 4u;
  if (!v->have || v->type == VM_OBJ_STR || v->len < shape.count * elem) {
    return 0u;
  }
  for (uint32_t k = 0u; k < shape.count; k++) {
    int64_t n = number(v->type, &v->bytes[k * elem]);
    for (uint32_t b = 0u; b < shape.width; b++) {
      out[k * shape.width + b] = (uint8_t)((uint64_t)n >> (8u * b));
    }
  }
  return (uint32_t)shape.count * shape.width;
}

// Sets what was read; a failure is reported once per binding until a set passes again.
static void set(uint8_t screen_id, uint8_t prop, const void *data, uint32_t len, bool *reported) {
  err_h e = sys_screen_set(screen_id, prop, data, len);
  if (e == NULL) {
    *reported = false;
  } else if (*reported) {
    err_free(e);
  } else {
    *reported = true;
    err_report(ERR_WRAP(e, ERR_VM_SCREEN_SET_FAILED, .screen_id = screen_id, .prop = prop));
  }
}

static void set_binds(void) {
  for (uint32_t i = 0u;; i++) {
    uint8_t bytes[8];
    uint32_t len;
    bind_t b;
    {
      U_MUTEX_GUARD(vm_screen_mutex);
      if (i >= s_binds_n) {
        return;
      }
      if (!s_binds[i].dirty) {
        continue;
      }
      s_binds[i].dirty = false;
      b = s_binds[i];
    }
    len = encode(&b.value, k_shapes[b.prop], bytes);
    if (len > 0u) {
      set(b.screen_id, b.prop, bytes, len, &b.reported);
      U_MUTEX_GUARD(vm_screen_mutex);
      if (i < s_binds_n && s_binds[i].screen_id == b.screen_id && s_binds[i].prop == b.prop) {
        s_binds[i].reported = b.reported;
      }
    }
  }
}

static void set_templates(void) {
  for (uint32_t i = 0u;; i++) {
    char text[CONFIG_SYS_SCREEN_TEXT_MAX];
    uint32_t len;
    uint8_t screen_id;
    bool reported;
    {
      U_MUTEX_GUARD(vm_screen_mutex);
      if (i >= s_templates_n) {
        return;
      }
      template_t *t = &s_templates[i];
      if (!t->dirty) {
        continue;
      }
      t->dirty = false;
      vm_screen_value_t values[PLACES];
      for (uint32_t p = 0u; p < t->tmpl.values; p++) {
        const held_t *h = &t->values[p];
        values[p] = (vm_screen_value_t){.type = h->type, .len = h->len, .data = h->have ? h->bytes : NULL};
      }
      len = vm_screen_template_render(&t->tmpl, values, text, sizeof(text));
      screen_id = t->screen_id;
      reported = t->reported;
    }
    set(screen_id, SYS_SCREEN_PROP_TEXT, text, len, &reported);
    U_MUTEX_GUARD(vm_screen_mutex);
    if (i < s_templates_n && s_templates[i].screen_id == screen_id) {
      s_templates[i].reported = reported;
    }
  }
}

static err_h on_changed(const sys_event_t *event, void *ctx) {
  (void)event;
  (void)ctx;
  {
    U_MUTEX_GUARD(vm_screen_mutex);
    s_posted = false;  // what is marked after this tells the lane again
  }
  set_binds();
  set_templates();
  return NULL;
}

err_h vm_screen_adapter_init(void) {
  uint16_t handle;
  sys_event_key_t changed = {.tag = VM_SCREEN_EV_CHANGED, .source = SYS_EVENT_ANY_SOURCE,
                             .channel = SYS_EVENT_ANY_CHANNEL};
  ERR_TRY(sys_event_subscribe(changed, on_changed, NULL, SYS_EVENT_RUN_QUEUED_UI, &handle));
  return vm_exec_add_hooks((vm_exec_hooks_t){.sample = vm_screen_adapter_sample, .reset = vm_screen_adapter_clear});
}
