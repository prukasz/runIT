#pragma once
#include <sdkconfig.h>
#include "vm_errors.h"
#include "vm_obj_access.h"

/*
 * VM Block Execution Model & API
 *
 * Defines the execution block descriptor, memory layout, slice getters,
 * enable evaluation, execution span takeover, and block error reporting.
 *
 * Linear block memory layout in VM store:
 *   [cfg (16B)][in_cnt * const vm_accessor_t*][q_cnt * vm_obj_h][en_cnt * const vm_accessor_t*][custom_data bytes]
 *
 * Logic Flow:
 *   1. Constants & Bitflags (Pin limits, Enable modes, Error policies, Runtime flags)
 *   2. Types & Block Data Structure (vm_span_t, vm_block_data_t, vm_block_h, vm_block_fn)
 *   3. Sizing & Registry Lookups (vm_block_get_by_id, vm_block_calc_size, vm_block_get_total_size, vm_block_get_custom_len)
 *   4. Slice Accessors (vm_block_get_inputs, vm_block_get_outputs, vm_block_get_en_list, vm_block_get_custom_data)
 *   5. Pin Access & Validation (vm_block_get_in, vm_block_get_out)
 *   6. Runtime Evaluation, Spans & ENO (vm_block_is_enabled, vm_block_set_eno, vm_block_get_span, vm_block_claim_span)
 *   7. Error Reporting & Execution Macros (vm_block_report_error, BLOCK_CALL, IF_BLOCK_ENABLED)
 */

// ===========================================================================
// 1. Constants & Bitflags
// ===========================================================================

/** @brief Enable evaluation mode across en_cnt sources. */
//#ref-enum @alias Enable Mode
typedef enum vm_blk_en_mode_e {
  VM_BLK_EN_ANY = 0,  //@alias Any @description The block runs while at least one of its enable sources is on
  VM_BLK_EN_ALL = 1,  //@alias All @description The block runs only while every enable source is on
} vm_blk_en_mode_e;

/** @brief Error policy on body failure. */
//#ref-enum @alias On Error
typedef enum vm_blk_on_error_e {
  VM_BLK_ERR_STOP     = 0,  //@alias Stop @description A failing call drops ENO, so the blocks that depend on it skip
  VM_BLK_ERR_CONTINUE = 1,  //@alias Continue @description A failing call is reported and ENO is left as the block set it
} vm_blk_on_error_e;

/** @brief Runtime status flags (per call, or sticky across the load). */
#define VM_BLK_RT_SPAN      (1u << 1u)  // Block claimed an execution range (vm_block_claim_span)
#define VM_BLK_RT_FAULT     (1u << 2u)  // This call failed (vm_block_report_error / vm_block_mark_failed); read by on_error
#define VM_BLK_RT_REPORTED  (1u << 3u)  // Sticky: an error was reported (cfg.err_key) and no call has passed since
#define VM_BLK_RT_SPAN_BAD  (1u << 7u)  // Sticky: malformed span reported once per load

#define VM_BLK_RT_PER_CALL (VM_BLK_RT_SPAN | VM_BLK_RT_FAULT)

// ===========================================================================
// 2. Types & Block Data Structure
// ===========================================================================

/**
 * @brief Execution order span [start, end) for loop and span owner blocks.
 */
typedef struct vm_span_t {
  uint16_t start;
  uint16_t end;
} vm_span_t;
_Static_assert(sizeof(vm_span_t) == 4, "vm_span_t must be 4 bytes");
_Static_assert(_Alignof(vm_span_t) == 2, "vm_span_t must be 2-aligned");

/**
 * @brief Block descriptor header (16 bytes) followed by flexible trailing arrays.
 */
typedef struct vm_block_data_t {
  struct {
    uint16_t block_idx;   // [0..1]   Visual block identifier
    uint8_t  block_type;  // [2]      Palette type index
    uint8_t  in_cnt;      // [3]      Input count
    uint8_t  q_cnt;       // [4]      Output count
    uint8_t  en_cnt;      // [5]      Enable count (0 = root, always enabled)
    uint8_t  en_mode;     // [6]      VM_BLK_EN_ANY / _ALL
    uint8_t  on_error;    // [7]      VM_BLK_ERR_STOP / _CONTINUE
    uint16_t custom_len;  // [8..9]   Private custom_data byte length
    uint8_t  rt;          // [10]     Runtime status bits (VM_BLK_RT_*)
    uint8_t  err_key;     // [11]     Runtime: the root tag of the error last reported, folded to a byte
    vm_obj_h eno;         // [12..15] Output ENO object (NULL if none); [16..23] on a 64-bit PC
  } cfg;
  uint8_t data[];
} vm_block_data_t;

_Static_assert(offsetof(struct vm_block_data_t, cfg.eno) == (VM_PTR_32 ? 12 : 16),
               "custom_len, rt and err_key must stay inside alignment padding before eno");
#if VM_PTR_32
_Static_assert(sizeof(struct vm_block_data_t) == 16, "the block header feeds the arena size");
#endif

typedef vm_block_data_t* vm_block_h;

/**
 * @brief Block execution handler signature (the run member of a vm_block_type_t palette entry).
 */
typedef void (*vm_block_fn)(vm_block_h);

/**
 * @brief Extra load-time check of a block's private state (enum ranges,
 * cross-field rules). The shape itself is checked from vm_block_type_t.
 */
typedef bool (*vm_block_verify_fn)(vm_block_h);

/* The block type numbers: the `block_type` byte of VM_OP_ADD_BLOCK and the index into the palette. A block states its
 * own number in its source with VM_BLOCK_TYPE_DECLARE: no list of the numbers exists. They are part of the program
 * format: a number is never reused for another block and never changes. The logic blocks take numbers under 32, the
 * device blocks (one per contract, then one per device's own ops) from 32. templates/sync.sh checks that no two blocks
 * share a number (crosscheck.py: a descriptor's wire_id against the block's declaration), and vm_init asserts it. */
#define VM_BLK_NONE        0   // reserved: a block_type nobody set is zero and resolves to no block
#define VM_BLOCK_TYPES_MAX 64  // the palette holds numbers below this

/**
 * @brief Gives a block type its number, once, in the block's header: the enumerator `ID` (VM_BLK_<NAME>), which its
 * VM_BLOCK_TYPE_DEFINE and the tests name. A number outside 1..VM_BLOCK_TYPES_MAX - 1 fails to compile.
 * @usage VM_BLOCK_TYPE_DECLARE(VM_BLK_SET, 6)  // Set
 */
#define VM_BLOCK_TYPE_DECLARE(ID, number) \
  enum { ID = (number) };                 \
  _Static_assert((number) > VM_BLK_NONE && (number) < VM_BLOCK_TYPES_MAX, #ID ": not a number of the palette");

/**
 * @brief One palette entry: everything the VM knows about a block type.
 *
 * Indexed by block_type in g_vm_block_types[]; each block file defines its own
 * entry with VM_BLOCK_TYPE_DEFINE (vm_blocks.h): the body and check, the pin
 * shape (min / max counts, required inputs) and the size of its state struct. vm_block_verify() checks a built block against
 * it once at load, so bodies never re-check their own shape.
 */
typedef struct vm_block_type_t {
  vm_block_fn run;           // Body, called every pass (NULL: type not in the palette)
  vm_block_verify_fn check;  // Extra private-state check at load; NULL = none
  bool events;               // Reads the board's events: a program with one has them queued (vm_event_listen)
  uint8_t min_in;            // in_cnt >= min_in
  uint8_t max_in;            // in_cnt <= max_in
  uint8_t min_q;             // q_cnt >= min_q
  uint8_t max_q;             // q_cnt <= max_q
  uint8_t min_en;            // en_cnt >= min_en (1: at least one enable source)
  uint16_t required_in;      // Bit n: input n must be wired
  uint16_t state_len;        // custom_len >= state_len
} vm_block_type_t;

// ===========================================================================
// 3. Sizing & Registry Lookups
// ===========================================================================

/**
 * @brief Retrieve block handle from registry by ID (NULL if out of range).
 */
static inline vm_block_h vm_block_get_by_id(uint16_t id) {
  return (vm_block_h)vm_store_get(VM_REG_BLK, id);
}

/**
 * @brief Compute total allocation bytes required for one block of the given shape.
 */
static inline size_t vm_block_calc_size(uint8_t in_cnt, uint8_t q_cnt, uint8_t en_cnt, uint16_t custom_len) {
  return sizeof(vm_block_data_t) + (size_t)in_cnt * sizeof(const vm_accessor_t*) + (size_t)q_cnt * sizeof(vm_obj_h) + (size_t)en_cnt * sizeof(const vm_accessor_t*) + custom_len;
}

/**
 * @brief Return total allocated size of block in bytes.
 */
static inline size_t vm_block_get_total_size(vm_block_h b) {
  return vm_block_calc_size(b->cfg.in_cnt, b->cfg.q_cnt, b->cfg.en_cnt, b->cfg.custom_len);
}

/**
 * @brief Return custom data length in bytes.
 */
static inline uint16_t vm_block_get_custom_len(vm_block_h b) {
  return b->cfg.custom_len;
}

// ===========================================================================
// 4. Slice Accessors
// ===========================================================================

/**
 * @brief Pointer to array of input accessors (in_cnt entries).
 */
static inline const vm_accessor_t** vm_block_get_inputs(vm_block_h b) {
  return (const vm_accessor_t**)b->data;
}

/**
 * @brief Pointer to array of output object handles (q_cnt entries).
 */
static inline vm_obj_h* vm_block_get_outputs(vm_block_h b) {
  return (vm_obj_h*)(vm_block_get_inputs(b) + b->cfg.in_cnt);
}

/**
 * @brief Pointer to array of enable accessors (en_cnt entries).
 */
static inline const vm_accessor_t** vm_block_get_en_list(vm_block_h b) {
  return (const vm_accessor_t**)(vm_block_get_outputs(b) + b->cfg.q_cnt);
}

/**
 * @brief Pointer to private custom data buffer directly following en_list.
 */
static inline void* vm_block_get_custom_data(vm_block_h b) {
  return (void*)(vm_block_get_en_list(b) + b->cfg.en_cnt);
}

// ===========================================================================
// 5. Pin Access & Validation
// Note: vm_block_get_in and vm_block_get_out perform runtime validation for
// diagnostics and bring-up code. Production block handlers access resolved
// pin arrays directly via vm_block_get_inputs / vm_block_get_outputs for speed.
// ===========================================================================

/**
 * @brief Fetch input pin accessor with bounds and linkage validation.
 * @param[out] target Receives accessor handle.
 * @param[in]  b      Block handle.
 * @param[in]  id     Input pin index (0 .. in_cnt-1).
 * @return err_h NULL on success, ERR_VM_BLK_PIN_MISSING or ERR_VM_BLK_PIN_UNLINKED.
 */
static inline MUST_USE err_h vm_block_get_in(const vm_accessor_t** target, vm_block_h b, uint8_t id) {
  if (unlikely(id >= b->cfg.in_cnt)) return vm_block_err_pin_missing(b->cfg.block_idx, id, false);
  const vm_accessor_t* acc = vm_block_get_inputs(b)[id];
  if (unlikely(!acc)) return vm_block_err_pin_unlinked(b->cfg.block_idx, id, false);
  *target = acc;
  return NULL;
}

/**
 * @brief Fetch output pin object with bounds and linkage validation.
 * @param[out] target Receives object handle.
 * @param[in]  b      Block handle.
 * @param[in]  id     Output pin index (0 .. q_cnt-1).
 * @return err_h NULL on success, ERR_VM_BLK_PIN_MISSING or ERR_VM_BLK_PIN_UNLINKED.
 */
static inline MUST_USE err_h vm_block_get_out(vm_obj_h* target, vm_block_h b, uint8_t id) {
  if (unlikely(id >= b->cfg.q_cnt)) return vm_block_err_pin_missing(b->cfg.block_idx, id, true);
  vm_obj_h obj = vm_block_get_outputs(b)[id];
  if (unlikely(!obj)) return vm_block_err_pin_unlinked(b->cfg.block_idx, id, true);
  *target = obj;
  return NULL;
}

// ===========================================================================
// 6. Runtime Evaluation, Spans & ENO
// ===========================================================================

/**
 * @brief Mark this call of @p b as failed without reporting (the error was
 * reported elsewhere, or is a latched standing condition).
 *
 * The fault is a per-call bit in the block's own cfg.rt, cleared before every
 * call, so a span owner and the blocks in its body each keep their own.
 */
static inline void vm_block_mark_failed(vm_block_h b) {
  b->cfg.rt |= VM_BLK_RT_FAULT;
}

/** @brief True when this call of @p b has failed so far (cfg.on_error acts on it). */
static inline bool vm_block_failed(vm_block_h b) {
  return (b->cfg.rt & VM_BLK_RT_FAULT) != 0;
}

/**
 * @brief Marks this call failed and reports @p cause wrapped with the block's identity, once per episode.
 *
 * An episode lasts while the block keeps failing with the same root cause: the first failure is reported, the
 * repeats are freed unreported (they still fail the call, so cfg.on_error acts). A call that passes, another root
 * cause or a new start of the program (vm_exec_control) ends it.
 */
void vm_block_report_error(err_h cause, vm_block_h b);

/** @brief Reports @p chain from a block body; the block watchdog does not count the time reporting takes. */
void vm_block_emit(err_h chain);

/**
 * @brief Evaluates block enable status across en_cnt sources (0 = always enabled).
 */
static inline bool vm_block_is_enabled(vm_block_h b) {
  // if no en inputs = active
  uint8_t n = b->cfg.en_cnt;
  if (n == 0) return true;

  const vm_accessor_t** en  = vm_block_get_en_list(b);
  const bool            all = (b->cfg.en_mode == VM_BLK_EN_ALL);
  for (uint8_t i = 0; i < n; i++) {
    bool  v = false;
    err_h e = VM_OBJ_SCALAR_GET(v, en[i]);
    if (unlikely(e)) {
      vm_block_report_error(e, b);
      v = false;  // fail closed
    }
    // check if one required or all
    if (all) {
      if (!v) return false;
    } else if (v) {
      return true;
    }
  }
  return all;
}

/** @brief Writes the block's ENO (when it has one): true, it acted on this pass. */
static inline void vm_block_set_eno(vm_block_h b, bool state) {
  if (b->cfg.eno) *(uint8_t*)b->cfg.eno->payload = state ? 1 : 0;
}

/**
 * @brief Block execution span from custom_data (NULL if custom_len < sizeof(vm_span_t)).
 */
static inline const vm_span_t* vm_block_get_span(vm_block_h b) {
  if (b->cfg.custom_len < sizeof(vm_span_t)) return NULL;
  return (const vm_span_t*)vm_block_get_custom_data(b);
}

/**
 * @brief Takes over [start, end) range so outer execution walk jumps over it.
 */
void vm_block_claim_span(vm_block_h b, uint16_t start, uint16_t end);

// ===========================================================================
// 7. Error Reporting & Execution Macros
// ===========================================================================

/* Block activation: IF_BLOCK_ENABLED(b) { ... } */
#define IF_BLOCK_ENABLED(block) if (vm_block_is_enabled(block))

/** @brief Runs an err_h call, reporting failure with block context and marking the call failed.
 */
#define BLOCK_CALL(call, block)               \
  do {                                        \
    err_h __bc_e = (call);                    \
    if (__bc_e) {                             \
      vm_block_report_error(__bc_e, (block)); \
    }                                         \
  } while (0)
