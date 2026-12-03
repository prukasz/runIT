#include "vm_router.h"
#include <string.h>
#include "vm_errors.h"

#include "vm_blocks.h"
#include "vm_clock.h"
#include "vm_event.h"
#include "vm_exec.h"
#include "vm_loader.h"
#include "vm_override.h"
#include "vm_retain.h"
#include "vm_stats.h"
#include "vm_sub.h"
#include "vm_wire.h"
#include "sys_system.h"
#include "sys_system_events.h"

/* The ops of VM_CORE.MD "Remote", from the table of vm_router.h. A frame of a fixed size, and the head of one with a
   tail, are checked by the table (ERR_CMD_BAD_LEN); the records of a tail are read here with the packed records of
   vm_wire.h, a bounds check before every copy (everything from the wire is untrusted), and a record cut short is
   ERR_CMD_BAD_LEN too. The record layouts are shared with the telemetry encoder (vm_sub.c). */

// The next `want` bytes of a tail at `off`, or ERR_CMD_BAD_LEN {the bytes left, the bytes wanted}.
static inline MUST_USE err_h need(size_t off, size_t len, size_t want) {
  if (unlikely((uint32_t)off + (uint32_t)want > (uint32_t)len)) {
    return ERR_NEW(ERR_CMD_BAD_LEN, .got = (uint16_t)(len > off ? len - off : 0), .need = (uint16_t)want);
  }
  return NULL;
}

/* Fail closed: a failing load op discards the whole program (vm_loader_abort), whatever the failure (a truncated
   record, a bad id, no memory, a rejected block). While the VM runs it is refused without touching the program (no
   discard): then ADD_OBJECTS / ADD_ACCESSORS / ADD_BLOCK are refused by the loader and DATA is a runtime write. A frame
   shorter than its head is refused by the table before it reaches the loader: the slot it would fill stays empty, so
   the first start discards the program (ERR_VM_LOAD_INCOMPLETE). */
static inline MUST_USE err_h load_result(err_h err, uint8_t op) {
  if (likely(!err) || vm_exec_mode() != VM_RUN_STOPPED) return err;
  return vm_loader_abort(err, op);
}

ROUTER_WRITE(VM, OP_RESET) {
  return vm_loader_reset();
}

// The old program is gone whatever happens; a failed open comes back wrapped in ERR_VM_LOAD_ABORTED (the store is empty).
ROUTER_WRITE(VM, OP_OPEN) {
  return vm_loader_open(args->obj_cnt, args->acc_cnt, args->blk_cnt, args->total_size);
}

static err_h add_objects(uint8_t n, const uint8_t* tail, size_t len) {
  size_t off = 0;
  for (uint8_t i = 0; i < n; i++) {
    vm_wire_obj_t rec;
    ERR_TRY(need(off, len, sizeof(rec)));
    memcpy(&rec, tail + off, sizeof(rec));
    off += sizeof(rec);

    vm_obj_head_t head = vm_wire_head_unpack(&rec.head);

    uint8_t name_len = head.d.name_size;
    ERR_TRY(need(off, len, name_len));
    const char* name = name_len ? (const char*)(tail + off) : NULL;
    off += name_len;

    ERR_TRY(vm_loader_add_obj(rec.id, &head, name));
  }
  return NULL;
}

ROUTER_WRITE_TAIL(VM, OP_ADD_OBJECTS) {
  return load_result(add_objects(args->n, tail, tail_len), VM_OP_ADD_OBJECTS);
}

static err_h set_data(uint8_t n, const uint8_t* tail, size_t len) {
  size_t off = 0;
  for (uint8_t i = 0; i < n; i++) {
    vm_wire_data_t rec;
    ERR_TRY(need(off, len, sizeof(rec)));
    memcpy(&rec, tail + off, sizeof(rec));
    off += sizeof(rec);

    ERR_TRY(need(off, len, rec.byte_len));
    if (vm_exec_mode() != VM_RUN_STOPPED) {
      ERR_TRY(vm_override_post(rec.id, rec.start_idx, tail + off, rec.byte_len));  // applied at the next pass start
    } else {
      ERR_TRY(vm_loader_set_data(rec.id, rec.start_idx, tail + off, rec.byte_len));
    }
    off += rec.byte_len;
  }
  return NULL;
}

ROUTER_WRITE_TAIL(VM, OP_DATA) {
  return load_result(set_data(args->n, tail, tail_len), VM_OP_DATA);
}

static err_h add_accessors(uint8_t n, const uint8_t* tail, size_t len) {
  size_t off = 0;
  for (uint8_t i = 0; i < n; i++) {
    vm_wire_acc_t rec;
    ERR_TRY(need(off, len, sizeof(rec)));
    memcpy(&rec, tail + off, sizeof(rec));
    off += sizeof(rec);

    ERR_TRY(need(off, len, rec.idx_len));
    ERR_TRY(vm_loader_add_accessor(rec.acc_id, rec.root_obj_id, rec.idx_count, tail + off, rec.idx_len));
    off += rec.idx_len;
  }
  return NULL;
}

ROUTER_WRITE_TAIL(VM, OP_ADD_ACCESSORS) {
  return load_result(add_accessors(args->n, tail, tail_len), VM_OP_ADD_ACCESSORS);
}

// The pin id arrays of a block frame: `count` u16 at `off`, bounds-checked, copied out (the frame is unaligned).
static err_h pin_ids(const uint8_t* tail, size_t len, size_t* off, uint16_t* dst, uint8_t count) {
  ERR_TRY(need(*off, len, (size_t)count * sizeof(*dst)));
  memcpy(dst, tail + *off, (size_t)count * sizeof(*dst));
  *off += (size_t)count * sizeof(*dst);
  return NULL;
}

static err_h add_block(const vm_wire_block_t* rec, const uint8_t* tail, size_t len) {
  vm_block_cfg_t cfg = {
      .block_idx = rec->block_idx,
      .block_type = rec->block_type,
      .in_cnt = rec->in_cnt,
      .q_cnt = rec->q_cnt,
      .en_cnt = rec->en_cnt,
      .en_mode = rec->en_mode,
      .on_error = rec->on_error,
      .custom_len = rec->custom_len,
      .eno_obj_id = rec->eno_obj_id,
  };
  size_t off = 0;

  if (cfg.in_cnt > CONFIG_VM_BLOCK_MAX_IN || cfg.q_cnt > CONFIG_VM_BLOCK_MAX_OUT || cfg.en_cnt > CONFIG_VM_BLOCK_MAX_EN) {
    return ERR_NEW(ERR_VM_BLK_BAD_SHAPE, .blk_id = cfg.block_idx, .in_cnt = cfg.in_cnt, .q_cnt = cfg.q_cnt);
  }

  uint16_t in_ids[CONFIG_VM_BLOCK_MAX_IN];
  ERR_TRY(pin_ids(tail, len, &off, in_ids, cfg.in_cnt));
  cfg.in_acc_ids = cfg.in_cnt ? in_ids : NULL;

  uint16_t out_ids[CONFIG_VM_BLOCK_MAX_OUT];
  ERR_TRY(pin_ids(tail, len, &off, out_ids, cfg.q_cnt));
  cfg.out_obj_ids = cfg.q_cnt ? out_ids : NULL;

  uint16_t en_ids[CONFIG_VM_BLOCK_MAX_EN];
  ERR_TRY(pin_ids(tail, len, &off, en_ids, cfg.en_cnt));
  cfg.en_acc_ids = cfg.en_cnt ? en_ids : NULL;

  ERR_TRY(need(off, len, cfg.custom_len));
  cfg.custom_data = cfg.custom_len ? (tail + off) : NULL;
  return vm_loader_add_block(rec->blk_id, &cfg);
}

ROUTER_WRITE_TAIL(VM, OP_ADD_BLOCK) {
  return load_result(add_block(args, tail, tail_len), VM_OP_ADD_BLOCK);
}

// n = 0 clears; more than CONFIG_VM_SUB_MAX_SUBSCRIBERS is ERR_RANGE and changes nothing.
ROUTER_WRITE_TAIL(VM, OP_SUBSCRIBE) {
  ERR_CHECK_RANGE(args->n, 0, CONFIG_VM_SUB_MAX_SUBSCRIBERS);
  ERR_TRY(need(0, tail_len, (size_t)args->n * sizeof(vm_wire_sub_t)));
  uint16_t ids[CONFIG_VM_SUB_MAX_SUBSCRIBERS];
  for (uint8_t i = 0; i < args->n; i++) {
    vm_wire_sub_t rec;
    memcpy(&rec, tail + (size_t)i * sizeof(rec), sizeof(rec));
    ids[i] = rec.id;
  }
  return vm_sub_subscribe(ids, args->n);
}

ROUTER_WRITE(VM, OP_EXEC) {
  const uint8_t cmd = args->command;
  if (cmd == VM_EXEC_RESET) {
    return vm_loader_reset();
  }
  if (cmd == VM_EXEC_RETAIN_CLEAR) {
    return vm_retain_clear();
  }
  // A program starts only when every slot OPEN declared was uploaded; otherwise it is discarded.
  if (cmd == VM_EXEC_NORMAL_MODE || cmd == VM_EXEC_SCAN_MODE || cmd == VM_EXEC_BLOCK_MODE) {
    err_h incomplete = vm_loader_verify_complete();
    if (incomplete) return vm_loader_abort(incomplete, VM_OP_EXEC);
  }
  return vm_exec_control((vm_exec_command_e)cmd);
}

// Nothing is changed unless the whole body is valid.
ROUTER_WRITE(VM, OP_SPEED) {
  ERR_CHECK_RANGE(args->step_ms, 0, VM_CLOCK_STEP_MS_MAX);
  ERR_TRY(vm_clock_set_slowdown(args->factor));
  return vm_clock_set_step_ms(args->step_ms);
}

// Reads only: never changes the program or the run, so it is safe at any time (also while a pass runs).
ROUTER_READ(VM, OP_STATUS) {
  const vm_exec_status_t run = vm_exec_status();
  const vm_exec_fault_status_t fault = vm_exec_fault_status();
  err_h incomplete = vm_loader_verify_complete();
  const bool loaded = vm_loader_state() == VM_LOAD_OPEN;
  const bool ready = loaded && incomplete == NULL;
  if (incomplete) err_free(incomplete);
  return CMD_REPLY(VM, OP_STATUS,
                   .mode = (uint8_t)run.mode,
                   .load_state = (uint8_t)vm_loader_state(),
                   .ready = ready,
                   .fault_latched = fault.latched,
                   .fault_device = fault.device_id,
                   .slowdown = vm_clock_slowdown(),
                   .fault_root_tag = fault.root_tag,
                   .pass_count = vm_exec_pass_count(),
                   .last_pass_us = vm_exec_last_pass_us(),
                   .arena_used = vm_loader_used(),
                   // Parked before a block: that one. In block mode between two passes no pass has started: the next
                   // NEXT runs block 0.
                   .next_block = run.waiting ? run.next_block
                                 : (run.mode == VM_RUN_BLOCK && !run.scan_active) ? 0 : UINT16_MAX);
}

/* The board enters the safe state (inline, on the task that enters it, before the devices are suspended): the program
   stops at the next block boundary and the VM task then saves the retained values. Only asked for, never waited for:
   the pass may be inside a device op that waits for this very task. A device fault also latches (the program stays
   loaded, EXEC ACK_FAULT clears the latch). */
static err_h on_safe(const sys_event_t* event, void* ctx) {
  (void)ctx;
  vm_exec_request_retain_save();  // before the stop: the VM task sees it once the pass let go
  if (event->key.channel == SYS_SAFE_FAULT) {
    (void)vm_exec_fault_latch(event->key.source, 0);  // requests the stop; SAFE carries no error, so no root tag
  } else {
    vm_exec_note_cause(VM_EVENT_CAUSE_SAFE);
    vm_exec_request_stop();
  }
  return NULL;
}

err_h vm_init(void) {
  uint16_t handle;
  vm_block_types_init();
  ERR_TRY(vm_event_init());
  ERR_TRY(sys_event_subscribe(SYS_SAFE_FILTER, on_safe, NULL, SYS_EVENT_RUN_INLINE, &handle));
  ERR_TRY(vm_sub_init());
  ERR_TRY(vm_retain_init());
  return vm_exec_start();
}

static const router_op_t k_ops[] = {
    ROUTER_ENTRY_W(VM, OP_RESET),
    ROUTER_ENTRY_W(VM, OP_OPEN),
    ROUTER_ENTRY_W(VM, OP_ADD_OBJECTS),
    ROUTER_ENTRY_W(VM, OP_DATA),
    ROUTER_ENTRY_W(VM, OP_ADD_ACCESSORS),
    ROUTER_ENTRY_W(VM, OP_ADD_BLOCK),
    ROUTER_ENTRY_W(VM, OP_SUBSCRIBE),
    ROUTER_ENTRY_W(VM, OP_EXEC),
    ROUTER_ENTRY_W(VM, OP_SPEED),
    ROUTER_ENTRY_R(VM, OP_STATUS),
};

ROUTER_MODULE(vm_router, k_ops)
ROUTER_MODULE_REGISTER(MODULE_ID_VM, vm_router)
