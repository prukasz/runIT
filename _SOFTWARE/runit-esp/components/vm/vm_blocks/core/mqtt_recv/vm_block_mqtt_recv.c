#include "vm_blocks.h"

#include <ctype.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "sys_mqtt_link.h"
#include "vm_obj_dyn.h"
#include "vm_obj_json.h"

/*
 *           -------------
 *  ->EN     |           | ->ENO
 *           | MQTT_RECV | ->VALUE
 *           -------------
 *
 *  VM_BLK_MQTT_RECV -- Polls an MQTT channel (provider ID created in Connections) for incoming messages via
 *  sys_mqtt_link_poll_rx.
 *
 *  - Runs every enabled pass: when a newer message arrived on `channel` since this block's `last_seq`,
 *    writes/links it to VALUE and pulses ENO for one pass.
 *  - If VALUE is a pointer cell (VM_OBJ_PTR — default owned output or a user Reference variable): parses the
 *    incoming UTF-8 JSON payload into a dynamic VM object/folder tree via vm_obj_from_json() and links it into
 *    slot 0 via vm_obj_link_direct() (automatically releasing the previous dynamic tree).
 *  - If VALUE is a text variable (VM_OBJ_STR), copies the raw UTF-8 payload (NUL-padded to the object's size).
 *  - If VALUE is a number or boolean, parses "true"/"on"/"false"/"off" or a decimal float (strtof) and writes
 *    the converted scalar.
 *  - Multiple MQTT_RECV blocks may listen to the same channel independently (each keeps its own `last_seq`).
 */

typedef struct __attribute__((aligned(4))) {
  uint8_t  channel;   // Provider ID of the MQTT channel, never 0.
  uint8_t  _pad[3];
  uint32_t last_seq;  // Monotonic sequence of the last message seen by this block.
} vm_block_mqtt_recv_data_t;

_Static_assert(sizeof(vm_block_mqtt_recv_data_t) == 8, "vm_block_mqtt_recv_data_t must be 8 bytes");

typedef enum vm_out_mqtt_recv_e {
  VM_OUT_MQTT_RECV_VALUE = 0,
} vm_out_mqtt_recv_e;

/* Single-threaded VM task scratch buffer so 512+ bytes are not placed on the VM stack. */
static uint8_t s_mqtt_recv_buf[SYS_MQTT_LINK_RX_MAX + 1u];

static bool vm_verify_mqtt_recv(vm_block_h b) {
  vm_block_mqtt_recv_data_t d;
  memcpy(&d, vm_block_get_custom_data(b), sizeof(d));
  return d.channel != 0u;
}

static bool eq_ci(const char* a, const char* b) {
  while (*a != '\0' && *b != '\0') {
    if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) {
      return false;
    }
    a++;
    b++;
  }
  return *a == '\0' && *b == '\0';
}

static bool parse_scalar_text(const char* text, float* out_val) {
  while (*text != '\0' && isspace((unsigned char)*text)) {
    text++;
  }
  if (*text == '\0') {
    return false;
  }

  /* Trim trailing whitespace into a small stack copy for keyword checks. */
  char trimmed[32];
  size_t len = strlen(text);
  while (len > 0u && isspace((unsigned char)text[len - 1u])) {
    len--;
  }
  if (len > 0u && len < sizeof(trimmed)) {
    memcpy(trimmed, text, len);
    trimmed[len] = '\0';
    if (eq_ci(trimmed, "true") || eq_ci(trimmed, "on")) {
      *out_val = 1.0f;
      return true;
    }
    if (eq_ci(trimmed, "false") || eq_ci(trimmed, "off")) {
      *out_val = 0.0f;
      return true;
    }
  }

  char* end = NULL;
  const float val = strtof(text, &end);
  if (end == text || !isfinite(val)) {
    return false;
  }
  *out_val = val;
  return true;
}

static err_h write_text_object(vm_obj_h out, const uint8_t* data, size_t len) {
  if (out == NULL) {
    return vm_obj_null_obj_err();
  }
  if (!out->head.f.mutable) {
    return vm_obj_not_mutable_err(vm_obj_get_id(out));
  }
  const size_t cap = out->head.payload_size;
  const size_t copy = len < cap ? len : cap;
  bool differs = (memcmp(out->payload, data, copy) != 0);
  if (!differs) {
    for (size_t i = copy; i < cap; i++) {
      if (out->payload[i] != 0u) {
        differs = true;
        break;
      }
    }
  }
  if (vm_obj_write_counts(out, differs)) {
    if (copy > 0u) {
      memcpy(out->payload, data, copy);
    }
    if (copy < cap) {
      memset(out->payload + copy, 0, cap - copy);
    }
    vm_obj_touch(out);
  }
  return NULL;
}

/* Enable-driven: pulses ENO for one pass whenever a newer message arrived on the channel. */
static void vm_blk_mqtt_recv(vm_block_h b) {
  if (!vm_block_is_enabled(b)) {
    vm_block_set_eno(b, false);
    return;
  }

  vm_block_mqtt_recv_data_t state;
  memcpy(&state, vm_block_get_custom_data(b), sizeof(state));

  size_t len = 0u;
  if (!sys_mqtt_link_poll_rx(state.channel, &state.last_seq, s_mqtt_recv_buf, SYS_MQTT_LINK_RX_MAX, &len)) {
    vm_block_set_eno(b, false);
    return;
  }
  memcpy(vm_block_get_custom_data(b), &state, sizeof(state));
  s_mqtt_recv_buf[len] = '\0';

  if (b->cfg.q_cnt > VM_OUT_MQTT_RECV_VALUE) {
    vm_obj_h out = vm_block_get_outputs(b)[VM_OUT_MQTT_RECV_VALUE];
    if (out != NULL && out->head.d.obj_t == VM_OBJ_PTR) {
      vm_obj_h parsed = NULL;
      err_h e = vm_obj_from_json(&parsed, (const char*)s_mqtt_recv_buf, len);
      if (e == NULL) {
        e = vm_obj_link_direct(out, 0u, parsed);
        if (e != NULL) {
          vm_obj_dyn_release(parsed);
        }
      }
      BLOCK_CALL(e, b);
    } else if (out != NULL && out->head.d.obj_t == VM_OBJ_STR) {
      BLOCK_CALL(write_text_object(out, s_mqtt_recv_buf, len), b);
    } else if (out != NULL) {
      float parsed = 0.0f;
      if (parse_scalar_text((const char*)s_mqtt_recv_buf, &parsed)) {
        BLOCK_CALL(VM_OBJ_SET_SCALAR(parsed, out), b);
      }
    }
  }
  vm_block_set_eno(b, !vm_block_failed(b));
}

// MQTT receive
VM_BLOCK_TYPE_DEFINE(VM_BLK_MQTT_RECV, 24, .run = vm_blk_mqtt_recv, .check = vm_verify_mqtt_recv, .max_q = 1,
                     .state_len = sizeof(vm_block_mqtt_recv_data_t));
