#include "vm_sub.h"
#include <string.h>
#include "cmd.h"
#include "data_matrix.h"
#include "esp_log.h"
#include "vm_errors.h"
#include "freertos/FreeRTOS.h"
#include "vm_router.h"
#include "utils.h"
#include "vm_exec.h"
#include "vm_obj_access.h"
#include "vm_obj_dyn.h"
#include "vm_store.h"
#include "vm_wire.h"

#define TAG __FILE_NAME__

/* Deepest PTR nesting walked below a subscribed object. */
#define SUB_MAX_DEPTH 8u

/* Frame header (op, record count): the data of a PUSH out of the port VM_STREAM, [hdr PUSH, MODULE_ID_VM] before it. */
#define SUB_FRAME_HDR_LEN 2u
/* Value record head (vm_wire_data_t) and describe record without its name
   (vm_wire_obj_t): the SET_DATA / ADD_OBJECTS layouts. */
#define SUB_VALUE_HDR_LEN sizeof(vm_wire_data_t)
#define SUB_DESC_HDR_LEN  sizeof(vm_wire_obj_t)

/* ---------------------------------------------------------------------------
 * Subscription list
 *
 * The list is written by the interface task and read by the VM task. A new
 * list is staged under s_mux and taken over by the VM task at the start of its
 * next sample (or at once, under the program barrier, while the VM is
 * stopped), so the scan never sees a half-written list.
 * ------------------------------------------------------------------------- */

static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;
static struct {
  uint16_t pending_ids[CONFIG_VM_SUB_MAX_SUBSCRIBERS];  // staged list
  uint16_t pending_count;
  bool pending;                                         // a staged list waits for the VM task

  uint16_t subscribed_ids[CONFIG_VM_SUB_MAX_SUBSCRIBERS];  // the list the sample scans
  uint16_t sub_count;
} s_list;

/* ---------------------------------------------------------------------------
 * Tracking table
 *
 * One entry per object reachable from the subscriptions: what was last sent.
 * Keyed by handle, so a pass needs no ID lookups (an arena ID is a registry
 * scan); the ID is looked up once, when the entry is made. A heap object's
 * handle can be freed and reused by another heap object, so its cached ID is
 * re-checked against the heap register (O(1)) every pass.
 *
 * An entry records what was handed to the stream. With no port linked from it
 * nothing is sampled, so the table keeps what was last sent and a link made
 * later gets every change since. What a linked port loses on its way (a busy
 * line) is not known here: like a watch's entry (SYS_WATCH.MD), it counts as
 * sent, and the next change sends the object again.
 *
 * Open addressing, linear probing, sized for a load of at most 2/3. Entries
 * not reached in a pass are removed at its end.
 * ------------------------------------------------------------------------- */

#define SUB_SLOTS (CONFIG_VM_SUB_MAX_TRACKED + CONFIG_VM_SUB_MAX_TRACKED / 2u)
/* track_t.head: 15-bit header hash | the seen flag */
#define SUB_HEAD_HASH 0x7FFFu
#define SUB_SEEN      0x8000u /* reached in this pass */

typedef struct {
  vm_obj_h obj;    /* NULL: free slot */
  uint32_t value;  /* hash of the value last sent */
  uint16_t id;     /* wire ID (VM_OBJ_ID_DYN_BIT set for heap objects) */
  uint16_t head;   /* hash of the header last described | SUB_SEEN */
} track_t;

static struct {
  track_t slots[SUB_SLOTS];
  uint16_t count;
  bool full_reported;
} s_track;

/* ---------------------------------------------------------------------------
 * Frames
 *
 * Two frames are filled side by side: describe records (ADD_OBJECTS layout, heap
 * objects) and value records (SET_DATA layout). A value frame goes out only after
 * every describe queued before it, so the app never gets a value for an object
 * it can't interpret. Static: only one sample runs at a time (the VM task, or
 * the interface task under the program barrier).
 * ------------------------------------------------------------------------- */

/* A frame's limit: the buffer, or less when a PUSH carries less. */
#define SUB_FRAME_CAP ((size_t)(CONFIG_VM_SUB_MAX_FRAME_LEN < CMD_DATA_MAX ? CONFIG_VM_SUB_MAX_FRAME_LEN : CMD_DATA_MAX))
/* An empty frame takes any one record: a describe with the longest name, a value record with one element. */
_Static_assert(SUB_FRAME_CAP >= SUB_FRAME_HDR_LEN + SUB_DESC_HDR_LEN + VM_OBJ_NAME_MAX &&
                   SUB_FRAME_CAP >= SUB_FRAME_HDR_LEN + SUB_VALUE_HDR_LEN + sizeof(uint64_t),
               "CONFIG_VM_SUB_MAX_FRAME_LEN is too small for one telemetry record");

typedef struct {
  uint8_t buf[CONFIG_VM_SUB_MAX_FRAME_LEN];
  size_t len;
  uint8_t count;
  uint8_t packet;
} sub_frame_t;

/* A slave board's VM telemetry frame: relay up to linked consumers (e.g. the app's BLE session) except where it came from. */
static void vm_stream_in(data_matrix_port_t* self, data_matrix_port_id_t from, uint8_t flags, const uint8_t* data,
                         uint32_t len) {
  data_matrix_send_except(self, from, flags, data, len);
}

/* The telemetry out (and relay in from slave board sessions): its links say where it goes (the app's session). */
static data_matrix_port_t s_port = {.id = DATA_MATRIX_PORT(DATA_MATRIX_PORT_MODULE, MODULE_ID_VM), .in = vm_stream_in};

static struct {
  sub_frame_t desc;
  sub_frame_t value;
} s_frames;

static void frame_init(sub_frame_t* f, uint8_t packet) {
  f->packet = packet;
  f->buf[0] = packet;
  f->buf[1] = 0;
  f->len = SUB_FRAME_HDR_LEN;
  f->count = 0;
}

static void frame_send(sub_frame_t* f) {
  if (f->count == 0) return;
  f->buf[1] = f->count;
  ESP_LOGD(TAG, "TX 0x%02X: %u records (%u bytes)", (unsigned)f->packet, (unsigned)f->count, (unsigned)f->len);
  data_matrix_push(&s_port, 0, NULL, 0, f->buf, (uint32_t)f->len);
  frame_init(f, f->packet);
}

/* Send describes, then the values that may reference them. */
static void flush_values(void) {
  frame_send(&s_frames.desc);
  frame_send(&s_frames.value);
}

/* Room for `need` more bytes and one more record in f. */
static inline bool frame_fits(const sub_frame_t* f, size_t need) {
  return f->count < UINT8_MAX && f->len + need <= SUB_FRAME_CAP;
}

/* ---------------------------------------------------------------------------
 * Hashes (FNV-1a)
 * ------------------------------------------------------------------------- */

#define FNV_INIT 2166136261u

static inline uint32_t fnv(uint32_t h, const uint8_t* p, size_t n) {
  for (size_t i = 0; i < n; i++) {
    h = (h ^ p[i]) * 16777619u;
  }
  return h;
}

/* Header as the app sees it: type, size, name. The flags are not part of it. */
static uint16_t head_hash(vm_obj_h o) {
  uint8_t shape[4] = {(uint8_t)o->head.payload_size, (uint8_t)(o->head.payload_size >> 8), o->head.d.obj_t,
                      o->head.f.tagged ? o->head.d.name_size : 0};
  uint32_t h = fnv(FNV_INIT, shape, sizeof(shape));
  if (shape[3]) h = fnv(h, o->payload + o->head.payload_size, shape[3]);
  return (uint16_t)((h ^ (h >> 16)) & SUB_HEAD_HASH);
}

/* ---------------------------------------------------------------------------
 * Tracking table operations
 * ------------------------------------------------------------------------- */

static inline uint32_t slot_of(vm_obj_h o) {
  uint32_t k = (uint32_t)(uintptr_t)o >> 2;
  return (k * 2654435761u) % SUB_SLOTS;
}

static void track_clear(void) {
  memset(s_track.slots, 0, sizeof(s_track.slots));
  s_track.count = 0;
  s_track.full_reported = false;
}

/* The entry for o, created if missing. *is_new tells the caller nothing has
   been sent for it yet. NULL when the table is full. */
static track_t* track_get(vm_obj_h o, bool* is_new) {
  uint32_t i = slot_of(o);
  while (s_track.slots[i].obj) {
    if (s_track.slots[i].obj == o) {
      track_t* t = &s_track.slots[i];
      /* A heap handle can be freed and handed to another heap object. */
      if ((t->id & VM_OBJ_ID_DYN_BIT) && vm_obj_dyn_get_by_id(t->id & (uint16_t)~VM_OBJ_ID_DYN_BIT) != o) {
        t->id = vm_obj_get_id(o);
        *is_new = true;
      } else {
        *is_new = false;
      }
      return t;
    }
    i = (i + 1u) % SUB_SLOTS;
  }

  if (s_track.count >= CONFIG_VM_SUB_MAX_TRACKED) {
    if (!s_track.full_reported) {
      s_track.full_reported = true;
      err_report(ERR_NEW(ERR_FULL, .max = CONFIG_VM_SUB_MAX_TRACKED));
    }
    return NULL;
  }
  s_track.slots[i] = (track_t){.obj = o, .value = 0, .id = vm_obj_get_id(o), .head = 0};
  s_track.count++;
  *is_new = true;
  return &s_track.slots[i];
}

/* Wire ID of an object, from its entry when it has one. */
static uint16_t wire_id(vm_obj_h o) {
  if (!o) return VM_ID_NONE;
  uint32_t i = slot_of(o);
  while (s_track.slots[i].obj) {
    if (s_track.slots[i].obj == o) return s_track.slots[i].id;
    i = (i + 1u) % SUB_SLOTS;
  }
  return vm_obj_get_id(o);
}

/* Drop entries not reached in this pass; clear the seen mark on the rest.
   Backward-shift deletion keeps every probe chain intact without tombstones. */
static void track_sweep(void) {
  for (uint32_t i = 0; i < SUB_SLOTS;) {
    if (!s_track.slots[i].obj) {
      i++;
      continue;
    }
    if (s_track.slots[i].head & SUB_SEEN) {
      s_track.slots[i].head &= (uint16_t)~SUB_SEEN;
      i++;
      continue;
    }
    uint32_t hole = i;
    uint32_t j = i;
    for (;;) {
      j = (j + 1u) % SUB_SLOTS;
      if (!s_track.slots[j].obj) break;
      uint32_t home = slot_of(s_track.slots[j].obj);
      /* Entry j may move into the hole if its home is not in (hole, j]. */
      bool stays = (hole <= j) ? (hole < home && home <= j) : (hole < home || home <= j);
      if (!stays) {
        s_track.slots[hole] = s_track.slots[j];
        hole = j;
      }
    }
    s_track.slots[hole].obj = NULL;
    s_track.count--;
    /* Slot i now holds a shifted entry (or is free): look at it again. */
  }
}

/* ---------------------------------------------------------------------------
 * Records
 * ------------------------------------------------------------------------- */

/* Describe record: vm_wire_obj_t, then the name. Same layout as an ADD_OBJECTS
   record, so the app parses both with one decoder. */
static void emit_describe(const track_t* t, vm_obj_h o) {
  uint16_t id = t->id;
  uint8_t name_len = o->head.f.tagged ? o->head.d.name_size : 0;
  size_t need = SUB_DESC_HDR_LEN + name_len;
  if (!frame_fits(&s_frames.desc, need)) frame_send(&s_frames.desc);

  vm_wire_obj_t rec = {.id = id, .head = vm_wire_head_pack(&o->head, name_len)};
  uint8_t* p = s_frames.desc.buf + s_frames.desc.len;
  memcpy(p, &rec, sizeof(rec));
  if (name_len) memcpy(p + SUB_DESC_HDR_LEN, o->payload + o->head.payload_size, name_len);
  s_frames.desc.len += need;
  s_frames.desc.count++;
}

/* Value records: vm_wire_data_t, then the data. An object larger than a frame
   goes out in several records; start_idx counts elements (a PTR element is its
   child's u16 ID). */
static void emit_value(const track_t* t, vm_obj_h o) {
  uint16_t id = t->id;
  bool is_ptr = (vm_obj_t_e)o->head.d.obj_t == VM_OBJ_PTR;
  uint16_t items = vm_obj_get_items_cnt(o);
  size_t elem = is_ptr ? VM_OBJ_PTR_WIRE_SIZE : vm_obj_get_type_size(o);
  if (elem == 0) return;

  uint16_t start = 0;
  do {
    if (!frame_fits(&s_frames.value, SUB_VALUE_HDR_LEN + (items ? elem : 0))) flush_values();

    size_t room = (SUB_FRAME_CAP - s_frames.value.len - SUB_VALUE_HDR_LEN) / elem;
    uint16_t n = (uint16_t)((size_t)(items - start) < room ? (size_t)(items - start) : room);
    uint16_t byte_len = (uint16_t)(n * elem);

    vm_wire_data_t rec = {.id = id, .start_idx = start, .byte_len = byte_len};
    uint8_t* p = s_frames.value.buf + s_frames.value.len;
    memcpy(p, &rec, sizeof(rec));
    if (is_ptr) {
      vm_obj_h* children = (vm_obj_h*)o->payload;
      for (uint16_t k = 0; k < n; k++) {
        const uint16_t cid = wire_id(children[start + k]);
        memcpy(p + SUB_VALUE_HDR_LEN + k * VM_OBJ_PTR_WIRE_SIZE, &cid, sizeof(cid));
      }
    } else if (byte_len) {
      memcpy(p + SUB_VALUE_HDR_LEN, o->payload + (size_t)start * elem, byte_len);
    }
    s_frames.value.len += SUB_VALUE_HDR_LEN + byte_len;
    s_frames.value.count++;
    start = (uint16_t)(start + n);
  } while (start < items);
}

/* ---------------------------------------------------------------------------
 * Walk
 *
 * Post-order: children are tracked (and their IDs known) before their parent's
 * value is hashed. A PTR's value is its list of child IDs, so a child swapped
 * for another one resends the parent. Every object is visited once per pass
 * however many subscriptions reach it.
 * ------------------------------------------------------------------------- */

static void walk(vm_obj_h o, uint8_t depth) {
  if (!o || depth > SUB_MAX_DEPTH) return;

  bool is_new;
  track_t* t = track_get(o, &is_new);
  if (!t || t->id == VM_ID_NONE) return;
  if (t->head & SUB_SEEN) return;
  t->head |= SUB_SEEN;

  bool is_ptr = (vm_obj_t_e)o->head.d.obj_t == VM_OBJ_PTR;
  uint16_t items = vm_obj_get_items_cnt(o);
  if (is_ptr) {
    vm_obj_h* children = (vm_obj_h*)o->payload;
    /* Inserting never moves an entry (only the end-of-pass sweep does), so t
       stays valid while the children are added. */
    for (uint16_t i = 0; i < items; i++) walk(children[i], (uint8_t)(depth + 1u));
  }

  uint32_t value = FNV_INIT;
  if (is_ptr) {
    vm_obj_h* children = (vm_obj_h*)o->payload;
    for (uint16_t i = 0; i < items; i++) {
      uint16_t cid = wire_id(children[i]);
      value = fnv(value, (const uint8_t*)&cid, sizeof(cid));
    }
  } else {
    value = fnv(value, o->payload, o->head.payload_size);
  }

  bool resend = is_new;

  /* Heap objects are unknown to the app until described; program objects it
     uploaded itself. */
  if (t->id & VM_OBJ_ID_DYN_BIT) {
    uint16_t head = head_hash(o);
    if (resend || head != (t->head & SUB_HEAD_HASH)) {
      t->head = (uint16_t)(head | SUB_SEEN);
      emit_describe(t, o);
      resend = true; /* a re-described object is sent in full */
    }
  }

  if (resend || value != t->value) {
    t->value = value;
    emit_value(t, o);
  }
}

/* Take over a list staged by vm_sub_subscribe(). Every object is sent in full
   at the next sample (the table starts empty). */
static void take_pending(void) {
  portENTER_CRITICAL(&s_mux);
  bool pending = s_list.pending;
  if (pending) {
    memcpy(s_list.subscribed_ids, s_list.pending_ids, (size_t)s_list.pending_count * sizeof(uint16_t));
    s_list.sub_count = s_list.pending_count;
    s_list.pending = false;
  }
  portEXIT_CRITICAL(&s_mux);
  if (pending) track_clear();
}

/* Nothing is sampled with no port linked from the stream: the table keeps what was last sent. */
static void sample(void) {
  if (s_list.sub_count == 0 || !data_matrix_linked(&s_port)) return;

  frame_init(&s_frames.desc, VM_OP_ADD_OBJECTS);
  frame_init(&s_frames.value, VM_OP_DATA);
  for (uint16_t i = 0; i < s_list.sub_count; i++) {
    walk(vm_obj_lookup_by_id(s_list.subscribed_ids[i]), 0);
  }
  flush_values();
  track_sweep();
}

/* ---------------------------------------------------------------------------
 * Public API
 * ------------------------------------------------------------------------- */

err_h vm_sub_init(void) {
  ERR_TRY(data_matrix_register(&s_port));
  ERR_TRY(vm_exec_add_hooks((vm_exec_hooks_t){.sample = vm_sub_scan}));
  return NULL;
}

err_h vm_sub_subscribe(const uint16_t* ids, uint16_t count) {
  ERR_CHECK_RANGE(count, 0, CONFIG_VM_SUB_MAX_SUBSCRIBERS);
  if (count) ERR_CHECK(ids != NULL, ERR_NULL_PTR);

  portENTER_CRITICAL(&s_mux);
  if (count) memcpy(s_list.pending_ids, ids, (size_t)count * sizeof(uint16_t));
  s_list.pending_count = count;
  s_list.pending = true;
  portEXIT_CRITICAL(&s_mux);
  ESP_LOGD(TAG, "subscribed to %u objects", (unsigned)count);

  /* A running program sends the snapshot after its next pass. A stopped one
     has no next pass, so it is sent now, under the program barrier (which is
     only taken while stopped: it would cancel a running or frozen pass). */
  if (vm_exec_mode() != VM_RUN_STOPPED) return NULL;
  vm_run_mode_e previous;
  ERR_TRY(vm_exec_program_lock(&previous));
  vm_sub_scan();
  vm_exec_program_unlock(previous);
  return NULL;
}

void vm_sub_scan(void) {
  take_pending();
  sample();
}

void vm_sub_reset(void) {
  portENTER_CRITICAL(&s_mux);
  s_list.pending = false;
  s_list.pending_count = 0;
  s_list.sub_count = 0;
  portEXIT_CRITICAL(&s_mux);
  track_clear();
  ESP_LOGD(TAG, "subscriptions cleared");
}

uint16_t vm_sub_count(void) {
  return s_list.sub_count;
}

const uint16_t* vm_sub_get_ids(uint16_t* out_count) {
  if (out_count) *out_count = s_list.sub_count;
  return s_list.subscribed_ids;
}
