#include "vm_blocks.h"
#include "vm_exec.h"

/*
 *           -------------
 *  ->EN     |           | ->ENO
 *  ->ARRAY  |  ITERATE  | ->INDEX
 *           | (SPAN RUN)| ->ITEM
 *           -------------
 *
 *  VM_BLK_ITERATE -- runs the blocks of its span once per element of ARRAY, within one pass (FOR over the elements).
 *  Before each turn INDEX is the element's position and ITEM, a pointer cell, is linked to the element: the object
 *  that element of an array of objects holds, so the blocks below read and write the element itself through ITEM.
 *  An array of numbers has no object per element: ITEM is left as it is and the body takes INDEX. ARRAY is resolved
 *  again every turn (a block of the body may change it), and the loop ends at its end or at the turn budget.
 */

typedef struct vm_iterate_code_t {
  vm_span_t span;
  uint16_t  max_turns;  // Turn budget per pass
  uint8_t   rt;
  uint8_t   _pad;
} vm_iterate_code_t;

typedef enum vm_in_iterate_e {
  VM_IN_ITER_ARRAY = 0,  // The array walked.
} vm_in_iterate_e;

typedef enum vm_out_iterate_e {
  VM_OUT_ITER_INDEX = 0,  // The element's position, published before each turn.
  VM_OUT_ITER_ITEM,  // A pointer cell linked to the element's object before each turn.
} vm_out_iterate_e;

_Static_assert(offsetof(vm_iterate_code_t, span) == 0, "vm_block_span() reads the span off custom_data head");
_Static_assert(sizeof(vm_iterate_code_t) == 8, "wire format header size");

#define VM_ITER_RT_BAD     0x01u
#define VM_ITER_BAD_CAPPED 0u  // ERR_VM_FOR_BAD_LOOP's reason for a loop stopped at its budget, as FOR's

static void vm_iter_capped(vm_block_h b, vm_iterate_code_t* c, uint32_t turns) {
  vm_block_mark_failed(b);
  if (c->rt & VM_ITER_RT_BAD) return;
  c->rt |= VM_ITER_RT_BAD;  // reported once, until a loop has run to its end again
  vm_block_report_error(ERR_NEW(ERR_VM_FOR_BAD_LOOP, .block_idx = b->cfg.block_idx, .turns = turns,
                                .cap = c->max_turns, .reason = VM_ITER_BAD_CAPPED), b);
}

/* The array now: the whole object ARRAY names (a path ending on a pointer element names the object linked there, so
 * an outer loop's ITEM can be walked too). */
static err_h vm_iter_array(vm_block_h b, vm_obj_payload_t* p) {
  vm_obj_h arr = NULL;
  ERR_TRY(vm_obj_get_obj(&arr, vm_block_get_inputs(b)[VM_IN_ITER_ARRAY]));
  *p = vm_make_payload(arr);
  return NULL;
}

static void vm_blk_iterate(vm_block_h b) {
  const vm_span_t* sp = vm_block_get_span(b);
  const vm_span_t range = sp ? *sp : (vm_span_t){0, 0};
  vm_block_claim_span(b, range.start, range.end);

  vm_iterate_code_t* c = (vm_iterate_code_t*)vm_block_get_custom_data(b);
  vm_obj_h* q = vm_block_get_outputs(b);
  vm_obj_h idx = (b->cfg.q_cnt > VM_OUT_ITER_INDEX) ? q[VM_OUT_ITER_INDEX] : NULL;
  vm_obj_h item = (b->cfg.q_cnt > VM_OUT_ITER_ITEM) ? q[VM_OUT_ITER_ITEM] : NULL;

  vm_obj_payload_t p = {0};
  const bool go = (b->cfg.rt & VM_BLK_RT_SPAN) && vm_block_is_enabled(b) && vm_block_check(b, vm_iter_array(b, &p));
  if (!go || p.count == 0) {
    vm_block_set_eno(b, false);
    return;
  }
  vm_block_set_eno(b, true);

  uint32_t i = 0;
  while (i < p.count) {
    if (unlikely(i >= c->max_turns)) {
      vm_iter_capped(b, c, i);
      return;
    }
    if (idx && !vm_block_check(b, VM_OBJ_SET_SCALAR(i, idx))) return;
    if (item && p.type == VM_OBJ_PTR) {
      if (!vm_block_check(b, vm_obj_link_direct(item, 0, ((vm_obj_h*)p.ptr)[i]))) return;
    }

    vm_exec_run_range(range.start, range.end);
    if (vm_exec_cancelled()) return;
    i++;
    if (i < p.count && !vm_block_check(b, vm_iter_array(b, &p))) return;
  }

  c->rt &= (uint8_t)~VM_ITER_RT_BAD;
}

// Iterate over
VM_BLOCK_TYPE_DEFINE(VM_BLK_ITERATE, 22, .run = vm_blk_iterate, .max_in = 1, .max_q = 2, .required_in = 0x1u,
                     .state_len = sizeof(vm_iterate_code_t));
