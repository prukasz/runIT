/**
 * @file
 * @brief sys_screen: the static table of objects (parallel arrays per ID: the engine's object and its type), the checks
 *        of new, add, remove, set and show, and the engine's call back when an object goes. Everything runs under the
 *        render lock; the engine is reached only through sys_screen_driver.
 */
#include <stdbool.h>

#include "sdkconfig.h"
#include "sys_event.h"
#include "sys_render.h"
#include "sys_screen.h"
#include "sys_screen_interface.h"

ERR_MODULE_DEFINE(MODULE_ID_SCREEN, ERR_SYS_SCREEN_MAP)

/** @brief The size of the table: IDs are 1 .. OBJECTS_MAX */
#define OBJECTS_MAX ((uint8_t)CONFIG_SYS_SCREEN_OBJECTS_MAX)

/** @brief The most screens at once */
#define SCREENS_MAX ((uint8_t)CONFIG_SYS_SCREEN_SCREENS_MAX)

/** @brief The longest text, bytes without the NUL */
#define TEXT_MAX ((uint32_t)CONFIG_SYS_SCREEN_TEXT_MAX)

/** @brief A screen's type in the table: 0, below every sys_screen_type_e */
#define SCREEN 0u

/** @brief The bit of a type in a property's set of types (a slot's type: SCREEN for a screen) */
#define TYPE_BIT(type) (1u << (type))

/** @brief Every widget type: the bits 1 .. SYS_SCREEN_TYPE_LAST */
#define WIDGETS (TYPE_BIT(SYS_SCREEN_TYPE_LAST + 1u) - TYPE_BIT(1u))

/** @brief A screen */
#define SCREEN_BIT TYPE_BIT(SCREEN)

/** @brief What holds a text, or passes its colour and font on to what is inside it */
#define TEXTS (SCREEN_BIT | TYPE_BIT(SYS_SCREEN_TYPE_CONTAINER) | TYPE_BIT(SYS_SCREEN_TYPE_LABEL))

/** @brief What shows a value: a bar, an arc, a LED, a chart */
#define VALUES                                                                                         (TYPE_BIT(SYS_SCREEN_TYPE_BAR) | TYPE_BIT(SYS_SCREEN_TYPE_ARC) | TYPE_BIT(SYS_SCREEN_TYPE_LED) |      TYPE_BIT(SYS_SCREEN_TYPE_CHART))

/** @brief What has a range of its values: a bar, an arc, a chart */
#define RANGES (TYPE_BIT(SYS_SCREEN_TYPE_BAR) | TYPE_BIT(SYS_SCREEN_TYPE_ARC) | TYPE_BIT(SYS_SCREEN_TYPE_CHART))

/** @brief What has a background: everything but a LED, whose light is its own */
#define BACKGROUNDS ((SCREEN_BIT | WIDGETS) & ~TYPE_BIT(SYS_SCREEN_TYPE_LED))

/** @brief What has a border colour: a container, a chart */
#define BORDERS (TYPE_BIT(SYS_SCREEN_TYPE_CONTAINER) | TYPE_BIT(SYS_SCREEN_TYPE_CHART))

/** @brief The largest colour, 0xRRGGBB */
#define COLOR_MAX 0xFFFFFFu

/** @brief The bytes the engine takes from its pool for a chart's point (an i32) */
#define POINT_BYTES 4u

/** @brief What a property takes: its value's size, the types that have it, its reset, its most, its pool */
typedef struct {
    uint8_t len;    /**< The value's bytes; 0: a text, up to TEXT_MAX */
    uint16_t types; /**< TYPE_BIT of every type that has it */
    bool reset;     /**< 0 bytes resets it back to the engine's default (or inherited) */
    uint8_t pool;   /**< The pool's bytes the engine takes per unit of the number (a chart's points) */
    uint32_t max;   /**< The largest value of a number (its len bytes, unsigned); 0: any (the engine clamps) */
} prop_t;

/** @brief The properties, by sys_screen_prop_e: a new one is a row here and a case of the engine's set */
static const prop_t k_props[SYS_SCREEN_PROP_LAST + 1] = {
    [SYS_SCREEN_PROP_POS]             = {.len = 4u, .types = WIDGETS},
    [SYS_SCREEN_PROP_SIZE]            = {.len = 4u, .types = WIDGETS, .reset = true},
    [SYS_SCREEN_PROP_TEXT]            = {.len = 0u, .types = TYPE_BIT(SYS_SCREEN_TYPE_LABEL)},
    [SYS_SCREEN_PROP_VALUE]           = {.len = 4u, .types = VALUES},
    [SYS_SCREEN_PROP_TEXT_COLOR]      = {.len = 4u, .types = TEXTS, .reset = true, .max = COLOR_MAX},
    [SYS_SCREEN_PROP_BG_COLOR]        = {.len = 4u, .types = BACKGROUNDS, .reset = true, .max = COLOR_MAX},
    [SYS_SCREEN_PROP_BORDER_COLOR]    = {.len = 4u, .types = BORDERS, .reset = true, .max = COLOR_MAX},
    [SYS_SCREEN_PROP_INDICATOR_COLOR] = {.len = 4u, .types = VALUES, .reset = true, .max = COLOR_MAX},
    [SYS_SCREEN_PROP_FONT]            = {.len = 1u, .types = TEXTS, .reset = true, .max = SYS_SCREEN_FONT_LAST},
    [SYS_SCREEN_PROP_RANGE]           = {.len = 8u, .types = RANGES},
    [SYS_SCREEN_PROP_POINTS]          = {.len = 2u, .types = TYPE_BIT(SYS_SCREEN_TYPE_CHART), .pool = POINT_BYTES},
};

/** @brief The table (ID n is index n - 1): the engine's object (NULL: free) and its type (SCREEN for a screen) */
static void *s_objs[CONFIG_SYS_SCREEN_OBJECTS_MAX];
static uint8_t s_types[CONFIG_SYS_SCREEN_OBJECTS_MAX];

/** @brief The listener of RENDER_EV_RESET, subscribed by the first object made; 0 until then */
static uint16_t s_reset_sub;

/** @brief Releases the render lock taken by RENDER_GUARD when the guard leaves its scope */
static void render_guard_release(bool *taken)
{
    (void)taken;
    sys_render_unlock();
}

/** @brief Takes the render lock until the end of the scope */
#define RENDER_GUARD()                                                                             \
    sys_render_lock();                                                                             \
    bool render_guard_ __attribute__((cleanup(render_guard_release), unused)) = true

/**
 * @brief An unsigned number of 1 to 4 little-endian bytes.
 * @param data The bytes
 * @param len Their count, 1 .. 4
 * @return The number
 */
static uint32_t le_uint(const uint8_t *data, uint32_t len)
{
    uint32_t value = 0u;
    for (uint32_t i = len; i > 0u; i--) {
        value = (value << 8) | data[i - 1u];
    }
    return value;
}

/**
 * @brief Whether an ID is in the table's range.
 * @param id Any
 * @return true for 1 .. OBJECTS_MAX
 */
static bool id_in_range(uint8_t id)
{
    return id >= 1u && id <= OBJECTS_MAX;
}

/**
 * @brief Whether an ID holds an object.
 * @param id Any
 * @return true when it is in range and its slot is taken
 */
static bool id_used(uint8_t id)
{
    return id_in_range(id) && s_objs[id - 1u] != NULL;
}

/**
 * @brief Whether an ID holds a screen.
 * @param id In range
 * @return true when its slot holds an object of type SCREEN
 */
static bool is_screen(uint8_t id)
{
    return s_objs[id - 1u] != NULL && s_types[id - 1u] == SCREEN;
}

/**
 * @brief The screens in the table.
 * @return Their count
 */
static uint8_t screens(void)
{
    uint8_t n = 0u;
    for (uint8_t id = 1u; id <= OBJECTS_MAX; id++) {
        n += is_screen(id) ? 1u : 0u;
    }
    return n;
}

/**
 * @brief RENDER_EV_RESET, inline under the render lock before the engine goes: removes every screen, so every
 * object, while the engine still has them.
 * @param event Unused
 * @param ctx Unused
 * @return NULL
 */
static err_h on_render_reset(const sys_event_t *event, void *ctx)
{
    (void)event;
    (void)ctx;
    for (uint8_t id = 1u; id <= OBJECTS_MAX; id++) {
        if (is_screen(id)) {
            sys_screen_driver.destroy(s_objs[id - 1u]);
        }
    }
    return NULL;
}

/**
 * @brief What new and add check under the lock before the engine makes anything: a free ID, the reserve of the
 * engine's pool, the listener of the render adapter's reset.
 * @param id In range
 * @return ERR_SCREEN_ID_TAKEN{id}, the errors of sys_render_pool_check and sys_event_subscribe, or NULL
 */
static err_h before_create(uint8_t id)
{
    ERR_CHECK(!id_used(id), ERR_SCREEN_ID_TAKEN, .id = id);
    ERR_TRY(sys_render_pool_check(0u));
    if (s_reset_sub == 0u) {
        ERR_TRY(sys_event_subscribe((sys_event_key_t){.tag = RENDER_EV_RESET}, on_render_reset, NULL,
                                    SYS_EVENT_RUN_INLINE, &s_reset_sub));
    }
    return NULL;
}

err_h sys_screen_new(uint8_t id)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    RENDER_GUARD();
    ERR_TRY(before_create(id));
    ERR_CHECK(screens() < SCREENS_MAX, ERR_SCREEN_SCREENS_FULL, .id = id, .max = SCREENS_MAX);
    void *obj = sys_screen_driver.screen_create(id);
    ERR_CHECK(obj != NULL, ERR_SCREEN_CREATE_FAILED, .id = id);
    s_objs[id - 1u] = obj;
    s_types[id - 1u] = SCREEN;
    return NULL;
}

err_h sys_screen_add(uint8_t id, uint8_t type, uint8_t parent)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    ERR_CHECK(type >= 1u && type <= SYS_SCREEN_TYPE_LAST, ERR_SCREEN_TYPE_UNKNOWN, .id = id, .type = type);
    RENDER_GUARD();
    ERR_CHECK(id_used(parent), ERR_SCREEN_PARENT_MISSING, .id = id, .parent = parent);
    ERR_TRY(before_create(id));
    void *obj = sys_screen_driver.widget_create(type, s_objs[parent - 1u], id);
    ERR_CHECK(obj != NULL, ERR_SCREEN_CREATE_FAILED, .id = id);
    s_objs[id - 1u] = obj;
    s_types[id - 1u] = type;
    return NULL;
}

err_h sys_screen_remove(uint8_t id)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    RENDER_GUARD();
    ERR_CHECK(id_used(id), ERR_SCREEN_NO_OBJECT, .id = id);
    sys_screen_driver.destroy(s_objs[id - 1u]);
    return NULL;
}

err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    ERR_CHECK(data != NULL || len == 0u, ERR_NULL_PTR);
    RENDER_GUARD();
    ERR_CHECK(id_used(id), ERR_SCREEN_NO_OBJECT, .id = id);
    const uint8_t type = s_types[id - 1u];
    ERR_CHECK(prop >= 1u && prop <= SYS_SCREEN_PROP_LAST && (k_props[prop].types & TYPE_BIT(type)) != 0u,
              ERR_SCREEN_PROP_UNKNOWN, .id = id, .type = type, .prop = prop);
    const prop_t *p = &k_props[prop];
    const bool text = p->len == 0u;
    const bool reset = p->reset && len == 0u;
    const uint32_t need = text ? TEXT_MAX : p->len;
    ERR_CHECK(reset || (text ? len <= need : len == need), ERR_SCREEN_PROP_LEN, .id = id, .prop = prop,
              .len = (uint16_t)(len > UINT16_MAX ? UINT16_MAX : len), .need = (uint16_t)need);
    /* a number with a most or a pool is of 1 .. 4 bytes; a text, a range and a reset have neither */
    const uint32_t value = (p->max != 0u || p->pool != 0u) && !reset ? le_uint(data, len) : 0u;
    ERR_CHECK(p->max == 0u || value <= p->max, ERR_SCREEN_PROP_VALUE, .id = id, .prop = prop, .value = value,
              .max = p->max);
    ERR_TRY(sys_render_pool_check(text ? len + 1u : value * p->pool));
    sys_screen_driver.set(s_objs[id - 1u], prop, data, len);
    return NULL;
}

err_h sys_screen_show(uint8_t id)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    RENDER_GUARD();
    ERR_CHECK(id_used(id), ERR_SCREEN_NO_OBJECT, .id = id);
    ERR_CHECK(is_screen(id), ERR_SCREEN_NOT_A_SCREEN, .id = id);
    sys_screen_driver.show(s_objs[id - 1u]);
    return NULL;
}

void sys_screen_engine_deleted(uint8_t id)
{
    if (id_in_range(id)) {
        s_objs[id - 1u] = NULL;
    }
}
