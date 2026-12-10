#pragma once
/* The VM's host tests' side (vm_core and vm_blocks): a program built as the app builds it and loaded through the real
 * router (MODULE_ID_VM), the passes run on the VM's own task (host_idle / host_ms), the objects read where they live,
 * and what the VM sends (errors, events, telemetry) caught. Header only: each test file is one executable. */
#include <string.h>

#include "data_matrix.h"
#include "err_sink.h"
#include "host_freertos.h"
#include "router.h"
#include "sys_event.h"
#include "unity.h"
#include "vm_exec.h"
#include "vm_loader.h"
#include "vm_obj_access.h"
#include "vm_retain.h"
#include "vm_router.h"
#include "vm_sub.h"
#include "vm_wire.h"

#define VMH_MAX_OBJ    48
#define VMH_MAX_FRAMES 96
#define VMH_FRAME      400  // payload bytes of one load frame (the app's budget)
#define VMH_ARENA      65536u

/* ---- The router ---- */

/* One VM op: [MODULE_ID_VM][dir][op][payload]; the answer in `reply` (may be NULL). */
static inline err_h vmh_op_dir(uint8_t dir, uint8_t op, const void* payload, uint32_t len, void* reply, uint32_t cap,
                               uint32_t* reply_len) {
  static uint8_t req[3 + VMH_FRAME + 64];
  TEST_ASSERT_TRUE_MESSAGE(len <= VMH_FRAME + 64, "frame too long for the test's buffer");
  req[0] = MODULE_ID_VM;
  req[1] = dir;
  req[2] = op;
  if (len > 0) memcpy(req + 3, payload, len);
  uint8_t sink[64];
  cmd_out_t out = {.data = reply ? reply : sink, .cap = reply ? cap : sizeof(sink), .len = 0};
  err_h e = router_route((cmd_in_t){req, 3u + len}, &out);
  if (reply_len) *reply_len = out.len;
  return e;
}

static inline err_h vmh_op(uint8_t op, const void* payload, uint32_t len) {
  return vmh_op_dir(CMD_DIR_WRITE, op, payload, len, NULL, 0, NULL);
}

static inline err_h vmh_exec(vm_exec_command_e cmd) {
  const vm_wire_exec_t rec = {.command = (uint8_t)cmd};
  return vmh_op(VM_OP_EXEC, &rec, sizeof(rec));
}

static inline vm_wire_status_t vmh_status(void) {
  vm_wire_status_t s = {0};
  uint32_t n = 0;
  TEST_ASSERT_NULL(vmh_op_dir(CMD_DIR_READ, VM_OP_STATUS, NULL, 0, &s, sizeof(s), &n));
  TEST_ASSERT_EQUAL_UINT32(sizeof(s), n);
  return s;
}

/* The tag of a chain's outermost node under the router's context (ERR_ROUTER_KEY, ERR_ROUTER_OP), then frees it: 0 for none. */
static inline uint32_t vmh_tag(err_h e) {
  err_h n = e;
  while (n != NULL && (err_tag(n) == ERR_ROUTER_KEY || err_tag(n) == ERR_ROUTER_OP)) n = err_cause(n);
  const uint32_t tag = n ? err_tag(n) : 0;
  err_free(e);
  return tag;
}

/* Whether a chain holds `tag` anywhere, then frees it. */
static inline bool vmh_has(err_h e, uint32_t tag) {
  const bool found = e != NULL && err_find(e, tag) != NULL;
  err_free(e);
  return found;
}

/* ---- A program, built as the app builds it ---- */

typedef struct {
  uint16_t objs, accs, blks;
  uint8_t type[VMH_MAX_OBJ];
  uint16_t plain[VMH_MAX_OBJ];  // the whole-object accessor of an object, VM_ID_NONE until made
  uint32_t arena;
  struct {
    uint8_t op;
    uint16_t len;
    uint8_t data[VMH_FRAME];
  } frame[VMH_MAX_FRAMES];
  uint16_t nframes;
} vmh_prog_t;

static inline void vmh_init(vmh_prog_t* p) {
  memset(p, 0, sizeof(*p));
  memset(p->plain, 0xFF, sizeof(p->plain));
  p->arena = VMH_ARENA;
}

/* Appends a record to the last frame of `op` (a batch: vm_wire_count_t, then records), or starts a frame. */
static inline void vmh_record(vmh_prog_t* p, uint8_t op, const void* rec, uint16_t len) {
  if (p->nframes == 0 || p->frame[p->nframes - 1].op != op || p->frame[p->nframes - 1].len + len > VMH_FRAME ||
      p->frame[p->nframes - 1].data[0] == 255) {
    TEST_ASSERT_TRUE_MESSAGE(p->nframes < VMH_MAX_FRAMES, "too many frames");
    p->frame[p->nframes].op = op;
    p->frame[p->nframes].len = 1;
    p->frame[p->nframes].data[0] = 0;
    p->nframes++;
  }
  uint8_t* f = p->frame[p->nframes - 1].data;
  memcpy(f + p->frame[p->nframes - 1].len, rec, len);
  p->frame[p->nframes - 1].len += len;
  f[0]++;
}

/* An object of `n` elements: its id. The memory size of a PTR element is the VM's (vm_type_width). */
static inline uint16_t vmh_obj(vmh_prog_t* p, vm_obj_t_e type, uint16_t n, uint8_t flags, const char* name) {
  TEST_ASSERT_TRUE_MESSAGE(p->objs < VMH_MAX_OBJ, "too many objects");
  const uint16_t id = p->objs++;
  p->type[id] = (uint8_t)type;
  const uint8_t name_len = name ? (uint8_t)strlen(name) : 0;
  uint8_t rec[sizeof(vm_wire_obj_t) + VM_OBJ_NAME_MAX + 1];
  const vm_wire_obj_t o = {
      .id = id,
      .head = {.payload_size = (uint16_t)(n * vm_type_width(type)),
               .type_name = (uint8_t)((uint8_t)type | (uint8_t)(name_len << VM_WIRE_HEAD_NAME_SHIFT)),
               .flags = flags},
  };
  memcpy(rec, &o, sizeof(o));
  if (name_len) memcpy(rec + sizeof(o), name, name_len);
  vmh_record(p, VM_OP_ADD_OBJECTS, rec, (uint16_t)(sizeof(o) + name_len));
  return id;
}

/* Initial (or, after the start, runtime) data: `len` wire bytes from element `start`. */
static inline void vmh_data(vmh_prog_t* p, uint16_t id, uint16_t start, const void* data, uint16_t len) {
  uint8_t rec[sizeof(vm_wire_data_t) + 192];
  TEST_ASSERT_TRUE(len <= 192);
  const vm_wire_data_t d = {.id = id, .start_idx = start, .byte_len = len};
  memcpy(rec, &d, sizeof(d));
  memcpy(rec + sizeof(d), data, len);
  vmh_record(p, VM_OP_DATA, rec, (uint16_t)(sizeof(d) + len));
}

static inline uint16_t vmh_f(vmh_prog_t* p, float v) {
  const uint16_t id = vmh_obj(p, VM_OBJ_F, 1, VM_OBJ_F_MUTABLE, NULL);
  vmh_data(p, id, 0, &v, sizeof(v));
  return id;
}

static inline uint16_t vmh_b(vmh_prog_t* p, bool v) {
  const uint16_t id = vmh_obj(p, VM_OBJ_B, 1, VM_OBJ_F_MUTABLE, NULL);
  const uint8_t b = v ? 1 : 0;
  vmh_data(p, id, 0, &b, 1);
  return id;
}

static inline uint16_t vmh_u32(vmh_prog_t* p, uint32_t v) {
  const uint16_t id = vmh_obj(p, VM_OBJ_U32, 1, VM_OBJ_F_MUTABLE, NULL);
  vmh_data(p, id, 0, &v, sizeof(v));
  return id;
}

static inline uint16_t vmh_i32(vmh_prog_t* p, int32_t v) {
  const uint16_t id = vmh_obj(p, VM_OBJ_I32, 1, VM_OBJ_F_MUTABLE, NULL);
  vmh_data(p, id, 0, &v, sizeof(v));
  return id;
}

/* An accessor over `root` with `count` index steps (`steps`: vm_wire_idx_*_t records, `len` bytes): its id. */
static inline uint16_t vmh_acc(vmh_prog_t* p, uint16_t root, uint8_t count, const void* steps, uint8_t len) {
  const uint16_t id = p->accs++;
  uint8_t rec[sizeof(vm_wire_acc_t) + 64];
  const vm_wire_acc_t a = {.acc_id = id, .root_obj_id = root, .idx_count = count, .idx_len = len};
  memcpy(rec, &a, sizeof(a));
  if (len) memcpy(rec + sizeof(a), steps, len);
  vmh_record(p, VM_OP_ADD_ACCESSORS, rec, (uint16_t)(sizeof(a) + len));
  return id;
}

/* An accessor to element `i` of `root` (one literal step). */
static inline uint16_t vmh_at(vmh_prog_t* p, uint16_t root, uint32_t i) {
  const vm_wire_idx_literal_t step = {.kind = VM_IDX_LITERAL, .value = i};
  return vmh_acc(p, root, 1, &step, sizeof(step));
}

/* The whole-object accessor of `obj` (made once): what a pin wired to the object reads. */
static inline uint16_t vmh_pin(vmh_prog_t* p, uint16_t obj) {
  if (p->plain[obj] == VM_ID_NONE) p->plain[obj] = vmh_acc(p, obj, 0, NULL, 0);
  return p->plain[obj];
}

/* A block: inputs and enables are accessor ids (VM_ID_NONE: unwired), outputs and the ENO object ids. */
typedef struct {
  uint8_t type;
  uint8_t nin, nout, nen;
  uint16_t in[16], out[16], en[16];
  const void* state;
  uint16_t state_len;
  uint16_t eno;  // 0 in a literal: give VM_ID_NONE for none (vmh_block fills it when the struct says has_eno false)
  bool has_eno;
  uint8_t en_mode;
  uint8_t on_error;
} vmh_blk_t;

static inline uint16_t vmh_block(vmh_prog_t* p, const vmh_blk_t* b) {
  const uint16_t id = p->blks++;
  TEST_ASSERT_TRUE_MESSAGE(p->nframes < VMH_MAX_FRAMES, "too many frames");
  const vm_wire_block_t head = {
      .blk_id = id,
      .block_idx = id,
      .block_type = b->type,
      .in_cnt = b->nin,
      .q_cnt = b->nout,
      .en_cnt = b->nen,
      .en_mode = b->en_mode,
      .on_error = b->on_error,
      .custom_len = b->state_len,
      .eno_obj_id = b->has_eno ? b->eno : VM_ID_NONE,
  };
  uint8_t* f = p->frame[p->nframes].data;
  uint16_t n = 0;
  memcpy(f, &head, sizeof(head));
  n += sizeof(head);
  memcpy(f + n, b->in, (size_t)b->nin * 2u);
  n += (uint16_t)(b->nin * 2u);
  memcpy(f + n, b->out, (size_t)b->nout * 2u);
  n += (uint16_t)(b->nout * 2u);
  memcpy(f + n, b->en, (size_t)b->nen * 2u);
  n += (uint16_t)(b->nen * 2u);
  TEST_ASSERT_TRUE(n + b->state_len <= VMH_FRAME);
  if (b->state_len) memcpy(f + n, b->state, b->state_len);
  n += b->state_len;
  p->frame[p->nframes].op = VM_OP_ADD_BLOCK;
  p->frame[p->nframes].len = n;
  p->nframes++;
  return id;
}

/* OPEN, then every frame in the order the app sends them (objects, data, accessors, blocks): the first failure. */
static inline err_h vmh_load(const vmh_prog_t* p) {
  const vm_wire_open_t open = {.obj_cnt = p->objs, .acc_cnt = p->accs, .blk_cnt = p->blks, .total_size = p->arena};
  err_h e = vmh_op(VM_OP_OPEN, &open, sizeof(open));
  if (e) return e;
  static const uint8_t order[] = {VM_OP_ADD_OBJECTS, VM_OP_DATA, VM_OP_ADD_ACCESSORS, VM_OP_ADD_BLOCK};
  for (size_t k = 0; k < sizeof(order); k++) {
    for (uint16_t i = 0; i < p->nframes; i++) {
      if (p->frame[i].op != order[k]) continue;
      e = vmh_op(p->frame[i].op, p->frame[i].data, p->frame[i].len);
      if (e) return e;
    }
  }
  return NULL;
}

/* ---- Running ---- */

/* The VM task notices a command when its idle wait ends (10 ms): this lets it, and runs what follows. */
#define VMH_NOTICE_MS 10u

/* Load and start in scan mode (nothing runs until vmh_pass). */
static inline void vmh_start_scan(const vmh_prog_t* p) {
  TEST_ASSERT_NULL(vmh_load(p));
  TEST_ASSERT_NULL(vmh_exec(VM_EXEC_SCAN_MODE));
  host_ms(VMH_NOTICE_MS);
}

/* Scan mode: exactly one pass. */
static inline void vmh_pass(void) {
  const uint32_t before = vm_exec_pass_count();
  TEST_ASSERT_NULL(vmh_exec(VM_EXEC_ONCE));
  host_ms(VMH_NOTICE_MS);
  TEST_ASSERT_EQUAL_UINT32_MESSAGE(before + 1u, vm_exec_pass_count(), "one ONCE, one pass");
}

static inline void vmh_passes(uint32_t n) {
  for (uint32_t i = 0; i < n; i++) vmh_pass();
}

/* A runtime write (DATA while running): applied at the start of the next pass. */
static inline err_h vmh_write(uint16_t id, uint16_t start, const void* data, uint16_t len) {
  uint8_t frame[1 + sizeof(vm_wire_data_t) + 64];
  const vm_wire_data_t d = {.id = id, .start_idx = start, .byte_len = len};
  frame[0] = 1;
  memcpy(frame + 1, &d, sizeof(d));
  memcpy(frame + 1 + sizeof(d), data, len);
  return vmh_op(VM_OP_DATA, frame, (uint32_t)(1 + sizeof(d) + len));
}

static inline err_h vmh_write_f(uint16_t id, float v) {
  return vmh_write(id, 0, &v, sizeof(v));
}

static inline err_h vmh_write_b(uint16_t id, bool v) {
  const uint8_t b = v ? 1 : 0;
  return vmh_write(id, 0, &b, 1);
}

static inline err_h vmh_write_u32(uint16_t id, uint32_t v) {
  return vmh_write(id, 0, &v, sizeof(v));
}

/* ---- Reading the objects where they live ---- */

static inline vm_obj_h vmh_object(uint16_t id) {
  vm_obj_h o = vm_obj_lookup_by_id(id);
  TEST_ASSERT_NOT_NULL_MESSAGE(o, "no such object");
  return o;
}

static inline float vmh_get_f(uint16_t id, uint16_t i) {
  float v;
  memcpy(&v, vmh_object(id)->payload + (size_t)i * 4u, sizeof(v));
  return v;
}

static inline bool vmh_get_b(uint16_t id) {
  return vmh_object(id)->payload[0] != 0;
}

static inline uint32_t vmh_get_u32(uint16_t id, uint16_t i) {
  uint32_t v;
  memcpy(&v, vmh_object(id)->payload + (size_t)i * 4u, sizeof(v));
  return v;
}

static inline int32_t vmh_get_i32(uint16_t id, uint16_t i) {
  int32_t v;
  memcpy(&v, vmh_object(id)->payload + (size_t)i * 4u, sizeof(v));
  return v;
}

static inline uint8_t vmh_get_u8(uint16_t id, uint16_t i) {
  return vmh_object(id)->payload[i];
}

/* ---- What the VM sends ---- */

/* The errors reported (err_report), by their outermost and their root tag. */
#define VMH_ERRS 32
typedef struct {
  uint32_t count;
  uint32_t outer[VMH_ERRS];
  uint32_t root[VMH_ERRS];
} vmh_errors_t;
static vmh_errors_t vmh_errs;

static inline void vmh_sink(err_h chain, const cmd_req_t* cmd) {
  (void)cmd;
  if (vmh_errs.count < VMH_ERRS) {
    vmh_errs.outer[vmh_errs.count] = err_tag(chain);
    vmh_errs.root[vmh_errs.count] = err_root_tag(chain);
  }
  vmh_errs.count++;
}

/* How many reported errors have `tag` as outermost or root tag. */
static inline uint32_t vmh_errors_with(uint32_t tag) {
  uint32_t n = 0;
  for (uint32_t i = 0; i < vmh_errs.count && i < VMH_ERRS; i++) n += (vmh_errs.outer[i] == tag || vmh_errs.root[i] == tag);
  return n;
}

/* The telemetry: every PUSH out of the VM's port, caught by a port of the test linked from it. */
#define VMH_TELE_FRAMES 32
#define VMH_TELE_BYTES  600
typedef struct {
  uint32_t count;
  uint16_t len[VMH_TELE_FRAMES];
  uint8_t data[VMH_TELE_FRAMES][VMH_TELE_BYTES];
} vmh_tele_t;
static vmh_tele_t vmh_tele;

static inline void vmh_tele_in(data_matrix_port_t* self, data_matrix_port_id_t from, uint8_t flags, const uint8_t* data,
                               uint32_t len) {
  (void)self;
  (void)from;
  (void)flags;
  if (vmh_tele.count < VMH_TELE_FRAMES && len <= VMH_TELE_BYTES) {
    memcpy(vmh_tele.data[vmh_tele.count], data, len);
    vmh_tele.len[vmh_tele.count] = (uint16_t)len;
  }
  vmh_tele.count++;
}

#define VMH_TEST_PORT DATA_MATRIX_PORT(DATA_MATRIX_PORT_MODULE, 0xEE)
static data_matrix_port_t vmh_port = {.id = VMH_TEST_PORT, .in = vmh_tele_in};

/* The last value record of object `id` in the telemetry (`start` and its bytes): false when none came. */
static inline bool vmh_tele_value(uint16_t id, uint16_t* start, const uint8_t** bytes, uint16_t* len) {
  bool found = false;
  for (uint32_t f = 0; f < vmh_tele.count && f < VMH_TELE_FRAMES; f++) {
    const uint8_t* d = vmh_tele.data[f];
    const uint16_t n = vmh_tele.len[f];
    const uint16_t at = CMD_HEAD;  // [hdr PUSH, MODULE_ID_VM][op][n] records
    if (n < at + 2u) continue;
    if (d[at] != VM_OP_DATA) continue;
    uint16_t off = (uint16_t)(at + 2u);
    for (uint8_t r = 0; r < d[at + 1] && off + sizeof(vm_wire_data_t) <= n; r++) {
      vm_wire_data_t rec;
      memcpy(&rec, d + off, sizeof(rec));
      off += sizeof(rec);
      if (rec.id == id) {
        *start = rec.start_idx;
        *bytes = d + off;
        *len = rec.byte_len;
        found = true;
      }
      off += rec.byte_len;
    }
  }
  return found;
}

/* The events of the VM (VM_EV_*), as they were delivered. */
#define VMH_EVENTS 32
typedef struct {
  uint32_t count;
  sys_event_key_t key[VMH_EVENTS];
  uint8_t data[VMH_EVENTS][4];
} vmh_events_t;
static vmh_events_t vmh_evs;

static inline err_h vmh_event_in(const sys_event_t* event, void* ctx) {
  (void)ctx;
  if (vmh_evs.count < VMH_EVENTS) {
    vmh_evs.key[vmh_evs.count] = event->key;
    memcpy(vmh_evs.data[vmh_evs.count], event->data, event->len < 4 ? event->len : 4);
  }
  vmh_evs.count++;
  return NULL;
}

/* How many events with `tag` (and, unless 0xFFFF, `channel`) were delivered. */
static inline uint32_t vmh_events_with(uint32_t tag, uint16_t channel) {
  uint32_t n = 0;
  for (uint32_t i = 0; i < vmh_evs.count && i < VMH_EVENTS; i++) {
    n += vmh_evs.key[i].tag == tag && (channel == 0xFFFFu || vmh_evs.key[i].channel == channel);
  }
  return n;
}

/* ---- The VM up, once per executable; and a clean slate before each test ---- */

/* Before UNITY_BEGIN, where a failed assert has nowhere to go: a step that fails is printed and ends the run. */
static inline void vmh_boot_step(const char* what, err_h e) {
  if (e == NULL) return;
  fprintf(stderr, "vmh_boot: %s failed: tag 0x%08X\n", what, (unsigned)err_tag(e));
  err_free(e);
  exit(1);
}

static inline void vmh_boot(void) {
  err_set_sink(vmh_sink);
  vmh_boot_step("vm_retain_init", vm_retain_init());  // the rest of the VM started before main
  vmh_boot_step("data_matrix_register", data_matrix_register(&vmh_port));
  const data_matrix_link_t link = {.from = DATA_MATRIX_PORT(DATA_MATRIX_PORT_MODULE, MODULE_ID_VM), .to = VMH_TEST_PORT};
  vmh_boot_step("data_matrix_connect", data_matrix_connect(&link));
  uint16_t h;
  const sys_event_key_t all_vm = {.tag = EVT_TAG(MODULE_ID_VM, SYS_EVENT_ANY_CODE), .source = SYS_EVENT_ANY_SOURCE,
                                  .channel = SYS_EVENT_ANY_CHANNEL};
  vmh_boot_step("sys_event_subscribe", sys_event_subscribe(all_vm, vmh_event_in, NULL, SYS_EVENT_RUN_INLINE, &h));
  host_idle();
}

/* Before each test: no program, normal speed, nothing caught. */
static inline void vmh_clean(void) {
  TEST_ASSERT_NULL(vmh_op(VM_OP_RESET, NULL, 0));
  err_free(vmh_exec(VM_EXEC_ACK_FAULT));  // a latch a test left: refused when none
  TEST_ASSERT_NULL(vmh_exec(VM_EXEC_RETAIN_CLEAR));  // no value kept from another test
  const vm_wire_speed_t speed = {.factor = 1, .step_ms = 10};
  TEST_ASSERT_NULL(vmh_op(VM_OP_SPEED, &speed, sizeof(speed)));
  const vm_wire_count_t none = {.n = 0};
  TEST_ASSERT_NULL(vmh_op(VM_OP_SUBSCRIBE, &none, sizeof(none)));
  host_ms(VMH_NOTICE_MS);
  memset(&vmh_errs, 0, sizeof(vmh_errs));
  memset(&vmh_tele, 0, sizeof(vmh_tele));
  memset(&vmh_evs, 0, sizeof(vmh_evs));
}
