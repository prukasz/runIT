/**
 * @file
 * @brief sys_screen: the static table of objects (a slot per ID: the engine's object, its type, its parent), the checks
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

/** @brief The bit of a type in a property's set of types (a slot's type: 0 for a screen) */
#define TYPE_BIT(type) (1u << (type))

/** @brief Every widget type */
#define WIDGETS (TYPE_BIT(SYS_SCREEN_TYPE_CONTAINER) | TYPE_BIT(SYS_SCREEN_TYPE_LABEL) | TYPE_BIT(SYS_SCREEN_TYPE_BAR))

/** @brief A screen (its slot's type is 0) */
#define SCREEN_BIT TYPE_BIT(0u)

/** @brief What holds a text, or passes its colour and font on to what is inside it */
#define TEXTS (SCREEN_BIT | TYPE_BIT(SYS_SCREEN_TYPE_CONTAINER) | TYPE_BIT(SYS_SCREEN_TYPE_LABEL))

/** @brief The largest colour, 0xRRGGBB */
#define COLOR_MAX 0xFFFFFFu

/** @brief What a property takes: its value's size, the types that have it, the largest number it takes */
typedef struct {
    uint8_t len;    /**< The value's bytes; 0: a text, up to TEXT_MAX */
    uint32_t types; /**< TYPE_BIT of every type that has it */
    uint32_t max;   /**< The largest value of a number (its len bytes, unsigned); 0: any (the engine clamps) */
} prop_t;

/** @brief The properties, by sys_screen_prop_e: a new one is a row here and a case of the engine's set */
static const prop_t k_props[SYS_SCREEN_PROP_LAST + 1] = {
    [SYS_SCREEN_PROP_POS]             = {.len = 4u, .types = WIDGETS},
    [SYS_SCREEN_PROP_SIZE]            = {.len = 4u, .types = WIDGETS},
    [SYS_SCREEN_PROP_TEXT]            = {.len = 0u, .types = TYPE_BIT(SYS_SCREEN_TYPE_LABEL)},
    [SYS_SCREEN_PROP_VALUE]           = {.len = 4u, .types = TYPE_BIT(SYS_SCREEN_TYPE_BAR)},
    [SYS_SCREEN_PROP_TEXT_COLOR]      = {.len = 4u, .types = TEXTS, .max = COLOR_MAX},
    [SYS_SCREEN_PROP_BG_COLOR]        = {.len = 4u, .types = SCREEN_BIT | WIDGETS, .max = COLOR_MAX},
    [SYS_SCREEN_PROP_BORDER_COLOR]    = {.len = 4u, .types = TYPE_BIT(SYS_SCREEN_TYPE_CONTAINER), .max = COLOR_MAX},
    [SYS_SCREEN_PROP_INDICATOR_COLOR] = {.len = 4u, .types = TYPE_BIT(SYS_SCREEN_TYPE_BAR), .max = COLOR_MAX},
    [SYS_SCREEN_PROP_FONT]            = {.len = 1u, .types = TEXTS, .max = SYS_SCREEN_FONT_LAST},
};

/** @brief One slot of the table: the object under an ID */
typedef struct {
    void *obj;      /**< The engine's object; NULL: the slot is free */
    uint8_t type;   /**< sys_screen_type_e; 0 for a screen */
    uint8_t parent; /**< The parent's ID; SYS_SCREEN_ID_NONE for a screen */
} slot_t;

/** @brief The table: the slot of ID n is s_slots[n - 1] */
static slot_t s_slots[CONFIG_SYS_SCREEN_OBJECTS_MAX];

/** @brief Screens in the table */
static uint8_t s_screens;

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
 * @brief The slot of an ID.
 * @param id 1 .. OBJECTS_MAX
 * @return The slot
 */
static slot_t *slot(uint8_t id)
{
    return &s_slots[id - 1u];
}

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
    return id_in_range(id) && slot(id)->obj != NULL;
}

/**
 * @brief Removes every screen, so every object, while the engine still has them.
 */
static void remove_all(void)
{
    for (uint32_t id = 1u; id <= OBJECTS_MAX; id++) {
        if (id_used((uint8_t)id) && slot((uint8_t)id)->parent == SYS_SCREEN_ID_NONE) {
            sys_screen_driver.destroy(slot((uint8_t)id)->obj);
        }
    }
}

/**
 * @brief RENDER_EV_RESET, inline under the render lock before the engine goes: removes every object.
 * @param event Unused
 * @param ctx Unused
 * @return NULL
 */
static err_h on_render_reset(const sys_event_t *event, void *ctx)
{
    (void)event;
    (void)ctx;
    remove_all();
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
    ERR_CHECK(s_screens < SCREENS_MAX, ERR_SCREEN_SCREENS_FULL, .id = id, .max = SCREENS_MAX);
    void *obj = sys_screen_driver.screen_create(id);
    ERR_CHECK(obj != NULL, ERR_SCREEN_CREATE_FAILED, .id = id);
    *slot(id) = (slot_t){.obj = obj, .type = 0u, .parent = SYS_SCREEN_ID_NONE};
    s_screens++;
    return NULL;
}

err_h sys_screen_add(uint8_t id, uint8_t type, uint8_t parent)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    ERR_CHECK(type >= 1u && type <= SYS_SCREEN_TYPE_LAST, ERR_SCREEN_TYPE_UNKNOWN, .id = id, .type = type);
    RENDER_GUARD();
    ERR_CHECK(id_used(parent), ERR_SCREEN_PARENT_MISSING, .id = id, .parent = parent);
    ERR_TRY(before_create(id));
    void *obj = sys_screen_driver.widget_create(type, slot(parent)->obj, id);
    ERR_CHECK(obj != NULL, ERR_SCREEN_CREATE_FAILED, .id = id);
    *slot(id) = (slot_t){.obj = obj, .type = type, .parent = parent};
    return NULL;
}

err_h sys_screen_remove(uint8_t id)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    RENDER_GUARD();
    ERR_CHECK(id_used(id), ERR_SCREEN_NO_OBJECT, .id = id);
    sys_screen_driver.destroy(slot(id)->obj);
    return NULL;
}

err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    ERR_CHECK(data != NULL || len == 0u, ERR_NULL_PTR);
    RENDER_GUARD();
    ERR_CHECK(id_used(id), ERR_SCREEN_NO_OBJECT, .id = id);
    const uint8_t type = slot(id)->type;
    ERR_CHECK(prop >= 1u && prop <= SYS_SCREEN_PROP_LAST && (k_props[prop].types & TYPE_BIT(type)) != 0u,
              ERR_SCREEN_PROP_UNKNOWN, .id = id, .type = type, .prop = prop);
    const bool text = k_props[prop].len == 0u;
    const uint32_t need = text ? TEXT_MAX : k_props[prop].len;
    ERR_CHECK(text ? len <= need : len == need, ERR_SCREEN_PROP_LEN, .id = id, .prop = prop,
              .len = (uint16_t)(len > UINT16_MAX ? UINT16_MAX : len), .need = (uint16_t)need);
    const uint32_t max = k_props[prop].max;
    const uint32_t value = max != 0u ? le_uint(data, len) : 0u;
    ERR_CHECK(value <= max || max == 0u, ERR_SCREEN_PROP_VALUE, .id = id, .prop = prop, .value = value, .max = max);
    ERR_TRY(sys_render_pool_check(text ? len + 1u : 0u));
    sys_screen_driver.set(slot(id)->obj, prop, data, len);
    return NULL;
}

err_h sys_screen_show(uint8_t id)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = OBJECTS_MAX);
    RENDER_GUARD();
    ERR_CHECK(id_used(id), ERR_SCREEN_NO_OBJECT, .id = id);
    ERR_CHECK(slot(id)->parent == SYS_SCREEN_ID_NONE, ERR_SCREEN_NOT_A_SCREEN, .id = id);
    sys_screen_driver.show(slot(id)->obj);
    return NULL;
}

void sys_screen_engine_deleted(uint8_t id)
{
    if (id_used(id)) {
        if (slot(id)->parent == SYS_SCREEN_ID_NONE) {
            s_screens--;
        }
        *slot(id) = (slot_t){0};
    }
}
