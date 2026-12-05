/* Host tests of sys_screen: the real sys_screen.c, sys_event and errors. The render adapter's lock and pool check and
 * the engine (sys_screen_driver) are the test's: a fake engine keeps a tree of objects and deletes a subtree the way
 * LVGL does, each object with its sys_screen_engine_deleted.
 * Run: python test_host/run.py sys_screen   (test_host/HOST_TESTS.MD) */
#include <stdbool.h>
#include <string.h>

#include "host_assert.h"
#include "host_freertos.h"
#include "sys_event.h"
#include "sys_render.h"
#include "sys_screen.h"
#include "sys_screen_interface.h"
#include "unity.h"

ERR_MODULE_DEFINE(MODULE_ID_RENDER, ERR_SYS_RENDER_MAP)

#define MAX     CONFIG_SYS_SCREEN_OBJECTS_MAX
#define SCREENS CONFIG_SYS_SCREEN_SCREENS_MAX

/* ---- the render adapter: its lock and its pool check ----------------------------------------------------------- */

static int s_lock_depth;
static int s_unlocked_calls; /* calls into the engine or the pool check made without the render lock */
static bool s_pool_full;

void sys_render_lock(void)
{
    s_lock_depth++;
}

void sys_render_unlock(void)
{
    s_lock_depth--;
}

err_h sys_render_pool_check(uint32_t need)
{
    if (s_lock_depth == 0) {
        s_unlocked_calls++;
    }
    ERR_CHECK(!s_pool_full, ERR_RENDER_POOL_BELOW_RESERVE, .free = 0, .need = need, .reserve = 0);
    return NULL;
}

/* ---- the fake engine: a tree of objects ------------------------------------------------------------------------ */

#define FAKE_MAX 512

typedef struct {
    bool alive;
    uint8_t type; /* 0 for a screen */
    uint8_t id;
    int parent;   /* index of the parent, -1 for a screen */
} fake_obj_t;

static fake_obj_t s_objs[FAKE_MAX];
static int s_obj_n;
static bool s_create_fails;

static void *fake_make(uint8_t type, int parent, uint8_t id)
{
    if (s_lock_depth == 0) {
        s_unlocked_calls++;
    }
    if (s_create_fails || s_obj_n == FAKE_MAX) {
        return NULL;
    }
    fake_obj_t *o = &s_objs[s_obj_n++];
    *o = (fake_obj_t){.alive = true, .type = type, .id = id, .parent = parent};
    return o;
}

static void *fake_screen_create(uint8_t id)
{
    return fake_make(0, -1, id);
}

static void *fake_widget_create(uint8_t type, void *parent, uint8_t id)
{
    return fake_make(type, (int)((fake_obj_t *)parent - s_objs), id);
}

/* As LVGL: the object's delete event first, then its children's */
static void fake_destroy(void *obj)
{
    if (s_lock_depth == 0) {
        s_unlocked_calls++;
    }
    fake_obj_t *o = obj;
    o->alive = false;
    sys_screen_engine_deleted(o->id);
    for (int i = 0; i < s_obj_n; i++) {
        if (s_objs[i].alive && s_objs[i].parent == (int)(o - s_objs)) {
            fake_destroy(&s_objs[i]);
        }
    }
}

const sys_screen_driver_t sys_screen_driver = {
    .screen_create = fake_screen_create,
    .widget_create = fake_widget_create,
    .destroy = fake_destroy,
};

static int alive_objects(void)
{
    int n = 0;
    for (int i = 0; i < s_obj_n; i++) {
        n += s_objs[i].alive ? 1 : 0;
    }
    return n;
}

/* The render adapter's reset, as sys_render_reset publishes it: inline, under the render lock */
static void render_reset(void)
{
    sys_render_lock();
    TEST_ASSERT_NULL(SYS_EVENT_PUBLISH(RENDER_EV_RESET, 0, 0));
    sys_render_unlock();
}

/* Screen 1 with container 2, container 3 in it and label 4 in that */
static void make_tree(void)
{
    TEST_ASSERT_NULL(sys_screen_new(1));
    TEST_ASSERT_NULL(sys_screen_add(2, SYS_SCREEN_TYPE_CONTAINER, 1));
    TEST_ASSERT_NULL(sys_screen_add(3, SYS_SCREEN_TYPE_CONTAINER, 2));
    TEST_ASSERT_NULL(sys_screen_add(4, SYS_SCREEN_TYPE_LABEL, 3));
}

void setUp(void)
{
    s_lock_depth = 0;
    render_reset(); /* what a test left goes: its objects through the fake engine */
    memset(s_objs, 0, sizeof(s_objs));
    s_obj_n = 0;
    s_create_fails = false;
    s_pool_full = false;
    s_unlocked_calls = 0;
}

void tearDown(void)
{
    host_idle();
    TEST_ASSERT_EQUAL_INT(0, s_lock_depth);
    TEST_ASSERT_EQUAL_INT(0, s_unlocked_calls);
}

/* ---- new and add ----------------------------------------------------------------------------------------------- */

static void test_new_and_add_make_a_tree_in_the_engine(void)
{
    make_tree();
    TEST_ASSERT_EQUAL_INT(4, alive_objects());
    TEST_ASSERT_EQUAL_INT(-1, s_objs[0].parent); /* the screen has no parent */
    TEST_ASSERT_EQUAL_INT(2, s_objs[3].parent);  /* the label is in container 3 */
    TEST_ASSERT_EQUAL_UINT8(SYS_SCREEN_TYPE_LABEL, s_objs[3].type);
    TEST_ASSERT_EQUAL_UINT8(4, s_objs[3].id);    /* the engine got the ID */
}

static void test_ids_are_1_to_max(void)
{
    err_h e = sys_screen_new(0);
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_ID_OUT_OF_RANGE, e);
    TEST_ASSERT_EQUAL_UINT8(0, ERR_DATA(e, ERR_SCREEN_ID_OUT_OF_RANGE)->id);
    TEST_ASSERT_EQUAL_UINT8(MAX, ERR_DATA(e, ERR_SCREEN_ID_OUT_OF_RANGE)->max);
    err_free(e);
    e = sys_screen_new(MAX + 1);
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_ID_OUT_OF_RANGE, e);
    err_free(e);
    TEST_ASSERT_NULL(sys_screen_new(MAX));
    e = sys_screen_add(0, SYS_SCREEN_TYPE_LABEL, MAX);
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_ID_OUT_OF_RANGE, e);
    err_free(e);
    e = sys_screen_remove(MAX + 1);
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_ID_OUT_OF_RANGE, e);
    err_free(e);
    TEST_ASSERT_EQUAL_INT(1, alive_objects());
}

static void test_add_takes_only_a_widget_type(void)
{
    TEST_ASSERT_NULL(sys_screen_new(1));
    const uint8_t bad[] = {0x00, SYS_SCREEN_TYPE_LAST + 1, 0xFF};
    for (unsigned i = 0; i < ARRAY_LEN(bad); i++) {
        err_h e = sys_screen_add(2, bad[i], 1);
        TEST_ASSERT_ERR_TAG(ERR_SCREEN_TYPE_UNKNOWN, e);
        TEST_ASSERT_EQUAL_UINT8(bad[i], ERR_DATA(e, ERR_SCREEN_TYPE_UNKNOWN)->type);
        err_free(e);
    }
    TEST_ASSERT_EQUAL_INT(1, s_obj_n);
}

static void test_a_taken_id_is_refused(void)
{
    TEST_ASSERT_NULL(sys_screen_new(1));
    TEST_ASSERT_NULL(sys_screen_add(2, SYS_SCREEN_TYPE_LABEL, 1));
    err_h e = sys_screen_new(2);
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_ID_TAKEN, e);
    TEST_ASSERT_EQUAL_UINT8(2, ERR_DATA(e, ERR_SCREEN_ID_TAKEN)->id);
    err_free(e);
    e = sys_screen_add(1, SYS_SCREEN_TYPE_LABEL, 1);
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_ID_TAKEN, e);
    err_free(e);
    TEST_ASSERT_EQUAL_INT(2, s_obj_n);
}

static void test_the_parent_exists_first_so_no_object_is_its_own(void)
{
    TEST_ASSERT_NULL(sys_screen_new(1));
    const uint8_t bad[] = {9, 2 /* itself */, SYS_SCREEN_ID_NONE, MAX + 1};
    for (unsigned i = 0; i < ARRAY_LEN(bad); i++) {
        err_h e = sys_screen_add(2, SYS_SCREEN_TYPE_LABEL, bad[i]);
        TEST_ASSERT_ERR_TAG(ERR_SCREEN_PARENT_MISSING, e);
        TEST_ASSERT_EQUAL_UINT8(bad[i], ERR_DATA(e, ERR_SCREEN_PARENT_MISSING)->parent);
        err_free(e);
    }
    TEST_ASSERT_EQUAL_INT(1, s_obj_n);
}

static void test_at_most_screens_max_screens(void)
{
    for (unsigned id = 1; id <= SCREENS; id++) {
        TEST_ASSERT_NULL(sys_screen_new((uint8_t)id));
        TEST_ASSERT_NULL(sys_screen_add((uint8_t)(id + 10), SYS_SCREEN_TYPE_LABEL, (uint8_t)id)); /* not a screen */
    }
    err_h e = sys_screen_new(SCREENS + 1);
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_SCREENS_FULL, e);
    TEST_ASSERT_EQUAL_UINT8(SCREENS, ERR_DATA(e, ERR_SCREEN_SCREENS_FULL)->max);
    err_free(e);
    TEST_ASSERT_NULL(sys_screen_remove(1));
    TEST_ASSERT_NULL(sys_screen_new(SCREENS + 1)); /* a removed screen leaves room */
}

static void test_a_pool_below_its_reserve_makes_nothing(void)
{
    s_pool_full = true;
    err_h e = sys_screen_new(1);
    TEST_ASSERT_ERR_TAG(ERR_RENDER_POOL_BELOW_RESERVE, e);
    err_free(e);
    s_pool_full = false;
    TEST_ASSERT_NULL(sys_screen_new(1));
    s_pool_full = true;
    e = sys_screen_add(2, SYS_SCREEN_TYPE_LABEL, 1);
    TEST_ASSERT_ERR_TAG(ERR_RENDER_POOL_BELOW_RESERVE, e);
    err_free(e);
    TEST_ASSERT_EQUAL_INT(1, s_obj_n);
}

static void test_an_engine_that_makes_nothing_leaves_the_table_as_it_was(void)
{
    s_create_fails = true;
    for (unsigned id = 1; id <= SCREENS; id++) {
        err_h e = sys_screen_new((uint8_t)id);
        TEST_ASSERT_ERR_TAG(ERR_SCREEN_CREATE_FAILED, e);
        TEST_ASSERT_EQUAL_UINT8(id, ERR_DATA(e, ERR_SCREEN_CREATE_FAILED)->id);
        err_free(e);
    }
    s_create_fails = false;
    for (unsigned id = 1; id <= SCREENS; id++) { /* no failed new took a screen's room */
        TEST_ASSERT_NULL(sys_screen_new((uint8_t)id));
    }
    s_create_fails = true;
    err_h e = sys_screen_add(10, SYS_SCREEN_TYPE_LABEL, 1);
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_CREATE_FAILED, e);
    err_free(e);
    s_create_fails = false;
    TEST_ASSERT_NULL(sys_screen_add(10, SYS_SCREEN_TYPE_LABEL, 1));
}

static void test_every_id_from_1_to_max_holds_an_object(void)
{
    TEST_ASSERT_NULL(sys_screen_new(1));
    for (unsigned id = 2; id <= MAX; id++) {
        TEST_ASSERT_NULL(sys_screen_add((uint8_t)id, SYS_SCREEN_TYPE_LABEL, 1));
    }
    TEST_ASSERT_EQUAL_INT(MAX, alive_objects());
}

/* ---- remove ---------------------------------------------------------------------------------------------------- */

static void test_remove_of_a_widget_takes_everything_inside_it(void)
{
    make_tree();
    TEST_ASSERT_NULL(sys_screen_remove(2)); /* container 2: container 3 and label 4 go with it */
    TEST_ASSERT_EQUAL_INT(1, alive_objects());
    TEST_ASSERT_NULL(sys_screen_add(4, SYS_SCREEN_TYPE_LABEL, 1)); /* a freed ID is taken again */
    err_h e = sys_screen_add(5, SYS_SCREEN_TYPE_LABEL, 3);         /* a removed parent is gone */
    TEST_ASSERT_ERR_TAG(ERR_SCREEN_PARENT_MISSING, e);
    err_free(e);
}

static void test_remove_of_a_screen_takes_all_of_it(void)
{
    make_tree();
    TEST_ASSERT_NULL(sys_screen_new(10));
    TEST_ASSERT_NULL(sys_screen_remove(1));
    TEST_ASSERT_EQUAL_INT(1, alive_objects()); /* screen 10 stays */
    for (uint8_t id = 1; id <= 4; id++) {
        err_h e = sys_screen_remove(id);
        TEST_ASSERT_ERR_TAG(ERR_SCREEN_NO_OBJECT, e);
        TEST_ASSERT_EQUAL_UINT8(id, ERR_DATA(e, ERR_SCREEN_NO_OBJECT)->id);
        err_free(e);
    }
}

static void test_an_object_the_engine_deletes_by_itself_frees_its_id(void)
{
    make_tree();
    s_objs[3].alive = false;
    sys_screen_engine_deleted(4); /* the label, deleted inside the engine */
    sys_screen_engine_deleted(4); /* again: no object, ignored */
    sys_screen_engine_deleted(0);
    sys_screen_engine_deleted(MAX + 1);
    TEST_ASSERT_NULL(sys_screen_add(4, SYS_SCREEN_TYPE_LABEL, 1));
    TEST_ASSERT_EQUAL_INT(4, alive_objects());
}

static void test_the_reset_of_the_render_adapter_removes_every_object(void)
{
    make_tree();
    for (unsigned id = 2; id <= SCREENS; id++) {
        TEST_ASSERT_NULL(sys_screen_new((uint8_t)(id + 10)));
    }
    render_reset();
    TEST_ASSERT_EQUAL_INT(0, alive_objects());
    for (unsigned id = 1; id <= SCREENS; id++) { /* every ID and the screens' room free again */
        TEST_ASSERT_NULL(sys_screen_new((uint8_t)id));
    }
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_new_and_add_make_a_tree_in_the_engine);
    RUN_TEST(test_ids_are_1_to_max);
    RUN_TEST(test_add_takes_only_a_widget_type);
    RUN_TEST(test_a_taken_id_is_refused);
    RUN_TEST(test_the_parent_exists_first_so_no_object_is_its_own);
    RUN_TEST(test_at_most_screens_max_screens);
    RUN_TEST(test_a_pool_below_its_reserve_makes_nothing);
    RUN_TEST(test_an_engine_that_makes_nothing_leaves_the_table_as_it_was);
    RUN_TEST(test_every_id_from_1_to_max_holds_an_object);
    RUN_TEST(test_remove_of_a_widget_takes_everything_inside_it);
    RUN_TEST(test_remove_of_a_screen_takes_all_of_it);
    RUN_TEST(test_an_object_the_engine_deletes_by_itself_frees_its_id);
    RUN_TEST(test_the_reset_of_the_render_adapter_removes_every_object);
    return UNITY_END();
}
