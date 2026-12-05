#pragma once

#include "errors.h"
#include "sys_screen_id.h"

/* Errors of sys_screen (MODULE_ID_SCREEN): the ID of an object (`id`, 1 .. the table's size; 0 is no object), a
 * widget's type and its parent (`parent`: the ID of a screen or a widget). */

#define ERR_SYS_SCREEN_MAP(X, M)                                                                                                                                                                 \
  X(M, ERR_SCREEN_ID_OUT_OF_RANGE, 1,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t max; }) /* an ID outside 1 .. max, the size of the table */                                                       \
  X(M, ERR_SCREEN_ID_TAKEN,        2,  ERR_SEV_MEDIUM,   { uint8_t id; }) /* new or add on an ID that holds an object: remove it first */                                                        \
  X(M, ERR_SCREEN_NO_OBJECT,       3,  ERR_SEV_MEDIUM,   { uint8_t id; }) /* an ID that holds no object */                                                                                       \
  X(M, ERR_SCREEN_TYPE_UNKNOWN,    4,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t type; /*@enum-ref sys_screen_type_e*/ }) /* a widget's type that is not a sys_screen_type_e */                    \
  X(M, ERR_SCREEN_PARENT_MISSING,  5,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t parent; }) /* the parent's ID holds no object: make the parent first */                                           \
  X(M, ERR_SCREEN_SCREENS_FULL,    6,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t max; }) /* new while max screens exist: remove one first */                                                       \
  X(M, ERR_SCREEN_CREATE_FAILED,   7,  ERR_SEV_HIGH,     { uint8_t id; }) /* the engine made no object */                                                                                        \
  X(M, ERR_SCREEN_PROP_UNKNOWN,    8,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t type; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ }) /* not a property of the type */                           \
  X(M, ERR_SCREEN_PROP_LEN,        9,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ uint16_t len; uint16_t need; }) /* bytes: not the size, a text past need */ \
  X(M, ERR_SCREEN_NOT_A_SCREEN,    10, ERR_SEV_MEDIUM,   { uint8_t id; }) /* show of a widget */                                                                                                 \
  X(M, ERR_SCREEN_PROP_VALUE,      11, ERR_SEV_MEDIUM,   { uint8_t id; uint8_t prop; /*@enum-ref sys_screen_prop_e*/ uint32_t value; uint32_t max; }) /* a number past the property's max */

ERR_TAGS_DECLARE(MODULE_ID_SCREEN, ERR_SYS_SCREEN_MAP)
