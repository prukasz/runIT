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
#include "sys_screen_props.h"

ERR_MODULE_DEFINE(MODULE_ID_SCREEN, ERR_SYS_SCREEN_MAP)

/** @brief The table (ID n is index n - 1): the engine's object (NULL: free) and its type (SYS_SCREEN_ENGINE_SCREEN for
 *  a screen) */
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
 * @return true for 1 .. CONFIG_SYS_SCREEN_OBJECTS_MAX
 */
static bool id_in_range(uint8_t id)
{
    return id >= 1u && id <= CONFIG_SYS_SCREEN_OBJECTS_MAX;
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
 * @return true when its slot holds an object of type SYS_SCREEN_ENGINE_SCREEN
 */
static bool is_screen(uint8_t id)
{
    return s_objs[id - 1u] != NULL && s_types[id - 1u] == SYS_SCREEN_ENGINE_SCREEN;
}

/**
 * @brief The screens in the table.
 * @return Their count
 */
static uint8_t screens(void)
{
    uint8_t n = 0u;
    for (uint8_t id = 1u; id <= CONFIG_SYS_SCREEN_OBJECTS_MAX; id++) {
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
    for (uint8_t id = 1u; id <= CONFIG_SYS_SCREEN_OBJECTS_MAX; id++) {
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
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = CONFIG_SYS_SCREEN_OBJECTS_MAX);
    RENDER_GUARD();
    ERR_TRY(before_create(id));
    ERR_CHECK(screens() < CONFIG_SYS_SCREEN_SCREENS_MAX, ERR_SCREEN_SCREENS_FULL, .id = id,
              .max = CONFIG_SYS_SCREEN_SCREENS_MAX);
    void *obj = sys_screen_driver.screen_create(id);
    ERR_CHECK(obj != NULL, ERR_SCREEN_CREATE_FAILED, .id = id);
    s_objs[id - 1u] = obj;
    s_types[id - 1u] = SYS_SCREEN_ENGINE_SCREEN;
    return NULL;
}

err_h sys_screen_add(uint8_t id, uint8_t type, uint8_t parent)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = CONFIG_SYS_SCREEN_OBJECTS_MAX);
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
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = CONFIG_SYS_SCREEN_OBJECTS_MAX);
    RENDER_GUARD();
    ERR_CHECK(id_used(id), ERR_SCREEN_NO_OBJECT, .id = id);
    sys_screen_driver.destroy(s_objs[id - 1u]);
    return NULL;
}

err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = CONFIG_SYS_SCREEN_OBJECTS_MAX);
    ERR_CHECK(data != NULL || len == 0u, ERR_NULL_PTR);
    RENDER_GUARD();
    ERR_CHECK(id_used(id), ERR_SCREEN_NO_OBJECT, .id = id);
    const uint8_t type = s_types[id - 1u];
    ERR_CHECK(prop >= 1u && prop <= SYS_SCREEN_PROP_LAST && (sys_screen_type_props[type] & (1u << prop)) != 0u,
              ERR_SCREEN_PROP_UNKNOWN, .id = id, .type = type, .prop = prop);
    const sys_screen_prop_def_t *p = &sys_screen_props[prop];
    const bool text = p->size == 0u;
    const bool reset = p->reset && len == 0u;
    const uint32_t need = text ? CONFIG_SYS_SCREEN_TEXT_MAX : p->size;
    ERR_CHECK(reset || (text ? len <= need : len == need), ERR_SCREEN_PROP_LEN, .id = id, .prop = prop,
              .len = (uint16_t)(len > UINT16_MAX ? UINT16_MAX : len), .need = (uint16_t)need);
    /* a number with a most or a pool is of 1 .. 4 bytes; a text, a range and a reset have neither */
    const uint32_t value = (p->max != 0u || p->pool != 0u) && !reset ? le_uint(data, len) : 0u;
    ERR_CHECK(p->max == 0u || value <= p->max, ERR_SCREEN_PROP_VALUE, .id = id, .prop = prop, .value = value,
              .max = p->max);
    ERR_TRY(sys_render_pool_check(text ? len + 1u : value * p->pool));
    sys_screen_driver.set(s_objs[id - 1u], type, prop, data, len);
    return NULL;
}

err_h sys_screen_show(uint8_t id)
{
    ERR_CHECK(id_in_range(id), ERR_SCREEN_ID_OUT_OF_RANGE, .id = id, .max = CONFIG_SYS_SCREEN_OBJECTS_MAX);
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
