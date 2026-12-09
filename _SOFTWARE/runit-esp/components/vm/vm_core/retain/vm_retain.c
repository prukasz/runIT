#include "vm_retain.h"
#include <string.h>
#include "vm_errors.h"

#include "kconfig/vm_core.h"
#include "nvs_store.h"
#include "utils.h"
#include "vm_obj_access.h"
#include "vm_store.h"

#define VM_RETAIN_PART   "nvs"        // the default partition (made ready by the boot step "nvs")
#define VM_RETAIN_NS     "vm"         // its namespace
#define VM_RETAIN_KEY    "retain"     // the one value in it
#define RETAIN_HDR_LEN   2u           // u16 count
#define RETAIN_REC_FIXED 4u           // u8 name_len + u8 type + u16 size
#define RETAIN_PERIOD_MS ((uint64_t)CONFIG_VM_RETAIN_PERIOD_S * 1000u)

U_TASK_DEFINE(vm_retain_task_h, CONFIG_VM_RETAIN_TASK_STACK);

/* Guards the record (rec, len, dirty) and the change of `active` on clear. The VM task only try-locks it, so a flash
   write in progress never stalls a pass: the capture is taken on a later pass instead. */
U_MUTEX_DEFINE(vm_retain_mutex);

static struct {
  nvs_store_ns_t ns;

  /* The record as it is to be stored: read from the store at boot, then each capture of the running program. The
     newest values are always here, stored or not yet (dirty): a restore reads them from here, not from flash. */
  uint8_t rec[CONFIG_VM_RETAIN_MAX_BYTES];
  uint32_t len;  // 0: nothing kept
  bool dirty;    // rec not stored yet

  uint32_t budget;                // record bytes the loaded program reserved
  volatile bool restore_pending;  // loaded, not started yet
  volatile bool active;           // started, not torn down or cleared: saving allowed
  uint64_t next_ms;
  bool retry;      // the lock was busy (a flash write): capture on the next pass
  vm_pass_t from;  // the window open at the last capture: a retentive object changed since is captured again
} s_retain U_PSRAM_BSS;

// `n` bytes into the record at `*off`; true when they differ from what was there.
static bool put(uint32_t* off, const void* src, uint32_t n) {
  uint8_t* dst = &s_retain.rec[*off];
  const bool diff = memcmp(dst, src, n) != 0;
  memcpy(dst, src, n);
  *off += n;
  return diff;
}

/* Whether a retentive object changed since the last capture (vm_obj_changed_since). */
static bool retentive_changed(void) {
  const vm_registry_t* g = &g_vm_store.reg[VM_REG_OBJ];
  for (uint16_t i = 0; i < g->count; i++) {
    vm_obj_h o = (vm_obj_h)g->items[i];
    if (o && o->head.f.retentive && vm_obj_changed_since(o, s_retain.from)) return true;
  }
  return false;
}

/* Every retentive object into the record, under the lock; the load-time budget guarantees it fits. True when the
   record changed. */
static bool capture(void) {
  s_retain.from = g_vm_pass;
  const vm_registry_t* g = &g_vm_store.reg[VM_REG_OBJ];
  uint32_t off = RETAIN_HDR_LEN;
  uint16_t count = 0;
  bool changed = false;
  for (uint16_t i = 0; i < g->count; i++) {
    vm_obj_h o = (vm_obj_h)g->items[i];
    if (!o || !o->head.f.retentive) continue;
    uint8_t name_len = 0;
    const char* name = vm_obj_get_tag(o, &name_len);
    const uint8_t type = o->head.d.obj_t;
    const uint16_t size = o->head.payload_size;
    changed |= put(&off, &name_len, 1);
    changed |= put(&off, name, name_len);
    changed |= put(&off, &type, 1);
    changed |= put(&off, &size, sizeof(size));
    changed |= put(&off, o->payload, size);
    count++;
  }
  uint32_t hdr = 0;
  changed |= put(&hdr, &count, sizeof(count));
  changed |= off != s_retain.len;
  s_retain.len = off;
  return changed;
}

/* Capture and give a change to the retain task. False when the lock was busy (VM task: try again next pass). */
static bool hand_over(bool wait) {
  if (!s_retain.active || !retentive_changed()) return true;  // nothing new to keep: no lock, no copy
  if (!xSemaphoreTake(vm_retain_mutex, wait ? portMAX_DELAY : 0)) return false;
  const bool changed = s_retain.active && capture();
  s_retain.dirty |= changed;
  xSemaphoreGive(vm_retain_mutex);
  if (changed) xTaskNotifyGive(vm_retain_task_h);
  return true;
}

static vm_obj_h find_retentive(const char* name, uint8_t name_len, uint16_t* out_id) {
  const vm_registry_t* g = &g_vm_store.reg[VM_REG_OBJ];
  for (uint16_t i = 0; i < g->count; i++) {
    vm_obj_h o = (vm_obj_h)g->items[i];
    if (!o || !o->head.f.retentive) continue;
    uint8_t len = 0;
    const char* tag = vm_obj_get_tag(o, &len);
    if (len == name_len && memcmp(tag, name, len) == 0) {
      *out_id = i;
      return o;
    }
  }
  return NULL;
}

/* Put the kept values into matching objects. The record may have come from flash, so every length is checked; a
   malformed record stops at the bad byte. */
static MUST_USE err_h apply(const uint8_t* buf, uint32_t len) {
  if (len == 0) return NULL;  // nothing kept
  if (len < RETAIN_HDR_LEN) return ERR_NEW(ERR_VM_RETAIN_CORRUPT, .offset = 0);
  uint16_t count;
  memcpy(&count, buf, sizeof(count));
  uint32_t off = RETAIN_HDR_LEN;
  for (uint16_t i = 0; i < count; i++) {
    if (off + 1 > len) return ERR_NEW(ERR_VM_RETAIN_CORRUPT, .offset = off);
    const uint8_t name_len = buf[off++];
    if (name_len == 0 || name_len > VM_OBJ_NAME_MAX || off + name_len + 3u > len) {
      return ERR_NEW(ERR_VM_RETAIN_CORRUPT, .offset = off);
    }
    const char* name = (const char*)&buf[off];
    off += name_len;
    const uint8_t type = buf[off++];
    uint16_t size;
    memcpy(&size, &buf[off], sizeof(size));
    off += sizeof(size);
    if (off + size > len) return ERR_NEW(ERR_VM_RETAIN_CORRUPT, .offset = off);

    uint16_t id = 0;
    vm_obj_h o = find_retentive(name, name_len, &id);
    if (o) {
      if (o->head.d.obj_t != type || o->head.payload_size != size) {
        /* Renamed-in-place or retyped: keep the uploaded value. */
        err_report(ERR_NEW(ERR_VM_RETAIN_MISMATCH, .obj_id = id, .type = type, .size = size));
      } else {
        memcpy(o->payload, &buf[off], size);
        vm_obj_touch(o);
      }
    }
    off += size;
  }
  return NULL;
}

static void vm_retain_task(void* arg) {
  (void)arg;
  while (ulTaskNotifyTake(pdTRUE, portMAX_DELAY) > 0) {
    xSemaphoreTake(vm_retain_mutex, portMAX_DELAY);
    err_h err = NULL;
    if (s_retain.dirty) {
      err = nvs_store_set(s_retain.ns, VM_RETAIN_KEY, s_retain.rec, s_retain.len);
      if (!err) s_retain.dirty = false;  // on failure it stays dirty and goes out with the next change
    }
    xSemaphoreGive(vm_retain_mutex);
    err_report(err);
  }
}

err_h vm_retain_init(void) {
  U_TASK_START(vm_retain_task_h, vm_retain_task, NULL, CONFIG_VM_RETAIN_TASK_PRIO);
  ERR_TRY(nvs_store_open(VM_RETAIN_PART, VM_RETAIN_NS, &s_retain.ns));
  uint32_t len = sizeof(s_retain.rec);
  err_h err = nvs_store_get(s_retain.ns, VM_RETAIN_KEY, s_retain.rec, &len);
  s_retain.len = err ? 0 : len;
  if (err_find(err, ERR_NVS_NOT_FOUND)) {  // nothing kept yet
    err_free(err);
    return NULL;
  }
  return err;
}

void vm_retain_on_open(void) {
  s_retain.budget = RETAIN_HDR_LEN;
  s_retain.active = false;
  s_retain.restore_pending = true;
}

void vm_retain_on_reset(void) {
  s_retain.budget = RETAIN_HDR_LEN;
  s_retain.active = false;
  s_retain.restore_pending = false;
}

err_h vm_retain_reserve(uint16_t obj_id, const vm_obj_head_t* head) {
  ERR_CHECK(head != NULL, ERR_NULL_PTR);
  if (!head->f.retentive) return NULL;
  if (head->d.name_size == 0) return ERR_NEW(ERR_VM_RETAIN_UNNAMED, .obj_id = obj_id);
  const uint32_t need = s_retain.budget + RETAIN_REC_FIXED + head->d.name_size + head->payload_size;
  if (need > CONFIG_VM_RETAIN_MAX_BYTES) {
    return ERR_NEW(ERR_VM_RETAIN_TOO_BIG, .obj_id = obj_id, .need = need, .max = CONFIG_VM_RETAIN_MAX_BYTES);
  }
  s_retain.budget = need;
  return NULL;
}

err_h vm_retain_restore(void) {
  if (!s_retain.restore_pending) return NULL;
  s_retain.restore_pending = false;

  /* The kept values go in, then the record becomes this program's: stored only if that changed it (another set of
     retentive objects), so a reload of the same program writes nothing. Saving starts even if the restore failed, so
     the program's values are kept from here on. */
  xSemaphoreTake(vm_retain_mutex, portMAX_DELAY);
  err_h err = apply(s_retain.rec, s_retain.len);
  s_retain.active = true;
  const bool changed = capture();
  s_retain.dirty |= changed;
  xSemaphoreGive(vm_retain_mutex);
  if (changed) xTaskNotifyGive(vm_retain_task_h);
  s_retain.next_ms = 0;
  s_retain.retry = false;
  return err;
}

void vm_retain_on_pass(uint64_t now_ms) {
  if (!s_retain.active) return;
  if (s_retain.next_ms == 0) s_retain.next_ms = now_ms + RETAIN_PERIOD_MS;
  if (!s_retain.retry && now_ms < s_retain.next_ms) return;
  s_retain.next_ms = now_ms + RETAIN_PERIOD_MS;
  s_retain.retry = !hand_over(false);
}

void vm_retain_save_stopped(void) {
  (void)hand_over(true);
}

err_h vm_retain_clear(void) {
  xSemaphoreTake(vm_retain_mutex, portMAX_DELAY);
  s_retain.active = false;  // until the next start: the next start begins from uploaded values
  s_retain.dirty = false;
  s_retain.len = 0;
  err_h err = nvs_store_erase(s_retain.ns, VM_RETAIN_KEY);
  xSemaphoreGive(vm_retain_mutex);
  if (err_find(err, ERR_NVS_NOT_FOUND)) {  // nothing was kept
    err_free(err);
    return NULL;
  }
  return err;
}
