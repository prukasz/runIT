#include "vm_screen_template.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "sdkconfig.h"
#include "vm_obj.h"
#include "vm_screen_errors.h"

_Static_assert(CONFIG_VM_SCREEN_TEMPLATES_MAX <= UINT8_MAX, "template index fits in u8");
_Static_assert(CONFIG_VM_SCREEN_TEMPLATE_TEXT_MAX <= UINT8_MAX, "template text length fits in u8");
_Static_assert(CONFIG_VM_SCREEN_TEMPLATE_SLOTS_MAX <= 16, "template slot count is small");

typedef struct {
  uint8_t slot_n;
  uint8_t text_len;
  vm_screen_slot_t slots[CONFIG_VM_SCREEN_TEMPLATE_SLOTS_MAX];
  uint8_t text[CONFIG_VM_SCREEN_TEMPLATE_TEXT_MAX];
} template_entry_t;

static template_entry_t s_templates[CONFIG_VM_SCREEN_TEMPLATES_MAX];
static uint32_t s_templates_n;

void vm_screen_template_clear(void) {
  s_templates_n = 0u;
}

err_h vm_screen_template_add(uint8_t screen_id, const vm_screen_slot_t *slots, uint8_t slot_n,
                             const uint8_t *text, uint32_t text_len, uint8_t *out_idx) {
  ERR_CHECK(slot_n >= 1u && slot_n <= CONFIG_VM_SCREEN_TEMPLATE_SLOTS_MAX, ERR_VM_SCREEN_TEMPLATE,
            .screen_id = screen_id);
  ERR_CHECK(slots != NULL && text != NULL && text_len <= CONFIG_VM_SCREEN_TEMPLATE_TEXT_MAX, ERR_VM_SCREEN_TEMPLATE,
            .screen_id = screen_id);
  uint32_t marks = 0u;
  for (uint32_t i = 0u; i < text_len; i++) {
    if (text[i] == VM_SCREEN_TEMPLATE_SLOT_MARK) {
      marks++;
    }
  }
  ERR_CHECK(marks == slot_n, ERR_VM_SCREEN_TEMPLATE, .screen_id = screen_id);
  for (uint32_t k = 0u; k < slot_n; k++) {
    ERR_CHECK(slots[k].decimals <= VM_SCREEN_TEMPLATE_DECIMALS_MAX && slots[k].format < VM_SCREEN_SLOT_FORMAT_CNT,
              ERR_VM_SCREEN_TEMPLATE, .screen_id = screen_id);
  }
  ERR_CHECK(s_templates_n < CONFIG_VM_SCREEN_TEMPLATES_MAX, ERR_VM_SCREEN_TEMPLATES_FULL, .screen_id = screen_id,
            .max = CONFIG_VM_SCREEN_TEMPLATES_MAX);
  template_entry_t *t = &s_templates[s_templates_n];
  t->slot_n = slot_n;
  t->text_len = (uint8_t)text_len;
  memcpy(t->slots, slots, (size_t)slot_n * sizeof(vm_screen_slot_t));
  memcpy(t->text, text, text_len);
  *out_idx = (uint8_t)s_templates_n++;
  return NULL;
}

bool vm_screen_template_changed(uint8_t idx, uint32_t from) {
  if (idx >= s_templates_n) {
    return false;
  }
  const template_entry_t *t = &s_templates[idx];
  for (uint32_t k = 0u; k < t->slot_n; k++) {
    if (vm_screen_source_changed(t->slots[k].ref, from)) {
      return true;
    }
  }
  return false;
}

// Appends UTF-8 bytes from `src` into `out[pos..room)`, cutting only between UTF-8 characters.
static bool append_utf8(uint8_t *out, uint32_t *pos, uint32_t room, const uint8_t *src, uint32_t len) {
  const uint32_t avail = room - *pos;
  uint32_t take = len < avail ? len : avail;
  if (take < len) {
    while (take > 0u && (src[take] & 0xC0u) == 0x80u) {
      take--;
    }
  }
  if (take > 0u) {
    memcpy(&out[*pos], src, take);
    *pos += take;
  }
  return take == len;
}

// The number of the slot's value as a double: false for a type that is no number, or a float that is not finite.
static bool slot_number(const vm_screen_value_t *v, double *out) {
  const uint8_t *p = v->data;
  switch (v->type) {
    case VM_OBJ_U8:
    case VM_OBJ_B:
      *out = p[0];
      return true;
    case VM_OBJ_U32: {
      uint32_t u;
      memcpy(&u, p, 4u);
      *out = u;
      return true;
    }
    case VM_OBJ_I32: {
      int32_t s;
      memcpy(&s, p, 4u);
      *out = s;
      return true;
    }
    case VM_OBJ_F: {
      float f;
      memcpy(&f, p, 4u);
      *out = f;
      return isfinite(f);
    }
    default:
      return false;
  }
}

// Formats seconds `s` as a time of day (HH:MM:SS, the day dropped) or a duration (H:MM:SS, the hours unbounded).
static int format_time(char *buf, size_t cap, double s, uint8_t format) {
  if (format == VM_SCREEN_SLOT_TIME) {
    const int64_t day = ((int64_t)floor(s) % 86400 + 86400) % 86400;
    return snprintf(buf, cap, "%02d:%02d:%02d", (int)(day / 3600), (int)(day / 60 % 60), (int)(day % 60));
  }
  const int64_t t = (int64_t)floor(fabs(s));
  return snprintf(buf, cap, "%s%lld:%02d:%02d", s < 0.0 ? "-" : "", (long long)(t / 3600), (int)(t / 60 % 60),
                  (int)(t % 60));
}

static bool append_slot(uint8_t *out, uint32_t *pos, uint32_t room, const vm_screen_slot_t *slot) {
  static const uint8_t missing[] = "--";
  vm_screen_value_t v;
  if (!vm_screen_source_read(slot->ref, &v) || v.data == NULL) {
    return append_utf8(out, pos, room, missing, 2u);
  }
  if (v.type == VM_OBJ_STR) {
    return append_utf8(out, pos, room, v.data, v.len);
  }
  double x;
  if (!slot_number(&v, &x) || (slot->format != VM_SCREEN_SLOT_NUMBER && fabs(x) > 1e15)) {
    return append_utf8(out, pos, room, missing, 2u);
  }
  char buf[32];
  int n;
  if (slot->format != VM_SCREEN_SLOT_NUMBER) {
    n = format_time(buf, sizeof(buf), x, slot->format);
  } else if (v.type == VM_OBJ_F) {
    n = snprintf(buf, sizeof(buf), "%.*f", (int)slot->decimals, x);
  } else {
    n = snprintf(buf, sizeof(buf), "%.0f", x);
  }
  if (n <= 0) {
    return true;
  }
  const uint32_t len = (uint32_t)n < sizeof(buf) ? (uint32_t)n : (uint32_t)(sizeof(buf) - 1u);
  return append_utf8(out, pos, room, (const uint8_t *)buf, len);
}

uint32_t vm_screen_template_render(uint8_t idx, uint8_t *out, uint32_t room) {
  if (idx >= s_templates_n || room == 0u) {
    return 0u;
  }
  const template_entry_t *t = &s_templates[idx];
  uint32_t pos = 0u;
  uint32_t slot_i = 0u;
  uint32_t i = 0u;
  while (i < t->text_len && pos < room) {
    if (t->text[i] == VM_SCREEN_TEMPLATE_SLOT_MARK) {
      i++;
      if (slot_i < t->slot_n && !append_slot(out, &pos, room, &t->slots[slot_i++])) {
        break;
      }
      continue;
    }
    const uint32_t start = i;
    while (i < t->text_len && t->text[i] != VM_SCREEN_TEMPLATE_SLOT_MARK) {
      i++;
    }
    if (!append_utf8(out, &pos, room, &t->text[start], i - start)) {
      break;
    }
  }
  return pos;
}
