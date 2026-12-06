/**
 * @file
 * @brief What the adapter reads of the program: its values, by reference, at the VM's sample point (the end of a
 *        pass: no block runs, so the values are the pass's). The only place that reads the VM's objects
 *        (vm_impl/vm_screen_source_vm.c); in tests, the test's.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

/** @brief A value of the program: an object, or an element of an array */
typedef struct {
  uint16_t obj_id; /**< The VM object (vm_id.h) */
  uint16_t idx;    /**< Its element, 0 for a single value; a text (STR) is whole, its idx ignored */
} __attribute__((packed)) vm_screen_ref_t;

/** @brief A value as the VM holds it */
typedef struct {
  uint8_t type;      /**< vm_obj_t_e: a number (U8, U32, I32, F, B) or STR */
  uint8_t len;       /**< Bytes at data */
  const void *data;  /**< Packed, little-endian */
} vm_screen_value_t;

/** @brief The VM's open change window now (`g_vm_pass`), after the VM closed the pass's writes. */
uint32_t vm_screen_source_pass(void);

/**
 * @brief Whether `ref`'s object changed since the window `from` (vm_obj.h). Side-effect free so a future binding
 * reading several objects can test all of them against the same `from`. An object that is not there never changed.
 */
bool vm_screen_source_changed(vm_screen_ref_t ref, uint32_t from);

/**
 * @brief Reads one value of `ref` (element `ref.idx`, or a text whole). Only from the VM's sample hook: the data is
 * the program's, valid until the hook returns.
 * @param[out] out The type, the bytes (one element, or a text's bytes up to UINT8_MAX) and where they are
 * @return false when there is no such value: no object of that ID, an element past the end, a type that holds none
 */
bool vm_screen_source_read(vm_screen_ref_t ref, vm_screen_value_t *out);
