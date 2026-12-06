#include "vm_screen_template.h"

#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "vm_obj.h"

_Static_assert(CONFIG_VM_SCREEN_TEMPLATE_MAX <= UINT8_MAX, "a template's length is a u8");

#define NUMBER_MAX 48  // the longest number a format here writes: a float's %.6f

vm_screen_template_e vm_screen_template_make(vm_screen_template_t *t, const char *text, uint32_t len, uint32_t *pos) {
  *pos = 0u;
  if (len > CONFIG_VM_SCREEN_TEMPLATE_MAX) {
    *pos = CONFIG_VM_SCREEN_TEMPLATE_MAX;
    return VM_SCREEN_TEMPLATE_TOO_LONG;
  }
  uint32_t values = 0u;
  for (uint32_t i = 0u; i < len; i++) {
    if ((uint8_t)text[i] != VM_SCREEN_TEMPLATE_PLACE) {
      continue;
    }
    *pos = i;
    if (i + 1u == len) {
      return VM_SCREEN_TEMPLATE_CUT;
    }
    uint8_t format = (uint8_t)text[++i];
    if (format != VM_SCREEN_TEMPLATE_AS_IS && format > VM_SCREEN_DECIMALS_MAX) {
      return VM_SCREEN_TEMPLATE_BAD_FORMAT;
    }
    if (++values > VM_SCREEN_TEMPLATE_VALUES_MAX) {
      return VM_SCREEN_TEMPLATE_TOO_MANY;
    }
  }
  if (values == 0u) {
    *pos = len;
    return VM_SCREEN_TEMPLATE_NO_VALUE;
  }
  t->len = (uint8_t)len;
  t->values = (uint8_t)values;
  memcpy(t->text, text, len);
  return VM_SCREEN_TEMPLATE_OK;
}

/* ---- render ---------------------------------------------------------------------------------------------------- */

typedef struct {
  char *out;
  uint32_t n;
  uint32_t cap;
  bool cut;  // something did not fit: nothing after it goes in
} sink_t;

// Appends what fits; a cut never leaves part of a UTF-8 character, and nothing goes in after it.
static void put(sink_t *s, const char *src, uint32_t len) {
  if (s->cut) {
    return;
  }
  uint32_t room = s->cap - s->n;
  uint32_t take = len < room ? len : room;
  if (take < len) {
    s->cut = true;
    while (take > 0u && ((uint8_t)src[take] & 0xC0u) == 0x80u) {  // back to the start of the character cut
      take--;
    }
  }
  memcpy(&s->out[s->n], src, take);
  s->n += take;
}

static uint32_t number(const vm_screen_value_t *v, uint8_t format, char *buf) {
  uint32_t size = v->type == VM_OBJ_U8 || v->type == VM_OBJ_B ? 1u : 4u;
  if (v->len < size || v->data == NULL) {
    return 0u;
  }
  uint8_t u8 = 0u;
  uint32_t u32 = 0u;
  int32_t i32 = 0;
  float f = 0.0f;
  double x;
  int n;
  switch (v->type) {
    case VM_OBJ_U8:
    case VM_OBJ_B:   memcpy(&u8, v->data, 1u);  x = u8;  break;
    case VM_OBJ_U32: memcpy(&u32, v->data, 4u); x = u32; break;
    case VM_OBJ_I32: memcpy(&i32, v->data, 4u); x = i32; break;
    case VM_OBJ_F:   memcpy(&f, v->data, 4u);   x = f;   break;
    default:         return 0u;
  }
  if (format != VM_SCREEN_TEMPLATE_AS_IS) {
    n = snprintf(buf, NUMBER_MAX, "%.*f", (int)format, x);
  } else if (v->type == VM_OBJ_F) {
    n = snprintf(buf, NUMBER_MAX, "%g", x);
  } else if (v->type == VM_OBJ_I32) {
    n = snprintf(buf, NUMBER_MAX, "%" PRId32, i32);
  } else {
    n = snprintf(buf, NUMBER_MAX, "%" PRIu32, v->type == VM_OBJ_U32 ? u32 : (uint32_t)u8);
  }
  return n > 0 && n < NUMBER_MAX ? (uint32_t)n : 0u;
}

static void value(sink_t *s, const vm_screen_value_t *v, uint8_t format) {
  if (v->type == VM_OBJ_STR && v->data != NULL) {
    const char *str = v->data;
    const char *nul = memchr(str, '\0', v->len);
    put(s, str, nul != NULL ? (uint32_t)(nul - str) : v->len);
    return;
  }
  char buf[NUMBER_MAX];
  uint32_t n = number(v, format, buf);
  put(s, n > 0u ? buf : "?", n > 0u ? n : 1u);
}

uint32_t vm_screen_template_render(const vm_screen_template_t *t, const vm_screen_value_t *values, char *out,
                                   uint32_t cap) {
  sink_t s = {.out = out, .n = 0u, .cap = cap};
  const vm_screen_value_t *next = values;
  uint32_t start = 0u;  // of the text not yet put
  for (uint32_t i = 0u; i < t->len; i++) {
    if ((uint8_t)t->text[i] == VM_SCREEN_TEMPLATE_PLACE) {  // made checked: its format follows
      put(&s, &t->text[start], i - start);
      value(&s, next++, (uint8_t)t->text[++i]);
      start = i + 1u;
    }
  }
  put(&s, &t->text[start], t->len - start);
  return s.n;
}
