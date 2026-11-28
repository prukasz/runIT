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
 * An entry records what was *handed to the transport*. A record the
 * transport refused (TX buffer full) or couldn't carry (link too small) marks
 * its object SUB_LOST, and the object is sent again at the next sample --
 * otherwise the app would keep a stale value until the next change. `resume`
 * is the first element that did not get through: an object larger than the
 * transport's queue goes out in several samples, each one continuing where the
 * last stopped (starting over every time, its tail would never arrive).
 *
 * Open addressing, linear probing, sized for a load of at most 2/3. Entries
 * not reached in a pass are removed at its end.
 * ------------------------------------------------------------------------- */

#define SUB_SLOTS (CONFIG_VM_SUB_MAX_TRACKED + CONFIG_VM_SUB_MAX_TRACKED / 2u)
/* track_t.head: 14-bit header hash | flags */
#define SUB_HEAD_HASH 0x3FFFu
#define SUB_LOST      0x4000u /* a record didn't reach the transport: resend from `resume` */
#define SUB_SEEN      0x8000u /* reached in this pass */

typedef struct {
  vm_obj_h obj;    /* NULL: free slot */
  uint32_t value;  /* hash of the value last sent */
  uint16_t id;     /* wire ID (VM_OBJ_ID_DYN_BIT set for heap objects) */
  uint16_t head;   /* hash of the header last described | SUB_LOST | SUB_SEEN */
  uint16_t resume; /* with SUB_LOST: the first element not delivered */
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
 * every describe queued before it. Once the transport refuses a frame, the
 * rest of the sample is held back: the pending values (they may reference a
 * lost describe) and everything not yet queued are marked lost and resent next
 * sample. So the app never gets a value for an object it can't interpret, and
 * a congested link isn't pushed further. Static: only one sample runs at a
 * time (the VM task, or the interface task under the program barrier).
 * ------------------------------------------------------------------------- */

/* A frame's limit: the buffer, or less when a PUSH carries less. */
#define SUB_FRAME_CAP ((size_t)(CONFIG_VM_SUB_MAX_FRAME_LEN < CMD_DATA_MAX ? CONFIG_VM_SUB_MAX_FRAME_LEN : CMD_DATA_MAX))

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
  bool refused; /* no port was linked from the stream for a frame in this sample */
} s_frames;

static inline void put_u16(uint8_t* p, uint16_t v) {
  p[0] = (uint8_t)(v & 0xFFu);
  p[1] = (uint8_t)(v >> 8);
}

static void frame_init(sub_frame_t* f, uint8_t packet) {
  f->packet = packet;
  f->buf[0] = packet;
  f->buf[1] = 0;
  f->len = SUB_FRAME_HDR_LEN;
  f->count = 0;
}

static void frame_lost(const sub_frame_t* f);

static void frame_send(sub_frame_t* f) {
  if (f->count == 0) return;
  f->buf[1] = f->count;
  ESP_LOGD(TAG, "TX 0x%02X: %u records (%u bytes)", (unsigned)f->packet, (unsigned)f->count, (unsigned)f->len);
  if (data_matrix_linked(&s_port)) {
    data_matrix_push(&s_port, 0, NULL, 0, f->buf, (uint32_t)f->len);
  } else { /* nobody to take it: what it held is sent again once a link is made */
    s_frames.refused = true;
    frame_lost(f);
    if (f == &s_frames.desc) { /* pending values may reference what was just lost */
      frame_lost(&s_frames.value);
      frame_init(&s_frames.value, s_frames.value.packet);
    }
  }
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
  s_track.slots[i] = (track_t){.obj = o, .value = 0, .id = vm_obj_get_id(o), .head = 0, .resume = 0};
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

/* The object has elements from `start` on that the transport did not take. Several records of one object can be lost
   (a refused frame, then the rest held back): the earliest start counts. */
static void track_lose(track_t* t, uint16_t start) {
  if (t->head & SUB_LOST) {
    if (start < t->resume) t->resume = start;
  } else {
    t->head |= SUB_LOST;
    t->resume = start;
  }
}

/* Rare path (a refused frame): a scan of the table per record. */
static void track_mark_lost(uint16_t id, uint16_t start) {
  for (uint32_t i = 0; i < SUB_SLOTS; i++) {
    if (s_track.slots[i].obj && s_track.slots[i].id == id) track_lose(&s_track.slots[i], start);
  }
}

/* Every object with a record in a frame the transport refused. */
static void frame_lost(const sub_frame_t* f) {
  size_t off = SUB_FRAME_HDR_LEN;
  for (uint8_t r = 0; r < f->count; r++) {
    if (f->packet == VM_OP_ADD_OBJECTS) {
      vm_wire_obj_t rec;
      memcpy(&rec, f->buf + off, sizeof(rec));
      track_mark_lost(rec.id, 0);
      off += sizeof(rec) + (rec.head.type_name >> VM_WIRE_HEAD_NAME_SHIFT);
    } else {
      vm_wire_data_t rec;
      memcpy(&rec, f->buf + off, sizeof(rec));
      track_mark_lost(rec.id, rec.start_idx);
      off += sizeof(rec) + rec.byte_len;
    }
  }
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
static void emit_describe(track_t* t, vm_obj_h o) {
  uint16_t id = t->id;
  uint8_t name_len = o->head.f.tagged ? o->head.d.name_size : 0;
  size_t need = SUB_DESC_HDR_LEN + name_len;
  if (!frame_fits(&s_frames.desc, need)) frame_send(&s_frames.desc);
  if (s_frames.refused || !frame_fits(&s_frames.desc, need)) { /* held back, or the link can't carry it */
    track_lose(t, 0);
    return;
  }

  vm_wire_obj_t rec = {.id = id, .head = vm_wire_head_pack(&o->head, name_len)};
  uint8_t* p = s_frames.desc.buf + s_frames.desc.len;
  memcpy(p, &rec, sizeof(rec));
  if (name_len) memcpy(p + SUB_DESC_HDR_LEN, o->payload + o->head.payload_size, name_len);
  s_frames.desc.len += need;
  s_frames.desc.count++;
}

/* Value records: vm_wire_data_t, then the data. An object larger than a frame
   goes out in several records; start_idx counts elements (a PTR element is its
   child's u16 ID). `from` is the element to begin with: 0, or where an earlier sample stopped. */
static void emit_value(track_t* t, vm_obj_h o, uint16_t from) {
  uint16_t id = t->id;
  bool is_ptr = (vm_obj_t_e)o->head.d.obj_t == VM_OBJ_PTR;
  uint16_t items = vm_obj_get_items_cnt(o);
  size_t elem = is_ptr ? VM_OBJ_PTR_WIRE_SIZE : vm_obj_get_type_size(o);
  if (elem == 0) return;

  uint16_t start = from < items ? from : 0;
  do {
    if (!frame_fits(&s_frames.value, SUB_VALUE_HDR_LEN + (items ? elem : 0))) flush_values();
    if (s_frames.refused || !frame_fits(&s_frames.value, SUB_VALUE_HDR_LEN + (items ? elem : 0))) { /* held back, or the link can't carry one element */
      track_lose(t, start);
      return;
    }

    size_t room = (SUB_FRAME_CAP - s_frames.value.len - SUB_VALUE_HDR_LEN) / elem;
    uint16_t n = (uint16_t)((items - start) < room ? (items - start) : room);
    uint16_t byte_len = (uint16_t)(n * elem);

    vm_wire_data_t rec = {.id = id, .start_idx = start, .byte_len = byte_len};
    uint8_t* p = s_frames.value.buf + s_frames.value.len;
    memcpy(p, &rec, sizeof(rec));
    if (is_ptr) {
      vm_obj_h* children = (vm_obj_h*)o->payload;
      for (uint16_t k = 0; k < n; k++) {
        put_u16(p + SUB_VALUE_HDR_LEN + k * VM_OBJ_PTR_WIRE_SIZE, wire_id(children[start + k]));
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

  bool resend = is_new || (t->head & SUB_LOST);
  /* Continue a transfer the transport cut short, unless the value changed since: then it starts over. */
  uint16_t from = (!is_new && (t->head & SUB_LOST) && value == t->value) ? t->resume : 0;
  t->head &= (uint16_t)~SUB_LOST;
  t->resume = 0;

  /* Heap objects are unknown to the app until described; program objects it
     uploaded itself. */
  if (t->id & VM_OBJ_ID_DYN_BIT) {
    uint16_t head = head_hash(o);
    if (resend || head != (t->head & SUB_HEAD_HASH)) {
      t->head = (uint16_t)(head | SUB_SEEN);
      emit_describe(t, o);
      if (t->head & SUB_LOST) return; /* no value without its describe */
      resend = true;                  /* a re-described object is sent in full */
      from = 0;
    }
  }

  if (resend || value != t->value) {
    t->value = value;
    emit_value(t, o, from);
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

static void sample(void) {
  if (s_list.sub_count == 0) return;

  s_frames.refused = false;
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
  vm_exec_set_sample_hook(vm_sub_scan);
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

err_h vm_sub_handle_packet(const uint8_t* body, size_t len) {
  ERR_CHECK(body != NULL, ERR_NULL_PTR);
  if (len < 1) {
    return ERR_NEW(ERR_VM_LOAD_SHORT_RECORD, .packet = VM_OP_SUBSCRIBE, .need = 1, .got = (uint16_t)len);
  }

  uint8_t count = body[0];
  ERR_CHECK_RANGE(count, 0, CONFIG_VM_SUB_MAX_SUBSCRIBERS);
  size_t need = 1u + (size_t)count * sizeof(vm_wire_sub_t);
  if (len < need) {
    return ERR_NEW(ERR_VM_LOAD_SHORT_RECORD, .packet = VM_OP_SUBSCRIBE, .need = (uint16_t)need, .got = (uint16_t)len);
  }

  uint16_t ids[CONFIG_VM_SUB_MAX_SUBSCRIBERS];
  for (uint16_t i = 0; i < count; i++) {
    vm_wire_sub_t rec;
    memcpy(&rec, body + 1 + (size_t)i * sizeof(rec), sizeof(rec));
    ids[i] = rec.id;
  }
  return vm_sub_subscribe(ids, count);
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
