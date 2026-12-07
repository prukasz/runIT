/**
 * @file
 * @brief What the adapter reads of the program: its values, by reference, at the VM's sample point (the end of a
 *        pass: no block runs, so the values are the pass's). The only place that reads the VM's objects
 *        (vm_impl/vm_screen_source_vm.c); in tests, the test's.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

/** @brief The VM's open change window now (`g_vm_pass`), after the VM closed the pass's writes. */
uint32_t vm_screen_source_pass(void);

/**
 * @brief Whether object `obj_id` (vm_id.h) changed since the window `from` (vm_obj.h). Side-effect free: a template
 * tests all its slots against the same `from`. An object that is not there never changed.
 */
bool vm_screen_source_changed(uint16_t obj_id, uint32_t from);

/**
 * @brief One value of object `obj_id`: its element `idx` (0 for a single value), or a text (STR) whole, `idx` ignored.
 * Only from the VM's sample hook: the bytes are the program's, valid until the hook returns.
 * @param[out] type vm_obj_t_e: a number (U8, U32, I32, F, B) or STR
 * @param[out] len  The bytes: one element, or a text's up to UINT8_MAX
 * @return The bytes (packed, little-endian), or NULL when there is no such value: no object of that ID, an element
 *         past the end, a type that holds none
 */
const uint8_t *vm_screen_source_read(uint16_t obj_id, uint16_t idx, uint8_t *type, uint8_t *len);
