#pragma once

/*
The palette: every block type this firmware can run, as a table of pointers indexed by block type (its number,
vm_block.h). A block type defines itself with VM_BLOCK_TYPE_DEFINE in its own file, an entry of the linker set
`vm_block_types` (linker_set.h), the way a device driver does (SYS_DEVICE_TYPE_DEFINE): nothing central lists the blocks
or their numbers, and nothing runs before app_main. The VM's constructor fills the table from the set, so a pass finds a body by its
index. The component that holds the block files is linked WHOLE_ARCHIVE, because nothing references a block and the
linker would leave its entry out.
*/

#include "linker_set.h"
#include "vm_block_helpers.h"

/* ========================================================================= */
/* Registry & lookups                                                        */
/* ========================================================================= */

/* One pointer per block type, indexed by block_type; NULL = not in the palette. Filled by vm_block_types_init only. */
extern const vm_block_type_t* g_vm_block_types[VM_BLOCK_TYPES_MAX];

/** @brief An entry of the linker set `vm_block_types`: VM_BLOCK_TYPE_DEFINE adds one. */
typedef const vm_block_type_t* vm_block_type_p;

/** @brief Fills the palette (g_vm_block_types) from the set `vm_block_types`. Called by the VM's constructor (vm_start), before app_main. */
void vm_block_types_init(void);

/**
 * @brief Defines a block type: its number and its entry of the linker set `vm_block_types`. `ID` (VM_BLK_<NAME>)
 * becomes the enumerator of the number, and names the statics, so a file may define several types; the entry is the
 * global symbol vm_block__type_<ID>, so a type defined twice fails to link. A number outside
 * 1..VM_BLOCK_TYPES_MAX - 1 fails to compile.
 * @usage VM_BLOCK_TYPE_DEFINE(VM_BLK_SET, 6, .run = vm_blk_set, .check = vm_verify_set, .max_in = 2,
 *                             .required_in = 0x2u, .state_len = sizeof(vm_block_set_data_t));
 */
#define VM_BLOCK_TYPE_DEFINE(ID, number, ...)                                                      \
  enum { ID = (number) };                                                                          \
  _Static_assert((number) > VM_BLK_NONE && (number) < VM_BLOCK_TYPES_MAX,                          \
                 #ID ": not a number of the palette");                                             \
  static const vm_block_type_t s_vm_block_type_##ID = {.id = ID, __VA_ARGS__};                     \
  LINKER_SET_ITEM(vm_block_types) const vm_block_type_p vm_block__type_##ID = &s_vm_block_type_##ID

/** @brief Palette entry for @p block_type; NULL if no block type has that id. */
static inline const vm_block_type_t* vm_block_type_of(uint8_t block_type) {
  return block_type < VM_BLOCK_TYPES_MAX ? g_vm_block_types[block_type] : NULL;
}
