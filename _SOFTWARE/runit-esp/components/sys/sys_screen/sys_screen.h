/**
 * @file
 * @brief sys_screen: LVGL screens and widgets made at run time on the render adapter (sys_render), each under an ID
 *        given from above (1 .. CONFIG_SYS_SCREEN_OBJECTS_MAX), a slot of one static table. Every call takes the
 *        render lock. The engine is reached only through sys_screen_driver (sys_screen_interface.h). Its remote
 *        commands are under MODULE_ID_SCREEN (router/sys_screen_router.h).
 */
#pragma once

#include <stdint.h>

#include "errors.h"
#include "sys_screen_errors.h"
#include "sys_screen_id.h"
#include "utils.h"

/** @brief A widget's type. Wire format: never renumber. */
//#ref-enum @alias Widget type
typedef enum sys_screen_type_e {
    SYS_SCREEN_TYPE_CONTAINER = 1, //@alias Container @description A plain object that holds others
    SYS_SCREEN_TYPE_LABEL     = 2, //@alias Label @description A text
    SYS_SCREEN_TYPE_BAR       = 3, //@alias Bar @description A value shown as a filled bar, 0..100
} sys_screen_type_e;

/** @brief The last member of sys_screen_type_e: the types are 1 .. this */
#define SYS_SCREEN_TYPE_LAST SYS_SCREEN_TYPE_BAR

/** @brief A widget's property (SCREEN_OP_SET): its value is the bytes after the head, packed, little-endian. Wire
 * format: never renumber. */
//#ref-enum @alias Widget property
typedef enum sys_screen_prop_e {
    SYS_SCREEN_PROP_POS   = 1, //@alias Position @description i16 x, i16 y: in its parent, px; every widget
    SYS_SCREEN_PROP_SIZE  = 2, //@alias Size @description i16 w, i16 h: px; every widget
    SYS_SCREEN_PROP_TEXT  = 3, //@alias Text @description UTF-8 bytes, no NUL, up to CONFIG_SYS_SCREEN_TEXT_MAX; a label
    SYS_SCREEN_PROP_VALUE = 4, //@alias Value @description i32, 0..100 (the engine clamps); a bar
} sys_screen_prop_e;

/** @brief The last member of sys_screen_prop_e: the properties are 1 .. this */
#define SYS_SCREEN_PROP_LAST SYS_SCREEN_PROP_VALUE

/** @brief No object: the parent of a screen */
#define SYS_SCREEN_ID_NONE 0u

/** @brief SCREEN_OP_NEW, SCREEN_OP_REMOVE and SCREEN_OP_SHOW args: an object's ID */
typedef struct {
    uint8_t id; /**< 1 .. CONFIG_SYS_SCREEN_OBJECTS_MAX */
} __attribute__((packed)) sys_screen_id_t;

/** @brief SCREEN_OP_ADD args: a widget, its type and where it goes */
typedef struct {
    uint8_t id;     /**< 1 .. CONFIG_SYS_SCREEN_OBJECTS_MAX, free */
    uint8_t type;   /**< sys_screen_type_e */
    uint8_t parent; /**< A screen or a widget that exists */
} __attribute__((packed)) sys_screen_add_t;

/** @brief SCREEN_OP_SET args: the head; the property's value follows it (sys_screen_prop_e) */
typedef struct {
    uint8_t id;   /**< A widget that exists */
    uint8_t prop; /**< sys_screen_prop_e, one of the widget's type */
} __attribute__((packed)) sys_screen_set_t;

/**
 * @brief Makes screen `id`, empty, and puts it in the table.
 * @param id 1 .. CONFIG_SYS_SCREEN_OBJECTS_MAX, free
 * @return ERR_SCREEN_ID_OUT_OF_RANGE{id, max}, ERR_SCREEN_ID_TAKEN{id}, ERR_SCREEN_SCREENS_FULL{id, max},
 *         the errors of sys_render_pool_check (ERR_RENDER_NOT_INSTALLED, ERR_RENDER_POOL_BELOW_RESERVE),
 *         ERR_SCREEN_CREATE_FAILED{id}, or NULL
 */
MUST_USE err_h sys_screen_new(uint8_t id);

/**
 * @brief Makes widget `id` of `type` inside `parent` (a screen or a widget) and puts it in the table.
 * @param id 1 .. CONFIG_SYS_SCREEN_OBJECTS_MAX, free
 * @param type sys_screen_type_e
 * @param parent The ID of an object that exists
 * @return ERR_SCREEN_ID_OUT_OF_RANGE{id, max}, ERR_SCREEN_TYPE_UNKNOWN{id, type}, ERR_SCREEN_ID_TAKEN{id},
 *         ERR_SCREEN_PARENT_MISSING{id, parent}, the errors of sys_render_pool_check, ERR_SCREEN_CREATE_FAILED{id},
 *         or NULL
 */
MUST_USE err_h sys_screen_add(uint8_t id, uint8_t type, uint8_t parent);

/**
 * @brief Removes object `id`, a screen or a widget, and every object inside it; their IDs are free again.
 * @param id 1 .. CONFIG_SYS_SCREEN_OBJECTS_MAX
 * @return ERR_SCREEN_ID_OUT_OF_RANGE{id, max}, ERR_SCREEN_NO_OBJECT{id}, or NULL
 */
MUST_USE err_h sys_screen_remove(uint8_t id);

/**
 * @brief Sets property `prop` of widget `id` to `data` (the property's value, sys_screen_prop_e). The app sets a
 * screen's layout and fixed texts through the router; the VM its numbers and texts through this call.
 * @param id A widget that exists
 * @param prop sys_screen_prop_e, one of the widget's type
 * @param data The value: packed, little-endian
 * @param len Its bytes: the property's size, a text's up to CONFIG_SYS_SCREEN_TEXT_MAX
 * @return ERR_SCREEN_ID_OUT_OF_RANGE{id, max}, ERR_SCREEN_NO_OBJECT{id}, ERR_SCREEN_PROP_UNKNOWN{id, type, prop},
 *         ERR_SCREEN_PROP_LEN{id, prop, len, need}, ERR_NULL_PTR (no data with a length), the errors of
 *         sys_render_pool_check (a text: its bytes and its NUL), or NULL
 */
MUST_USE err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len);

/**
 * @brief Shows screen `id` on the display.
 * @param id A screen that exists
 * @return ERR_SCREEN_ID_OUT_OF_RANGE{id, max}, ERR_SCREEN_NO_OBJECT{id}, ERR_SCREEN_NOT_A_SCREEN{id}, or NULL
 */
MUST_USE err_h sys_screen_show(uint8_t id);
