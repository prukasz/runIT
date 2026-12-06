#pragma once

#include "errors.h"
#include "vm_screen_adapter_id.h"

/* Errors of vm_screen_adapter (MODULE_ID_VM_SCREEN): a binding's widget (`screen_id`, an ID of sys_screen), the
 * widget's property (`prop`, sys_screen_prop_e) and a place of a label's template (`place`, from 0). */

#define ERR_VM_SCREEN_MAP(X, M)                                                                                                                                                           \
  X(M, ERR_VM_SCREEN_BINDS_FULL,     1, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t max; }) /* every direct binding is taken */                                                          \
  X(M, ERR_VM_SCREEN_BIND_TAKEN,     2, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ }) /* the property is set by another binding or template */    \
  X(M, ERR_VM_SCREEN_PROP,           3, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ }) /* not a sys_screen_prop_e, or TEXT bound directly */       \
  X(M, ERR_VM_SCREEN_TEMPLATE,       4, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t pos; uint8_t reason; /*@enum-ref vm_screen_template_e*/ }) /* a template, wrong at byte pos */       \
  X(M, ERR_VM_SCREEN_TEMPLATES_FULL, 5, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t max; }) /* every template is taken */                                                                \
  X(M, ERR_VM_SCREEN_NO_TEMPLATE,    6, ERR_SEV_MEDIUM, { uint8_t screen_id; }) /* a value bound to a place of a label with no template */                                                \
  X(M, ERR_VM_SCREEN_PLACE,          7, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t place; uint8_t places; }) /* no such place: 0 .. places - 1 */                                       \
  X(M, ERR_VM_SCREEN_PLACE_TAKEN,    8, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t place; }) /* the place has its value already */                                                      \
  X(M, ERR_VM_SCREEN_SET_FAILED,     9, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ }) /* sys_screen refused a value: once until a set passes */

ERR_TAGS_DECLARE(MODULE_ID_VM_SCREEN, ERR_VM_SCREEN_MAP)

/** @brief What is wrong with a text's template (ERR_VM_SCREEN_TEMPLATE's `reason`). */
//#ref-enum @alias Template error
typedef enum vm_screen_template_e {
  VM_SCREEN_TEMPLATE_OK         = 0,  //@alias Fine @description Nothing: the template is made
  VM_SCREEN_TEMPLATE_CUT        = 1,  //@alias Cut @description A place's mark is the last byte: its format is missing
  VM_SCREEN_TEMPLATE_BAD_FORMAT = 2,  //@alias Bad format @description A place's format is neither as-is nor 0 .. VM_SCREEN_DECIMALS_MAX decimals
  VM_SCREEN_TEMPLATE_NO_VALUE   = 3,  //@alias No value @description No place: the text shows no value
  VM_SCREEN_TEMPLATE_TOO_MANY   = 4,  //@alias Too many values @description More places than VM_SCREEN_TEMPLATE_VALUES_MAX
  VM_SCREEN_TEMPLATE_TOO_LONG   = 5,  //@alias Too long @description Longer than CONFIG_VM_SCREEN_TEMPLATE_MAX bytes
} vm_screen_template_e;
