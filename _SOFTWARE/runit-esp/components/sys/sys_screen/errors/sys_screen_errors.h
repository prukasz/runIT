#pragma once

#include "errors.h"
#include "sys_screen_id.h"

/* Errors of sys_screen (MODULE_ID_SCREEN): the ID of an object (`id`, 1 .. the table's size; 0 is no object), its type
 * in the dictionary and its parent (`parent`: an object's ID, 0 for a screen). */

#define ERR_SYS_SCREEN_MAP(X, M)                                                                                                                              \
  X(M, ERR_SCREEN_ID_OUT_OF_RANGE, 1,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t max; }) /* an ID outside 1 .. max, the size of the table */                         \
  X(M, ERR_SCREEN_ID_TAKEN,        2,  ERR_SEV_MEDIUM,   { uint8_t id; }) /* create on an ID that holds an object: delete it first */                              \
  X(M, ERR_SCREEN_NO_OBJECT,       3,  ERR_SEV_MEDIUM,   { uint8_t id; }) /* an ID that holds no object */                                                         \
  X(M, ERR_SCREEN_TYPE_UNKNOWN,    4,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t type; }) /* a type the dictionary does not have */                                  \
  X(M, ERR_SCREEN_PARENT_MISSING,  5,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t parent; }) /* the parent's ID holds no object: create the parent first */           \
  X(M, ERR_SCREEN_BAD_PARENT,      6,  ERR_SEV_MEDIUM,   { uint8_t id; uint8_t type; uint8_t parent; }) /* a screen with a parent, or a widget with none */

ERR_TAGS_DECLARE(MODULE_ID_SCREEN, ERR_SYS_SCREEN_MAP)
