/**
 * @file
 * @brief The objects' engine on LVGL 9.3: sys_screen_driver. Every object gets a callback on LV_EVENT_DELETE with its
 *        ID as the user data, which frees its slot. Called only under the render lock. Not tested on the host.
 */
#include <stdint.h>

#include "lvgl.h"

#include "sys_screen.h"
#include "sys_screen_interface.h"

/**
 * @brief LV_EVENT_DELETE of an object: its slot is free.
 * @param e The event; its user data is the object's ID
 */
static void on_delete(lv_event_t *e)
{
    sys_screen_engine_deleted((uint8_t)(uintptr_t)lv_event_get_user_data(e));
}

/**
 * @brief Ties an object to its ID: the callback of its deletion.
 * @param obj The object, or NULL when none was made
 * @param id The object's ID
 * @return obj
 */
static void *tie(lv_obj_t *obj, uint8_t id)
{
    if (obj != NULL) {
        lv_obj_add_event_cb(obj, on_delete, LV_EVENT_DELETE, (void *)(uintptr_t)id);
    }
    return obj;
}

/**
 * @brief sys_screen_driver_t.screen_create: an LVGL screen (an object with no parent).
 * @param id The screen's ID
 * @return The screen, NULL when none was made
 */
static void *drv_screen_create(uint8_t id)
{
    return tie(lv_obj_create(NULL), id);
}

/**
 * @brief sys_screen_driver_t.widget_create: the LVGL object of a type.
 * @param type sys_screen_type_e
 * @param parent The parent's object
 * @param id The widget's ID
 * @return The widget, NULL when none was made
 */
static void *drv_widget_create(uint8_t type, void *parent, uint8_t id)
{
    switch (type) {
    case SYS_SCREEN_TYPE_CONTAINER:
        return tie(lv_obj_create((lv_obj_t *)parent), id);
    case SYS_SCREEN_TYPE_LABEL:
        return tie(lv_label_create((lv_obj_t *)parent), id);
    default:
        return NULL;
    }
}

/**
 * @brief sys_screen_driver_t.destroy: LVGL deletes the object and its children, each with its LV_EVENT_DELETE.
 * @param obj The object
 */
static void drv_destroy(void *obj)
{
    lv_obj_delete((lv_obj_t *)obj);
}

const sys_screen_driver_t sys_screen_driver = {
    .screen_create = drv_screen_create,
    .widget_create = drv_widget_create,
    .destroy = drv_destroy,
};
