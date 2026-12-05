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

/** @brief The display's own blank screen, remembered before the first show so removing the active screen clears cleanly */
static lv_obj_t *s_blank;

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
 * @brief LV_EVENT_DELETE of the display's initial blank screen (on display reset).
 * @param e Unused
 */
static void on_blank_delete(lv_event_t *e)
{
    (void)e;
    s_blank = NULL;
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
 * @brief sys_screen_driver_t.screen_create: an LVGL screen (an object with no parent), non-scrollable.
 * @param id The screen's ID
 * @return The screen, NULL when none was made
 */
static void *drv_screen_create(uint8_t id)
{
    lv_obj_t *scr = lv_obj_create(NULL);
    if (scr != NULL) {
        lv_obj_remove_flag(scr, LV_OBJ_FLAG_SCROLLABLE);
    }
    return tie(scr, id);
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
    lv_obj_t *obj = NULL;
    switch (type) {
    case SYS_SCREEN_TYPE_CONTAINER:
        obj = lv_obj_create((lv_obj_t *)parent);
        if (obj != NULL) {
            lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
        }
        break;
    case SYS_SCREEN_TYPE_LABEL:
        obj = lv_label_create((lv_obj_t *)parent);
        break;
    case SYS_SCREEN_TYPE_BAR:
        obj = lv_bar_create((lv_obj_t *)parent);
        break;
    default:
        break;
    }
    return tie(obj, id);
}

/**
 * @brief sys_screen_driver_t.destroy: switches back to the display's blank screen when deleting the active screen,
 * then deletes the object and its children, each with its LV_EVENT_DELETE.
 * @param obj The object
 */
static void drv_destroy(void *obj)
{
    if ((lv_obj_t *)obj == lv_screen_active() && s_blank != NULL) {
        lv_screen_load(s_blank);
    }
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
 * @brief Sets a local colour style property only when it differs, avoiding redundant LVGL style refreshes.
 * @param obj The LVGL object
 * @param prop LV_STYLE_* colour property
 * @param sel Style selector (part)
 * @param color The colour
 */
static void set_color_prop(lv_obj_t *obj, lv_style_prop_t prop, lv_style_selector_t sel, lv_color_t color)
{
    lv_style_value_t cur;
    if (lv_obj_get_local_style_prop(obj, prop, &cur, sel) == LV_STYLE_RES_FOUND && lv_color_eq(cur.color, color)) {
        return;
    }
    lv_style_value_t val = {.color = color};
    lv_obj_set_local_style_prop(obj, prop, val, sel);
}

/**
 * @brief sys_screen_driver_t.set: the property on the LVGL object, a local style for a colour or a font (len 0 removes
 * the local style to restore the engine's default or inherited value); its value is checked already.
 * @param obj The screen or the widget
 * @param prop sys_screen_prop_e
 * @param data The value, little-endian
 * @param len Its bytes (0 resets size, colours or font)
 */
static void drv_set(void *obj, uint8_t prop, const void *data, uint32_t len)
{
    lv_obj_t *o = (lv_obj_t *)obj;
    const uint8_t *d = data;
    int16_t a;
    int16_t b;
    switch (prop) {
    case SYS_SCREEN_PROP_POS:
        two_i16(d, &a, &b);
        lv_obj_set_pos(o, a, b);
        break;
    case SYS_SCREEN_PROP_SIZE:
        if (len == 0u) {
            lv_obj_remove_local_style_prop(o, LV_STYLE_WIDTH, LV_PART_MAIN);
            lv_obj_remove_local_style_prop(o, LV_STYLE_HEIGHT, LV_PART_MAIN);
        } else {
            two_i16(d, &a, &b);
            lv_obj_set_size(o, a, b);
        }
        break;
    case SYS_SCREEN_PROP_TEXT: {
        const char *cur = lv_label_get_text(o);
        if (cur != NULL && strlen(cur) == len && (len == 0u || memcmp(cur, d, len) == 0)) {
            break;
        }
        if (len > 0u) {
            memcpy(s_text, d, len);
        }
        s_text[len] = '\0';
        lv_label_set_text(o, s_text);
        break;
    }
    case SYS_SCREEN_PROP_VALUE:
        lv_bar_set_value(o, (int32_t)u32_of(d), LV_ANIM_OFF);
        break;
    case SYS_SCREEN_PROP_TEXT_COLOR:
        if (len == 0u) {
            lv_obj_remove_local_style_prop(o, LV_STYLE_TEXT_COLOR, LV_PART_MAIN);
        } else {
            set_color_prop(o, LV_STYLE_TEXT_COLOR, LV_PART_MAIN, lv_color_hex(u32_of(d)));
        }
        break;
    case SYS_SCREEN_PROP_BG_COLOR:
        if (len == 0u) {
            lv_obj_remove_local_style_prop(o, LV_STYLE_BG_COLOR, LV_PART_MAIN);
            lv_obj_remove_local_style_prop(o, LV_STYLE_BG_OPA, LV_PART_MAIN);
        } else {
            set_color_prop(o, LV_STYLE_BG_COLOR, LV_PART_MAIN, lv_color_hex(u32_of(d)));
            lv_style_value_t opa;
            if (lv_obj_get_local_style_prop(o, LV_STYLE_BG_OPA, &opa, LV_PART_MAIN) != LV_STYLE_RES_FOUND ||
                opa.num != LV_OPA_COVER) {
                lv_obj_set_style_bg_opa(o, LV_OPA_COVER, LV_PART_MAIN);
            }
        }
        break;
    case SYS_SCREEN_PROP_BORDER_COLOR:
        if (len == 0u) {
            lv_obj_remove_local_style_prop(o, LV_STYLE_BORDER_COLOR, LV_PART_MAIN);
        } else {
            set_color_prop(o, LV_STYLE_BORDER_COLOR, LV_PART_MAIN, lv_color_hex(u32_of(d)));
        }
        break;
    case SYS_SCREEN_PROP_INDICATOR_COLOR:
        if (len == 0u) {
            lv_obj_remove_local_style_prop(o, LV_STYLE_BG_COLOR, LV_PART_INDICATOR);
        } else {
            set_color_prop(o, LV_STYLE_BG_COLOR, LV_PART_INDICATOR, lv_color_hex(u32_of(d)));
        }
        break;
    case SYS_SCREEN_PROP_FONT:
        if (len == 0u) {
            lv_obj_remove_local_style_prop(o, LV_STYLE_TEXT_FONT, LV_PART_MAIN);
        } else {
            const lv_font_t *font = k_fonts[d[0]];
            lv_style_value_t cur;
            if (lv_obj_get_local_style_prop(o, LV_STYLE_TEXT_FONT, &cur, LV_PART_MAIN) != LV_STYLE_RES_FOUND ||
                cur.ptr != font) {
                lv_obj_set_style_text_font(o, font, LV_PART_MAIN);
            }
        }
        break;
    default:
        break;
    }
}

/**
 * @brief sys_screen_driver_t.show: loads the screen on the display, remembering the display's initial blank screen.
 * @param obj The screen
 */
static void drv_show(void *obj)
{
    if (s_blank == NULL) {
        lv_obj_t *cur = lv_screen_active();
        if (cur != NULL && cur != (lv_obj_t *)obj) {
            s_blank = cur;
            lv_obj_add_event_cb(s_blank, on_blank_delete, LV_EVENT_DELETE, NULL);
        }
    }
    lv_screen_load((lv_obj_t *)obj);
}

const sys_screen_driver_t sys_screen_driver = {
    .screen_create = drv_screen_create,
    .widget_create = drv_widget_create,
    .destroy = drv_destroy,
    .set = drv_set,
    .show = drv_show,
};
