/**
 * @file
 * @brief What sys_screen needs of the engine that holds the objects (sys_screen_driver_t): the module knows the engine
 *        only through this table, so it can be swapped, and in tests faked. Called only under the render lock. The
 *        implementation of the table (lvgl_impl) is not tested on the host.
 */
#pragma once

#include <stdint.h>

/** @brief A screen's type in sys_screen's table and in set: 0, below every sys_screen_type_e */
#define SYS_SCREEN_ENGINE_SCREEN 0u

/** @brief The engine's side of the objects: one table of what sys_screen asks of it */
typedef struct sys_screen_driver_s {
    /**
     * @brief Makes an empty screen and ties `id` to it (see widget_create).
     * @return The engine's object, NULL when it made none
     */
    void *(*screen_create)(uint8_t id);
    /**
     * @brief Makes a widget of `type` (sys_screen_type_e) inside `parent` and ties `id` to it: when the engine
     * deletes it, for any reason (it, its parent, the reset of the engine), it calls sys_screen_engine_deleted(id).
     * @return The engine's object, NULL when it made none
     */
    void *(*widget_create)(uint8_t type, void *parent, uint8_t id);
    /** @brief Deletes `obj` and every object inside it, each with its sys_screen_engine_deleted */
    void (*destroy)(void *obj);
    /**
     * @brief Sets property `prop` (sys_screen_prop_e) of `obj`, of `type` (SYS_SCREEN_ENGINE_SCREEN or
     * sys_screen_type_e), to `data`, checked already: one of the type's, `len` its size (0 resets size, colours or
     * font; a text: up to CONFIG_SYS_SCREEN_TEXT_MAX), the pool's room for what it copies.
     */
    void (*set)(void *obj, uint8_t type, uint8_t prop, const void *data, uint32_t len);
    /** @brief Shows screen `obj` on the display */
    void (*show)(void *obj);
} sys_screen_driver_t;

/**
 * @brief The engine sys_screen runs on: one instance, defined by the implementation of the library (lvgl_impl) and,
 * in tests, by the test. Never null.
 */
extern const sys_screen_driver_t sys_screen_driver;

/**
 * @brief From the engine: object `id` is being deleted; its slot is free again. Under the render lock. An ID with no
 * object is ignored.
 * @param id The ID given to screen_create or widget_create
 */
void sys_screen_engine_deleted(uint8_t id);
