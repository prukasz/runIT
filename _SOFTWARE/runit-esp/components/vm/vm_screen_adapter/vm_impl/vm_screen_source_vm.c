/**
 * @file
 * @brief The program's values for the adapter (vm_screen_source.h), read from the VM's objects. Not built for the
 *        host tests: they read the test's.
 */
#include "vm_screen_source.h"

#include "vm_obj.h"
#include "vm_obj_access_core.h"

uint32_t vm_screen_source_pass(void) {
  return g_vm_pass;
}

bool vm_screen_source_changed(vm_screen_ref_t ref, uint32_t from) {
  vm_obj_h obj = vm_obj_lookup_by_id(ref.obj_id);
  return obj != NULL && vm_obj_changed_since(obj, from);
}

bool vm_screen_source_read(vm_screen_ref_t ref, vm_screen_value_t *out) {
  vm_obj_h obj = vm_obj_lookup_by_id(ref.obj_id);
  if (obj == NULL) {
    return false;
  }
  uint8_t type = obj->head.d.obj_t;
  if (type == VM_OBJ_STR) {
    uint16_t size = vm_obj_get_payload_size(obj);
    *out = (vm_screen_value_t){.type = type, .len = (uint8_t)(size > UINT8_MAX ? UINT8_MAX : size),
                               .data = vm_obj_get_payload_ptr(obj)};
    return true;
  }
  if (!vm_type_is_scalar(type) || ref.idx >= vm_obj_get_items_cnt(obj)) {
    return false;
  }
  *out = (vm_screen_value_t){.type = type, .len = (uint8_t)vm_obj_get_type_size(obj),
                             .data = vm_obj_get_elem_ptr(obj, ref.idx)};
  return true;
}
