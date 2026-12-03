#include "vm_blocks.h"

#include <assert.h>
#include <string.h>

const vm_block_type_t* g_vm_block_types[VM_BLOCK_TYPES_MAX];

// Every VM_BLOCK_TYPE_DEFINE, gathered by the linker (vm_core.lf).
LINKER_SET_DEFINE(vm_block_types, vm_block_type_entry_t);

/* A number's range is checked where a block declares it and a type defined twice fails to link: two blocks with one
   number and a type without a body are left, mistakes in the source. */
void vm_block_types_init(void) {
  memset(g_vm_block_types, 0, sizeof(g_vm_block_types));
  LINKER_SET_FOREACH(vm_block_types, vm_block_type_entry_t, it) {
    assert(it->type->run != NULL && "a block type without a body");
    assert(g_vm_block_types[it->id] == NULL && "two block types with one number (VM_BLOCK_TYPE_DECLARE)");
    g_vm_block_types[it->id] = it->type;
  }
}

uint16_t vm_block_types_count(void) {
  return (uint16_t)LINKER_SET_COUNT(vm_block_types);
}
