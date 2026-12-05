#pragma once
#include <sdkconfig.h>
#include "errors.h"
#include "vm_obj.h"

/**
 * @file vm_retain.h
 * @brief Retentive objects: values that survive a reboot or a program re-upload.
 *
 * An object uploaded with the `retentive` flag must be named; its value is kept
 * under that name, like a PLC retain variable, so an edited program keeps it as
 * long as the name, type and size still match.
 *
 * - **The record:** one buffer in RAM holds the newest record, stored or not
 *   yet: read from the store at boot (nvs_store, partition "nvs", namespace
 *   "vm", key "retain"), then each capture of the running program.
 * - **Save:** at the end of a completed pass, every CONFIG_VM_RETAIN_PERIOD_S,
 *   the VM task captures all retentive objects into the record (one
 *   consistent snapshot; the lock only try-taken, a busy one is retried on the
 *   next pass). If that changed it, the retain task writes the whole record —
 *   flash is never written on the VM task. A program is also saved right before
 *   it is torn down (RESET, OPEN), and in the board's safe state (SAFE: the VM
 *   task saves once the stopped pass let go, vm_exec_request_retain_save).
 * - **Restore:** on the first start after a load (an EXEC run command), before the
 *   first pass, from the record in RAM (never flash): each kept value goes into
 *   the retentive object with the same name, type and size; a mismatch keeps
 *   the uploaded value and is reported. The record then becomes this program's,
 *   stored only if that changed it.
 * - **Active window:** saving only happens between a program's start and its
 *   teardown, so an empty or unstarted program never overwrites stored values.
 * - **Clear (reset all):** vm_retain_clear() erases the store and stops saving
 *   until the next start, so the next start begins from the uploaded values.
 *
 * Record: [u16 count] then count x {u8 name_len, char name[name_len], u8 type,
 * u16 size, u8 data[size]}, little-endian. Everything a program retains must
 * fit CONFIG_VM_RETAIN_MAX_BYTES; the loader checks it per object.
 */

/** @brief Start the retain task and read the kept record. Boot step, after nvs_store_init. */
MUST_USE err_h vm_retain_init(void);

/** @brief New program: reset the size budget and arm the restore for its first start. */
void vm_retain_on_open(void);

/** @brief Program unloaded: nothing to save or restore until the next open. */
void vm_retain_on_reset(void);

/**
 * @brief Load-time check of one object with the retentive flag: it must be named
 * and its record must fit what is left of CONFIG_VM_RETAIN_MAX_BYTES.
 * No-op for objects without the flag.
 *
 * @return NULL, ERR_VM_RETAIN_UNNAMED, or ERR_VM_RETAIN_TOO_BIG.
 */
MUST_USE err_h vm_retain_reserve(uint16_t obj_id, const vm_obj_head_t* head);

/**
 * @brief Restore stored values into the loaded program, once, on its first start.
 * Call with the VM stopped. Later calls are no-ops until the next open.
 */
MUST_USE err_h vm_retain_restore(void);

/**
 * @brief End of a completed pass (VM task): capture on the period, hand changes
 * to the retain task.
 */
void vm_retain_on_pass(uint64_t now_ms);

/**
 * @brief Capture now and hand it to the retain task. The caller guarantees the
 * VM is quiescent (under the program lock).
 */
void vm_retain_save_stopped(void);

/**
 * @brief Reset all: erase the stored values and stop saving until the next
 * program start (EXEC command VM_EXEC_RETAIN_CLEAR).
 */
MUST_USE err_h vm_retain_clear(void);
