# sys_screen — LVGL screens and widgets made at run time (for agents)

Folder `components/sys/sys_screen/`, layer `sys`, module `MODULE_ID_SCREEN` (`sys_screen_id.h`), its router under the same key. It makes LVGL screens and widgets at run time on the render adapter [`sys_render`](../sys_render/sys_render.h), each under an ID given from above: a slot of one static table. The objects live in the render adapter's pool; the module allocates nothing itself.

## Files

| File | Role |
|---|---|
| `sys_screen.h` | The API, the widget types (`sys_screen_type_e`), the properties (`sys_screen_prop_e`), the args of the ops |
| `sys_screen.c` | The table, the properties' table (`k_props`), the checks of new, add, remove, set and show, the engine's call back; `ERR_MODULE_DEFINE` of the tags |
| `sys_screen_interface.h` | `sys_screen_driver_t`: what the module asks of the engine; `sys_screen_engine_deleted`: what the engine calls back |
| `lvgl_impl/sys_screen_lvgl.c` | `sys_screen_driver` on LVGL 9.3, the only file that includes `lvgl.h`; not tested on the host |
| `router/sys_screen_router.h`, `.c` | `SCREEN_OPERATIONS` under `MODULE_ID_SCREEN`, self-registered |
| `router/contract_screen.json` | The router's descriptor (`templates/contract.schema.json`) |
| `sys_screen_id.h` | `MODULE_ID_SCREEN`: the module of the errors and the router's key |
| `errors/sys_screen_errors.h` | `ERR_SYS_SCREEN_MAP`: the error tags |
| `errors/errors_sys_screen.json` | The tags' user messages |
| `Kconfig` | `CONFIG_SYS_SCREEN_OBJECTS_MAX` (the size of the table), `CONFIG_SYS_SCREEN_SCREENS_MAX` (screens at once), `CONFIG_SYS_SCREEN_TEXT_MAX` (the longest text, bytes) |
| `host/` | Host tests (`test_sys_screen.c`), their config |
| `CMakeLists.txt` | Requires `errors`, `cmd`, `router`, `utils`; privately `sys_event`, `sys_render`, `lvgl`; `WHOLE_ARCHIVE` |
| `AGENTS.md` | Rules for changing this folder |

## Objects, IDs and parents

- An object's ID is a `u8`: 1 up to `CONFIG_SYS_SCREEN_OBJECTS_MAX`, screens and widgets together. `SYS_SCREEN_ID_NONE` (0) is no object.
- A slot holds the engine's object, its type (0 for a screen) and its parent's ID. ID n is slot n - 1: no search.
- At most `CONFIG_SYS_SCREEN_SCREENS_MAX` screens exist at once.
- Every object has exactly one parent: LVGL's objects form a tree. A screen's parent is `SYS_SCREEN_ID_NONE`; a widget's is the ID of a screen or a widget that exists, so a parent is always made before its children and the tree has no cycles. The children are the engine's; the table keeps none.
- A slot is freed only by the engine's call back (`sys_screen_engine_deleted`): LVGL sends `LV_EVENT_DELETE` to an object deleted for any reason (its own removal, its parent's, the engine's reset), so the table never holds an object the engine has deleted.

## Widget types

`sys_screen_type_e` (published to the app as `Widget type`), wire format:

| Type | Is |
|---|---|
| `SYS_SCREEN_TYPE_CONTAINER` | A plain object that holds others |
| `SYS_SCREEN_TYPE_LABEL` | A text |
| `SYS_SCREEN_TYPE_BAR` | A value shown as a filled bar, 0 .. 100 |

## Properties

`sys_screen_prop_e` (published to the app as `Widget property`), wire format. A value is packed, little-endian; its size is checked exactly, a text up to `CONFIG_SYS_SCREEN_TEXT_MAX`.

| Property | Value | Of |
|---|---|---|
| `SYS_SCREEN_PROP_POS` | `i16 x, i16 y` | every widget |
| `SYS_SCREEN_PROP_SIZE` | `i16 w, i16 h` | every widget |
| `SYS_SCREEN_PROP_TEXT` | UTF-8 bytes, no NUL | a label |
| `SYS_SCREEN_PROP_VALUE` | `i32`, the engine clamps it to 0 .. 100 | a bar |

A property is a row of `k_props` in `sys_screen.c` (its size, 0 for a text, and the types that have it) and a case of the engine's `set`. Screens have no property.

## API

```c
MUST_USE err_h sys_screen_new(uint8_t id);                                  // an empty screen
MUST_USE err_h sys_screen_add(uint8_t id, uint8_t type, uint8_t parent);    // a widget in a screen or a widget
MUST_USE err_h sys_screen_remove(uint8_t id);                               // a screen or a widget, with all inside
MUST_USE err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len); // a widget's property
MUST_USE err_h sys_screen_show(uint8_t id);                                 // a screen on the display
```

- Every call takes the render lock (`sys_render_lock`) and calls the engine only under it.
- New and add check the ID's range (and add the type) first, then under the lock: add an existing parent; both a free ID, the reserve of the engine's pool (`sys_render_pool_check(0)`: `ERR_RENDER_NOT_INSTALLED`, `ERR_RENDER_POOL_BELOW_RESERVE`); new the room for a screen; last what the engine made (`ERR_SCREEN_CREATE_FAILED`). A failed call leaves the table and the engine as they were.
- Set checks the ID's range and the data, then under the lock: an object, a property of its type (`ERR_SCREEN_PROP_UNKNOWN`), the value's size (`ERR_SCREEN_PROP_LEN`), the pool's room for the engine's copy of a text (`sys_render_pool_check(len + 1)`); the app and the VM both call it.
- Show checks an object that is a screen (`ERR_SCREEN_NOT_A_SCREEN`).
- The render adapter's reset removes every object: the first object made subscribes an inline listener to `RENDER_EV_RESET`, published under the render lock while the engine still has the objects.

## Router (`MODULE_ID_SCREEN`)

`SCREEN_OPERATIONS` (`router/sys_screen_router.h`), `[key][dir][op][args]`, write only; the op codes are wire format. SET's value is the rest of the frame (`ROUTER_WRITE_TAIL`): no length field.

| Op | Code | Args | Calls |
|---|---|---|---|
| `SCREEN_OP_NEW` | 0x01 | `sys_screen_id_t {u8 id}` | `sys_screen_new` |
| `SCREEN_OP_ADD` | 0x02 | `sys_screen_add_t {u8 id, u8 type, u8 parent}` | `sys_screen_add` |
| `SCREEN_OP_REMOVE` | 0x03 | `sys_screen_id_t {u8 id}` | `sys_screen_remove` |
| `SCREEN_OP_SET` | 0x04 | `sys_screen_set_t {u8 id, u8 prop}`, then the value | `sys_screen_set` |
| `SCREEN_OP_SHOW` | 0x05 | `sys_screen_id_t {u8 id}` | `sys_screen_show` |

## The engine (`sys_screen_interface.h`)

| Member | Does |
|---|---|
| `screen_create(id)` | Makes an empty screen and ties `id` to it; NULL when none was made |
| `widget_create(type, parent, id)` | Makes a widget of `type` in `parent` and ties `id` to it; NULL when none was made |
| `destroy(obj)` | Deletes `obj` and every object inside it, each with its `sys_screen_engine_deleted` |
| `set(obj, prop, data, len)` | Sets a property, checked already |
| `show(obj)` | Shows a screen |

On LVGL a screen is `lv_obj_create(NULL)`, a container `lv_obj_create(parent)`, a label `lv_label_create(parent)`, a bar `lv_bar_create(parent)`; POS is `lv_obj_set_pos`, SIZE `lv_obj_set_size`, TEXT `lv_label_set_text` (it copies the text, given with its NUL from a static buffer), VALUE `lv_bar_set_value` without animation; show is `lv_screen_load`. Each object gets a callback on `LV_EVENT_DELETE` with its ID as the user data, which calls `sys_screen_engine_deleted`.

## Errors

| Tag | Data | When |
|---|---|---|
| `ERR_SCREEN_ID_OUT_OF_RANGE` | `id`, `max` | an ID outside 1 .. `max`, the size of the table |
| `ERR_SCREEN_ID_TAKEN` | `id` | new or add on an ID that holds an object |
| `ERR_SCREEN_NO_OBJECT` | `id` | remove, set or show of an ID that holds no object |
| `ERR_SCREEN_TYPE_UNKNOWN` | `id`, `type` | a widget's type that is not a `sys_screen_type_e` |
| `ERR_SCREEN_PARENT_MISSING` | `id`, `parent` | the parent's ID holds no object (itself, 0, one out of range) |
| `ERR_SCREEN_SCREENS_FULL` | `id`, `max` | new while `max` screens exist |
| `ERR_SCREEN_CREATE_FAILED` | `id` | the engine made no object |
| `ERR_SCREEN_PROP_UNKNOWN` | `id`, `type`, `prop` | a property its type does not have |
| `ERR_SCREEN_PROP_LEN` | `id`, `prop`, `len`, `need` | a value not of the property's size, a text longer than `need` |
| `ERR_SCREEN_NOT_A_SCREEN` | `id` | show of a widget |

## Tests

Host tests in `host/` (`python test_host/run.py sys_screen` from `runit-esp/`, `HOST_TESTS.MD`): the real `sys_screen.c`, `sys_event` and `errors`; the render adapter's lock and pool check and the engine are the test's (a fake engine keeps a tree and deletes a subtree as LVGL does). `test_sys_screen.c`: new and add make a tree in the engine with the IDs; the IDs' range; only a widget type; a taken ID; a missing parent (itself, 0, out of range); at most `CONFIG_SYS_SCREEN_SCREENS_MAX` screens, room again after a remove; a pool below its reserve and an engine that makes nothing leave the table as it was; every ID 1 .. max; remove of a widget and of a screen with all inside, the ID taken again; an object the engine deletes by itself; the render adapter's reset; set gives the engine the value, a text up to its most with the pool asked for its copy, a fixed value exactly its size, only a property of the widget's type, no object, no data; show of a screen only; every engine call under the render lock.

Not covered on the host: `lvgl_impl` (the LVGL objects and their callback) and the router (no logic of its own).
