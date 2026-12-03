#pragma once

/*
The palette: every block type this firmware can run, as a table of pointers indexed by block type (its number,
VM_BLOCK_TYPE_DECLARE in the block's header, vm_block.h). A block type defines itself with VM_BLOCK_TYPE_DEFINE in its
own file, an entry of the linker set `vm_block_types` (linker_set.h), the way a device driver does
(SYS_DEVICE_TYPE_DEFINE): nothing central lists the blocks or their numbers, and nothing runs before app_main. vm_init
fills the table from the set, so a pass finds a body by its index. The component that holds the block files is linked
WHOLE_ARCHIVE, because nothing references a block and the linker would leave its entry out.
*/

#include "linker_set.h"
#include "vm_block_helpers.h"

/* ========================================================================= */
/* Registry & lookups                                                        */
/* ========================================================================= */

/* One pointer per block type, indexed by block_type; NULL = not in the palette. Filled by vm_block_types_init only. */
extern const vm_block_type_t* g_vm_block_types[VM_BLOCK_TYPES_MAX];

/** @brief A block type and its ID in the linker set `vm_block_types`: VM_BLOCK_TYPE_DEFINE adds one. */
typedef struct {
  uint8_t id;
  const vm_block_type_t* type;
} vm_block_type_entry_t;

/** @brief Fills the palette (g_vm_block_types) from the set `vm_block_types`. Called by vm_init, before a program loads. */
void vm_block_types_init(void);

/** @brief How many block types the firmware has. */
uint16_t vm_block_types_count(void);

/**
 * @brief Defines a block type: an entry of the linker set `vm_block_types`. `ID` is the VM_BLK_ name its source
 * declared (VM_BLOCK_TYPE_DECLARE): it names the statics, so a file may define several types, and the entry is the
 * global symbol vm_block__type_<ID>, so a type defined twice fails to link.
 * @usage VM_BLOCK_TYPE_DEFINE(VM_BLK_SET, .run = vm_blk_set, .check = vm_verify_set, .min_in = 2, .max_in = 2,
 *                             .required_in = 0x2u, .state_len = sizeof(vm_block_set_data_t));
 */
#define VM_BLOCK_TYPE_DEFINE(ID, ...)                                                                   \
  static const vm_block_type_t s_vm_block_type_##ID = {__VA_ARGS__};                                    \
  LINKER_SET_ITEM(vm_block_types) const vm_block_type_entry_t vm_block__type_##ID = {                   \
      .id   = (ID),                                                                                     \
      .type = &s_vm_block_type_##ID,                                                                    \
  };

/** @brief Palette entry for @p block_type; NULL if no block type has that id. */
static inline const vm_block_type_t* vm_block_type_of(uint8_t block_type) {
  return block_type < VM_BLOCK_TYPES_MAX ? g_vm_block_types[block_type] : NULL;
}

/** @brief Body of @p block_type; NULL if not in the palette. */
static inline vm_block_fn vm_block_fn_for(uint8_t block_type) {
  const vm_block_type_t* type = vm_block_type_of(block_type);
  return type ? type->run : NULL;
}

/**
 * @brief Load-time check of a built block against its palette entry: pin
 * counts, required pins, private-state size, then the type's own check.
 * Run once by vm_block_create(); a block that fails never runs.
 */
static inline bool vm_block_verify(vm_block_h b) {
  const vm_block_type_t* type = vm_block_type_of(b->cfg.block_type);
  if (!type) return false;
  if (!vm_block_shape_valid(b, type)) return false;
  if (b->cfg.custom_len < type->state_len) return false;
  return type->check ? type->check(b) : true;
}
