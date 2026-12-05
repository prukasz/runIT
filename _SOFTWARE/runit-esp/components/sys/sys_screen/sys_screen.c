/**
 * @file
 * @brief sys_screen: the static table of objects (a slot per ID: the engine's object, its type, its parent), the checks
 *        of new, add and remove, and the engine's call back when an object goes. Everything runs under the render
 *        lock; the engine is reached only through sys_screen_driver.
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

void sys_screen_engine_deleted(uint8_t id)
{
    if (id_used(id)) {
        if (slot(id)->parent == SYS_SCREEN_ID_NONE) {
            s_screens--;
        }
        *slot(id) = (slot_t){0};
    }
}
