#pragma once

#include <string.h>
#include "cmd.h"
#include "errors.h"

/* Reading a tail of the wire record by record: every step is bounds-checked, a record cut short is
 * ERR_CMD_BAD_LEN {the bytes left, the bytes wanted}. */
typedef struct {
  const uint8_t* data;
  size_t len;
  size_t off;
} vm_cursor_t;

// The next `want` bytes are there.
static inline MUST_USE err_h vm_cursor_need(const vm_cursor_t* c, size_t want) {
  if (unlikely(want > c->len - c->off)) {
    return ERR_NEW(ERR_CMD_BAD_LEN, .got = (uint16_t)(c->len - c->off), .need = (uint16_t)want);
  }
  return NULL;
}

// The next `want` bytes in place (they may be unaligned), and past them.
static inline MUST_USE err_h vm_cursor_take(vm_cursor_t* c, const uint8_t** out, size_t want) {
  ERR_TRY(vm_cursor_need(c, want));
  *out = c->data + c->off;
  c->off += want;
  return NULL;
}

// The next `want` bytes copied to `dst`, and past them.
static inline MUST_USE err_h vm_cursor_read(vm_cursor_t* c, void* dst, size_t want) {
  const uint8_t* src = NULL;
  ERR_TRY(vm_cursor_take(c, &src, want));
  if (want) memcpy(dst, src, want);
  return NULL;
}
