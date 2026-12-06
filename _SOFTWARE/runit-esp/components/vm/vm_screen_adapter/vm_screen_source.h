/**
 * @file
 * @brief What the adapter reads of the program: its values, by reference, at the VM's sample point (the end of a
 *        pass: no block runs, so the values are the pass's). The only place that reads the VM's objects
 *        (vm_impl/vm_screen_source_vm.c); in tests, the test's.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "vm_screen_template.h"

/** @brief A value of the program: an object, or an element of an array */
typedef struct {
  uint16_t obj_id; /**< The VM object (vm_id.h) */
  uint16_t idx;    /**< Its element, 0 for a single value; a text (STR) is whole, its idx ignored */
} __attribute__((packed)) vm_screen_ref_t;

/**
 * @brief Reads `count` elements of `ref` from `ref.idx` on (a text: all of it, whatever `count`). Only from the VM's
 * sample hook: the data is the program's, valid until the hook returns.
 * @param[out] out The type, the bytes (count elements, a text's bytes up to UINT8_MAX) and where they are
 * @return false when there is no such value: no object of that ID, an element past the end, a type that holds none
 */
bool vm_screen_source_read(vm_screen_ref_t ref, uint32_t count, vm_screen_value_t *out);
