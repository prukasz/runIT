#pragma once

#include "errors.h"
#include "vm_screen_adapter_id.h"

/* Errors of vm_screen_adapter (MODULE_ID_VM_SCREEN): a binding's widget (`screen_id`, an ID of sys_screen) and the
 * widget's property (`prop`, sys_screen_prop_e). */

#define ERR_VM_SCREEN_MAP(X, M)                                                                                                                                                   \
  X(M, ERR_VM_SCREEN_BINDS_FULL, 1, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t max; }) /* every binding is taken */                                                              \
  X(M, ERR_VM_SCREEN_BIND_TAKEN, 2, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ }) /* the property is set by another binding */           \
  X(M, ERR_VM_SCREEN_PROP,       3, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ }) /* not a bindable sys_screen_prop_e */                 \
  X(M, ERR_VM_SCREEN_SET_FAILED, 4, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ }) /* sys_screen refused a value: once until a set passes */ \
  X(M, ERR_VM_SCREEN_MODE,           5, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t mode; /*@enum-ref vm_screen_mode_e*/ })  /* not a vm_screen_mode_e */ \
  X(M, ERR_VM_SCREEN_TEMPLATE,       6, ERR_SEV_MEDIUM, { uint8_t screen_id; })                                               /* malformed text template */ \
  X(M, ERR_VM_SCREEN_TEMPLATES_FULL, 7, ERR_SEV_MEDIUM, { uint8_t screen_id; uint8_t max; })                                  /* every template slot is taken */

ERR_TAGS_DECLARE(MODULE_ID_VM_SCREEN, ERR_VM_SCREEN_MAP)
