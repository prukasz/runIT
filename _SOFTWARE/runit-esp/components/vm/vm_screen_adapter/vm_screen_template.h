/**
 * @file
 * @brief A label's template, as the app compiles it: UTF-8 text with places for values, each place the byte
 *        VM_SCREEN_TEMPLATE_PLACE and then its format (VM_SCREEN_TEMPLATE_AS_IS or a number of decimals); the values
 *        fill the places in order. 0xFF is never a byte of UTF-8, so no text is taken for a place. Made once (checked
 *        whole), rendered at every change of a value; only each number is formatted, by a format of this file.
 */
#pragma once

#include <stdint.h>

#include "vm_screen_errors.h"

/** @brief A place: this byte, then its format */
#define VM_SCREEN_TEMPLATE_PLACE 0xFFu

/** @brief A place's format: the value as it is; else its decimals, 0 .. VM_SCREEN_DECIMALS_MAX */
#define VM_SCREEN_TEMPLATE_AS_IS 0xFFu

/** @brief The most decimals a place asks for */
#define VM_SCREEN_DECIMALS_MAX 6u

/** @brief The most places for values in one template */
#define VM_SCREEN_TEMPLATE_VALUES_MAX 5u

/** @brief A checked template */
typedef struct {
  uint8_t len;                               /**< Bytes of text, the places' two each counted */
  uint8_t values;                            /**< Its places, 1 .. VM_SCREEN_TEMPLATE_VALUES_MAX */
  char text[CONFIG_VM_SCREEN_TEMPLATE_MAX];  /**< No NUL */
} vm_screen_template_t;

/** @brief One value for a place: a VM object's payload as the VM gives it */
typedef struct {
  uint8_t type;      /**< vm_obj_t_e: a number (U8, U32, I32, F, B) or STR */
  uint8_t len;       /**< Bytes at data: a number's size, a text's (it ends there or at a NUL) */
  const void *data;  /**< Packed, little-endian */
} vm_screen_value_t;

/**
 * @brief Checks `text` and makes the template of it.
 * @param[out] t   The template; left as it was when the text is wrong
 * @param[out] pos The byte of the text that is wrong
 * @return VM_SCREEN_TEMPLATE_OK, or what is wrong
 */
vm_screen_template_e vm_screen_template_make(vm_screen_template_t *t, const char *text, uint32_t len, uint32_t *pos);

/**
 * @brief Renders the template with its values: the text as it is, each place its value. A number as it is as the
 * shortest that shows it, else with its decimals; a text as it is (the decimals ignored); a value it cannot read (a
 * type that is no value, fewer bytes than the type's) as "?". What does not fit in `cap` is cut, never inside a UTF-8
 * character, and nothing goes in after the cut.
 * @param values t->values of them, in the order of the places
 * @param[out] out The text, no NUL
 * @return Its bytes, up to cap
 */
uint32_t vm_screen_template_render(const vm_screen_template_t *t, const vm_screen_value_t *values, char *out,
                                   uint32_t cap);
