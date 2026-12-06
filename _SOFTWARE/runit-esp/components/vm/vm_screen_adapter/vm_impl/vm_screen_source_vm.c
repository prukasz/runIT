/**
 * @file
 * @brief The program's values for the adapter (vm_screen_source.h), read from the VM's objects. Not built for the
 *        host tests: they read the test's.
 */
#include "vm_screen_source.h"

#include "vm_obj.h"
#include "vm_obj_access_core.h"

bool vm_screen_source_read(vm_screen_ref_t ref, uint32_t count, vm_screen_value_t *out) {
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
  if (!vm_type_is_scalar(type) || (uint32_t)ref.idx + count > vm_obj_get_items_cnt(obj)) {
    return false;
  }
  *out = (vm_screen_value_t){.type = type, .len = (uint8_t)(count * vm_obj_get_type_size(obj)),
                             .data = vm_obj_get_elem_ptr(obj, ref.idx)};
  return true;
}
