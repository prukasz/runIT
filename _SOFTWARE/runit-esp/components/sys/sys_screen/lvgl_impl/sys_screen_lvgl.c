/**
 * @file
 * @brief The objects' engine on LVGL 9.3: sys_screen_driver. A widget type is a row of k_widgets (how it is made, the
 *        properties of its own); the properties every object shares are set here once. Every object gets a callback
 *        on LV_EVENT_DELETE with its ID as the event's user data, which frees its slot, and its type as the object's
 *        user data. Called only under the render lock. Not tested on the host.
 */
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "lvgl.h"
#include "sdkconfig.h"

#include "sys_screen.h"
#include "sys_screen_interface.h"

/** @brief A screen's type, the object's user data: 0, below every sys_screen_type_e */
#define TYPE_SCREEN 0u

/**
 * @brief A widget type on LVGL: how it is made and how it sets the properties of its own.
 */
typedef struct {
    /** @brief Makes the widget in `parent`; NULL when none was made */
    lv_obj_t *(*create)(lv_obj_t *parent);
    /**
     * @brief Sets property `prop` of the type's own (checked already); NULL: the type has none.
     * @return false when `prop` is not one of its own: the shared ones then set it
     */
    bool (*set)(lv_obj_t *obj, uint8_t prop, const uint8_t *data, uint32_t len);
} widget_t;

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

/* ---- values ---------------------------------------------------------------------------------------------------- */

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
 * @brief A little-endian u32 of a value (VALUE, a colour, a half of RANGE).
 * @param data The value, 4 bytes
 * @return The number
 */
static uint32_t u32_of(const uint8_t *data)
{
    return (uint32_t)data[0] | ((uint32_t)data[1] << 8) | ((uint32_t)data[2] << 16) | ((uint32_t)data[3] << 24);
}

/**
 * @brief A colour of a value, or the theme's primary for an empty one (what a widget's own colour resets to).
 * @param obj The object, for its theme
 * @param data The colour, u32 0xRRGGBB little-endian
 * @param len 4, or 0 for the theme's
 * @return The colour
 */
static lv_color_t color_or_primary(lv_obj_t *obj, const uint8_t *data, uint32_t len)
{
    return len == 0u ? lv_theme_get_color_primary(obj) : lv_color_hex(u32_of(data));
}

/**
 * @brief A colour as a local style property: 0 bytes removes it; else it is set only when it differs, so LVGL
 * refreshes nothing for the same colour.
 * @param obj The LVGL object
 * @param prop LV_STYLE_* colour property
 * @param sel Style selector (part)
 * @param data The colour, u32 0xRRGGBB little-endian
 * @param len 4, or 0 to reset
 */
static void set_color(lv_obj_t *obj, lv_style_prop_t prop, lv_style_selector_t sel, const uint8_t *data, uint32_t len)
{
    if (len == 0u) {
        lv_obj_remove_local_style_prop(obj, prop, sel);
        return;
    }
    const lv_color_t color = lv_color_hex(u32_of(data));
    lv_style_value_t cur;
    if (lv_obj_get_local_style_prop(obj, prop, &cur, sel) != LV_STYLE_RES_FOUND || !lv_color_eq(cur.color, color)) {
        lv_obj_set_local_style_prop(obj, prop, (lv_style_value_t){.color = color}, sel);
    }
}

/* ---- the properties every object shares ------------------------------------------------------------------------ */

/**
 * @brief A property every object takes the same way: position, size, the colours of the text, the background and the
 * border, the font.
 * @param obj The screen or the widget
 * @param prop sys_screen_prop_e
 * @param data The value, little-endian
 * @param len Its bytes (0 resets size, colours or font)
 */
static void shared_set(lv_obj_t *obj, uint8_t prop, const uint8_t *data, uint32_t len)
{
    int16_t a;
    int16_t b;
    switch (prop) {
    case SYS_SCREEN_PROP_POS:
        two_i16(data, &a, &b);
        lv_obj_set_pos(obj, a, b);
        break;
    case SYS_SCREEN_PROP_SIZE:
        if (len == 0u) {
            lv_obj_remove_local_style_prop(obj, LV_STYLE_WIDTH, LV_PART_MAIN);
            lv_obj_remove_local_style_prop(obj, LV_STYLE_HEIGHT, LV_PART_MAIN);
        } else {
            two_i16(data, &a, &b);
            lv_obj_set_size(obj, a, b);
        }
        break;
    case SYS_SCREEN_PROP_TEXT_COLOR:
        set_color(obj, LV_STYLE_TEXT_COLOR, LV_PART_MAIN, data, len);
        break;
    case SYS_SCREEN_PROP_BG_COLOR: {
        set_color(obj, LV_STYLE_BG_COLOR, LV_PART_MAIN, data, len);
        /* opaque with a colour; this is the only setter of the local opacity, so found means LV_OPA_COVER */
        lv_style_value_t opa;
        if (len == 0u) {
            lv_obj_remove_local_style_prop(obj, LV_STYLE_BG_OPA, LV_PART_MAIN);
        } else if (lv_obj_get_local_style_prop(obj, LV_STYLE_BG_OPA, &opa, LV_PART_MAIN) != LV_STYLE_RES_FOUND) {
            lv_obj_set_style_bg_opa(obj, LV_OPA_COVER, LV_PART_MAIN);
        }
        break;
    }
    case SYS_SCREEN_PROP_BORDER_COLOR:
        set_color(obj, LV_STYLE_BORDER_COLOR, LV_PART_MAIN, data, len);
        break;
    case SYS_SCREEN_PROP_FONT:
        if (len == 0u) {
            lv_obj_remove_local_style_prop(obj, LV_STYLE_TEXT_FONT, LV_PART_MAIN);
        } else {
            const lv_font_t *font = k_fonts[data[0]];
            lv_style_value_t cur;
            if (lv_obj_get_local_style_prop(obj, LV_STYLE_TEXT_FONT, &cur, LV_PART_MAIN) != LV_STYLE_RES_FOUND ||
                cur.ptr != font) {
                lv_obj_set_style_text_font(obj, font, LV_PART_MAIN);
            }
        }
        break;
    default:
        break;
    }
}

/* ---- the widget types ------------------------------------------------------------------------------------------ */

/**
 * @brief A plain LVGL object, non-scrollable: a screen (no parent) or a container.
 * @param parent The parent's object, NULL for a screen
 * @return The object, NULL when none was made
 */
static lv_obj_t *plain_create(lv_obj_t *parent)
{
    lv_obj_t *obj = lv_obj_create(parent);
    if (obj != NULL) {
        lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
    }
    return obj;
}

/**
 * @brief A label's own: TEXT, skipped when unchanged; copied with its NUL from s_text.
 */
static bool label_set(lv_obj_t *obj, uint8_t prop, const uint8_t *data, uint32_t len)
{
    if (prop != SYS_SCREEN_PROP_TEXT) {
        return false;
    }
    const char *cur = lv_label_get_text(obj);
    if (cur != NULL && strlen(cur) == len && (len == 0u || memcmp(cur, data, len) == 0)) {
        return true;
    }
    if (len > 0u) {
        memcpy(s_text, data, len);
    }
    s_text[len] = '\0';
    lv_label_set_text(obj, s_text);
    return true;
}

/**
 * @brief A bar's own: VALUE without animation, RANGE, INDICATOR_COLOR (the filled part).
 */
static bool bar_set(lv_obj_t *obj, uint8_t prop, const uint8_t *data, uint32_t len)
{
    switch (prop) {
    case SYS_SCREEN_PROP_VALUE:
        lv_bar_set_value(obj, (int32_t)u32_of(data), LV_ANIM_OFF);
        return true;
    case SYS_SCREEN_PROP_RANGE:
        lv_bar_set_range(obj, (int32_t)u32_of(data), (int32_t)u32_of(data + 4));
        return true;
    case SYS_SCREEN_PROP_INDICATOR_COLOR:
        set_color(obj, LV_STYLE_BG_COLOR, LV_PART_INDICATOR, data, len);
        return true;
    default:
        return false;
    }
}

/**
 * @brief An arc that only shows its value: no knob and not clickable.
 * @param parent The parent's object
 * @return The arc, NULL when none was made
 */
static lv_obj_t *arc_create(lv_obj_t *parent)
{
    lv_obj_t *obj = lv_arc_create(parent);
    if (obj != NULL) {
        lv_obj_remove_style(obj, NULL, LV_PART_KNOB);
        lv_obj_remove_flag(obj, LV_OBJ_FLAG_CLICKABLE);
    }
    return obj;
}

/**
 * @brief An arc's own: VALUE, RANGE, INDICATOR_COLOR (the filled arc), BG_COLOR (the track's arc, not a box).
 */
static bool arc_set(lv_obj_t *obj, uint8_t prop, const uint8_t *data, uint32_t len)
{
    switch (prop) {
    case SYS_SCREEN_PROP_VALUE:
        lv_arc_set_value(obj, (int32_t)u32_of(data));
        return true;
    case SYS_SCREEN_PROP_RANGE:
        lv_arc_set_range(obj, (int32_t)u32_of(data), (int32_t)u32_of(data + 4));
        return true;
    case SYS_SCREEN_PROP_INDICATOR_COLOR:
        set_color(obj, LV_STYLE_ARC_COLOR, LV_PART_INDICATOR, data, len);
        return true;
    case SYS_SCREEN_PROP_BG_COLOR:
        set_color(obj, LV_STYLE_ARC_COLOR, LV_PART_MAIN, data, len);
        return true;
    default:
        return false;
    }
}

/**
 * @brief A LED's own: VALUE (the brightness, clamped to 0 .. 255, then by LVGL to its dimmest), INDICATOR_COLOR (its
 * light; empty: the theme's primary).
 */
static bool led_set(lv_obj_t *obj, uint8_t prop, const uint8_t *data, uint32_t len)
{
    switch (prop) {
    case SYS_SCREEN_PROP_VALUE: {
        const int32_t value = (int32_t)u32_of(data);
        lv_led_set_brightness(obj, (uint8_t)(value < 0 ? 0 : value > UINT8_MAX ? UINT8_MAX : value));
        return true;
    }
    case SYS_SCREEN_PROP_INDICATOR_COLOR:
        lv_led_set_color(obj, color_or_primary(obj, data, len));
        return true;
    default:
        return false;
    }
}

/**
 * @brief A line chart with its one series, in the theme's primary.
 * @param parent The parent's object
 * @return The chart, NULL when none was made (or its series)
 */
static lv_obj_t *chart_create(lv_obj_t *parent)
{
    lv_obj_t *obj = lv_chart_create(parent);
    if (obj != NULL &&
        lv_chart_add_series(obj, lv_theme_get_color_primary(obj), LV_CHART_AXIS_PRIMARY_Y) == NULL) {
        lv_obj_delete(obj);
        obj = NULL;
    }
    return obj;
}

/**
 * @brief A chart's own: VALUE (its next point), RANGE (of its height), POINTS, INDICATOR_COLOR (its line; empty: the
 * theme's primary).
 */
static bool chart_set(lv_obj_t *obj, uint8_t prop, const uint8_t *data, uint32_t len)
{
    lv_chart_series_t *series = lv_chart_get_series_next(obj, NULL);
    switch (prop) {
    case SYS_SCREEN_PROP_VALUE:
        lv_chart_set_next_value(obj, series, (int32_t)u32_of(data));
        return true;
    case SYS_SCREEN_PROP_RANGE:
        lv_chart_set_axis_range(obj, LV_CHART_AXIS_PRIMARY_Y, (int32_t)u32_of(data), (int32_t)u32_of(data + 4));
        return true;
    case SYS_SCREEN_PROP_POINTS:
        lv_chart_set_point_count(obj, (uint32_t)(data[0] | (data[1] << 8)));
        return true;
    case SYS_SCREEN_PROP_INDICATOR_COLOR:
        lv_chart_set_series_color(obj, series, color_or_primary(obj, data, len));
        return true;
    default:
        return false;
    }
}

/** @brief The widget types by sys_screen_type_e (a screen, TYPE_SCREEN, has only the shared properties) */
static const widget_t k_widgets[SYS_SCREEN_TYPE_LAST + 1] = {
    [SYS_SCREEN_TYPE_CONTAINER] = {.create = plain_create},
    [SYS_SCREEN_TYPE_LABEL]     = {.create = lv_label_create, .set = label_set},
    [SYS_SCREEN_TYPE_BAR]       = {.create = lv_bar_create, .set = bar_set},
    [SYS_SCREEN_TYPE_ARC]       = {.create = arc_create, .set = arc_set},
    [SYS_SCREEN_TYPE_LED]       = {.create = lv_led_create, .set = led_set},
    [SYS_SCREEN_TYPE_CHART]     = {.create = chart_create, .set = chart_set},
};

/* ---- the driver ------------------------------------------------------------------------------------------------ */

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
 * @brief Ties an object to its ID (the callback of its deletion) and its type (its user data).
 * @param obj The object, or NULL when none was made
 * @param type TYPE_SCREEN or sys_screen_type_e
 * @param id The object's ID
 * @return obj
 */
static void *tie(lv_obj_t *obj, uint8_t type, uint8_t id)
{
    if (obj != NULL) {
        lv_obj_set_user_data(obj, (void *)(uintptr_t)type);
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
    return tie(plain_create(NULL), TYPE_SCREEN, id);
}

/**
 * @brief sys_screen_driver_t.widget_create: the LVGL object of a type, by k_widgets.
 * @param type sys_screen_type_e, checked already
 * @param parent The parent's object
 * @param id The widget's ID
 * @return The widget, NULL when none was made
 */
static void *drv_widget_create(uint8_t type, void *parent, uint8_t id)
{
    return tie(k_widgets[type].create((lv_obj_t *)parent), type, id);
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
 * @brief sys_screen_driver_t.set: the property by the object's type (its own, else a shared one); a colour or the font
 * is a local style of the object (len 0 removes it to restore the engine's default or inherited value); the value is
 * checked already.
 * @param obj The screen or the widget
 * @param prop sys_screen_prop_e
 * @param data The value, little-endian
 * @param len Its bytes (0 resets size, colours or font)
 */
static void drv_set(void *obj, uint8_t prop, const void *data, uint32_t len)
{
    lv_obj_t *o = (lv_obj_t *)obj;
    const widget_t *w = &k_widgets[(uintptr_t)lv_obj_get_user_data(o)];
    if (w->set == NULL || !w->set(o, prop, data, len)) {
        shared_set(o, prop, data, len);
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
