/**
 * @file
 * @brief The objects' engine on LVGL 9.3: sys_screen_driver. Every object gets a callback on LV_EVENT_DELETE with its
 *        ID as the user data, which frees its slot. Called only under the render lock. Not tested on the host.
 */
#include <stdint.h>
#include <string.h>

#include "lvgl.h"
#include "sdkconfig.h"

#include "sys_screen.h"
#include "sys_screen_interface.h"

/** @brief A text with its NUL for lv_label_set_text, which copies it; used under the render lock only */
static char s_text[CONFIG_SYS_SCREEN_TEXT_MAX + 1];

/** @brief The fonts by sys_screen_font_e: each one LV_FONT_MONTSERRAT_<n> of lv_conf.h */
static const lv_font_t *const k_fonts[SYS_SCREEN_FONT_LAST + 1] = {
    [SYS_SCREEN_FONT_12] = &lv_font_montserrat_12,
    [SYS_SCREEN_FONT_14] = &lv_font_montserrat_14,
    [SYS_SCREEN_FONT_16] = &lv_font_montserrat_16,
    [SYS_SCREEN_FONT_24] = &lv_font_montserrat_24,
};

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
    case SYS_SCREEN_TYPE_BAR:
        return tie(lv_bar_create((lv_obj_t *)parent), id);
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

/**
 * @brief Two little-endian i16 of a value (POS, SIZE).
 * @param data The value, 4 bytes
 * @param[out] a The first
 * @param[out] b The second
 */
static void two_i16(const uint8_t *data, int16_t *a, int16_t *b)
{
    *a = (int16_t)(data[0] | (data[1] << 8));
    *b = (int16_t)(data[2] | (data[3] << 8));
}

/**
 * @brief A little-endian u32 of a value (VALUE, a colour).
 * @param data The value, 4 bytes
 * @return The number
 */
static uint32_t u32_of(const uint8_t *data)
{
    return (uint32_t)data[0] | ((uint32_t)data[1] << 8) | ((uint32_t)data[2] << 16) | ((uint32_t)data[3] << 24);
}

/**
 * @brief sys_screen_driver_t.set: the property on the LVGL object, a local style for a colour or a font (a text's
 * colour and font are inherited in LVGL); its value is checked already.
 * @param obj The screen or the widget
 * @param prop sys_screen_prop_e
 * @param data The value, little-endian
 * @param len Its bytes
 */
static void drv_set(void *obj, uint8_t prop, const void *data, uint32_t len)
{
    const uint8_t *d = data;
    int16_t a;
    int16_t b;
    switch (prop) {
    case SYS_SCREEN_PROP_POS:
        two_i16(d, &a, &b);
        lv_obj_set_pos((lv_obj_t *)obj, a, b);
        break;
    case SYS_SCREEN_PROP_SIZE:
        two_i16(d, &a, &b);
        lv_obj_set_size((lv_obj_t *)obj, a, b);
        break;
    case SYS_SCREEN_PROP_TEXT:
        memcpy(s_text, d, len);
        s_text[len] = '\0';
        lv_label_set_text((lv_obj_t *)obj, s_text);
        break;
    case SYS_SCREEN_PROP_VALUE:
        lv_bar_set_value((lv_obj_t *)obj, (int32_t)u32_of(d), LV_ANIM_OFF);
        break;
    case SYS_SCREEN_PROP_TEXT_COLOR:
        lv_obj_set_style_text_color((lv_obj_t *)obj, lv_color_hex(u32_of(d)), LV_PART_MAIN);
        break;
    case SYS_SCREEN_PROP_BG_COLOR:
        lv_obj_set_style_bg_color((lv_obj_t *)obj, lv_color_hex(u32_of(d)), LV_PART_MAIN);
        lv_obj_set_style_bg_opa((lv_obj_t *)obj, LV_OPA_COVER, LV_PART_MAIN);
        break;
    case SYS_SCREEN_PROP_BORDER_COLOR:
        lv_obj_set_style_border_color((lv_obj_t *)obj, lv_color_hex(u32_of(d)), LV_PART_MAIN);
        break;
    case SYS_SCREEN_PROP_INDICATOR_COLOR:
        lv_obj_set_style_bg_color((lv_obj_t *)obj, lv_color_hex(u32_of(d)), LV_PART_INDICATOR);
        break;
    case SYS_SCREEN_PROP_FONT:
        lv_obj_set_style_text_font((lv_obj_t *)obj, k_fonts[d[0]], LV_PART_MAIN);
        break;
    default:
        break;
    }
}

/**
 * @brief sys_screen_driver_t.show: loads the screen on the display.
 * @param obj The screen
 */
static void drv_show(void *obj)
{
    lv_screen_load((lv_obj_t *)obj);
}

const sys_screen_driver_t sys_screen_driver = {
    .screen_create = drv_screen_create,
    .widget_create = drv_widget_create,
    .destroy = drv_destroy,
    .set = drv_set,
    .show = drv_show,
};
