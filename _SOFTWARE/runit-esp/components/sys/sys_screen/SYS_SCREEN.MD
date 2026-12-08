# sys_screen — LVGL screens and widgets made at run time (for agents)

Folder `components/sys/sys_screen/`, layer `sys`, module `MODULE_ID_SCREEN` (`sys_screen_id.h`), its router under the same key. It makes LVGL screens and widgets at run time on the render adapter [`sys_render`](../sys_render/sys_render.h), each under an ID given from above: a slot of one static table. The objects live in the render adapter's pool; the module allocates nothing itself.

## Files

| File | Role |
|---|---|
| `sys_screen.h` | The API, the widget types (`sys_screen_type_e`), the properties (`sys_screen_prop_e`), the args of the ops |
| `sys_screen.c` | The table, the screen shown, the checks of new, add, remove, set and show, the engine's call back; `ERR_MODULE_DEFINE` of the tags |
| `sys_screen_props.c/.h` | Each type's properties (`sys_screen_type_props`) and the properties' table (`sys_screen_props`), and `sys_screen_prop_size`; private to the module, built into vm_screen_adapter's host tests too |
| `sys_screen_interface.h` | `sys_screen_driver_t`: what the module asks of the engine; `sys_screen_engine_deleted`: what the engine calls back |
| `lvgl_impl/sys_screen_lvgl.c` | `sys_screen_driver` on LVGL 9.3, the only file that includes `lvgl.h`; not tested on the host |
| `router/sys_screen_router.h`, `.c` | `SCREEN_OPERATIONS` under `MODULE_ID_SCREEN`, self-registered |
| `router/contract_screen.json` | The router's descriptor (`templates/contract.schema.json`) |
| `sys_screen_id.h` | `MODULE_ID_SCREEN`: the module of the errors and the router's key |
| `errors/sys_screen_errors.h` | `ERR_SYS_SCREEN_MAP`: the error tags |
| `errors/errors_sys_screen.json` | The tags' user messages |
| `Kconfig.runit` | `CONFIG_SYS_SCREEN_OBJECTS_MAX` (the size of the table: screens and widgets), `CONFIG_SYS_SCREEN_TEXT_MAX` (the longest text, bytes) |
| `host/` | Host tests (`test_sys_screen.c`), their config |
| `CMakeLists.txt` | Requires `errors`, `cmd`, `router`, `utils`; privately `sys_event`, `sys_render`, `lvgl`; `WHOLE_ARCHIVE` |
| `AGENTS.md` | Rules for changing this folder |

## Objects, IDs and parents

- An object's ID is a `u8`: 1 up to `CONFIG_SYS_SCREEN_OBJECTS_MAX`, screens and widgets together. `SYS_SCREEN_ID_NONE` (0) is no object.
- Parallel static tables (`s_objs`, `s_types`) hold the engine's object and its type (`SYS_SCREEN_TYPE_SCREEN` for a screen). ID n is index n - 1: no search and no struct padding.
- `s_shown` is the screen on the display: the last one SHOW loaded, `SYS_SCREEN_ID_NONE` before the first and after the engine deletes it (removed, or the render adapter's reset: LVGL loads the display's own blank screen back first).
- Screens and widgets share the table: there is no count of screens of its own; what an object takes is the pool's to say (`sys_render_pool_check`).
- Every object has exactly one parent: LVGL's objects form a tree. A screen has no parent; a widget's parent is the ID of a screen or a widget that exists, so a parent is always made before its children and the tree has no cycles. The children are the engine's; the table keeps none.
- A slot is freed only by the engine's call back (`sys_screen_engine_deleted`): LVGL sends `LV_EVENT_DELETE` to an object deleted for any reason (its own removal, its parent's, the engine's reset), so the table never holds an object the engine has deleted.

## Widget types

`sys_screen_type_e` (published to the app as `Widget type`), wire format:

| Type | Is |
|---|---|
| `SYS_SCREEN_TYPE_SCREEN` | A screen: a top object with no parent, shown by SHOW |
| `SYS_SCREEN_TYPE_CONTAINER` | A plain object that holds others |
| `SYS_SCREEN_TYPE_LABEL` | A text |
| `SYS_SCREEN_TYPE_BAR` | A value in its range shown as a filled bar |
| `SYS_SCREEN_TYPE_ARC` | A value in its range shown as a filled arc, a gauge (no knob, not clickable) |
| `SYS_SCREEN_TYPE_LED` | A light of a colour and a brightness |
| `SYS_SCREEN_TYPE_CHART` | The last values as a line, each value the next point (one series) |

## Properties

`sys_screen_prop_e` (published to the app as `Widget property`), wire format. A value is packed, little-endian; its size is checked exactly (0 bytes resets width, height, colours or font back to the engine's default or inherited value), a text up to `CONFIG_SYS_SCREEN_TEXT_MAX`; a number with a most (a colour, a font) is checked against it.

| Property | Value | Of |
|---|---|---|
| `SYS_SCREEN_PROP_X` | `i16 x` | every widget |
| `SYS_SCREEN_PROP_Y` | `i16 y` | every widget |
| `SYS_SCREEN_PROP_WIDTH` | `i16 w` (or empty to reset) | every widget |
| `SYS_SCREEN_PROP_HEIGHT` | `i16 h` (or empty to reset) | every widget |
| `SYS_SCREEN_PROP_TEXT` | UTF-8 bytes, no NUL | a label |
| `SYS_SCREEN_PROP_VALUE` | `i32`: in the range (the engine clamps); a LED's brightness 0 .. 255 (clamped, LVGL's dimmest its least); a chart's next point | a bar, an arc, a LED, a chart |
| `SYS_SCREEN_PROP_TEXT_COLOR` | `u32` 0xRRGGBB (or empty to reset), inherited by what is inside | a screen, a container, a label |
| `SYS_SCREEN_PROP_BG_COLOR` | `u32` 0xRRGGBB (or empty to reset), opaque | a screen, a container, a label, a chart, a bar's and an arc's track |
| `SYS_SCREEN_PROP_BORDER_COLOR` | `u32` 0xRRGGBB (or empty to reset) | a container, a chart |
| `SYS_SCREEN_PROP_INDICATOR_COLOR` | `u32` 0xRRGGBB (or empty to reset): a bar's and an arc's filled part, a LED's light, a chart's line | a bar, an arc, a LED, a chart |
| `SYS_SCREEN_PROP_FONT` | `u8` `sys_screen_font_e` (or empty to reset), inherited by what is inside | a screen, a container, a label |
| `SYS_SCREEN_PROP_RANGE` | `i32 min, i32 max`; 0 .. 100 until set | a bar's and an arc's value, a chart's height |
| `SYS_SCREEN_PROP_POINTS` | `u16`, the points a chart shows (0 is 1); 10 until set; each takes 4 bytes of the pool (`sys_render_pool_check`) | a chart |
| `SYS_SCREEN_PROP_RADIUS` | `i16` px of the corners (or empty to reset), at most `SYS_SCREEN_RADIUS_ROUND`: fully round, a circle when the width and the height are equal | a container |
| `SYS_SCREEN_PROP_BORDER_WIDTH` | `i16` px (or empty to reset), not negative | a container |

`sys_screen_font_e` (published as `Font`): `SYS_SCREEN_FONT_12`, `_14` (the theme's), `_16`, `_24`, the Montserrat sizes `lv_conf.h` builds in (`LV_FONT_MONTSERRAT_<n>`); a new font is a member here, a line of `lv_conf.h` and an entry of the engine's `k_fonts`.

What a type has is its row of `sys_screen_type_props` in `sys_screen_props.c` its properties' bits. A property is a row of `sys_screen_props` (its byte size, 0 for a text; `reset` when 0 bytes clears it; the largest number it takes, 0 for any; the pool's bytes per unit of its number), its bit in the rows of the types that have it and a case of the engine's `set`.

## API

```c
MUST_USE err_h sys_screen_add(uint8_t id, uint8_t type, uint8_t parent);    // a screen (no parent), a widget in one
MUST_USE err_h sys_screen_remove(uint8_t id);                               // a screen or a widget, with all inside
MUST_USE err_h sys_screen_set(uint8_t id, uint8_t prop, const void *data, uint32_t len); // an object's property
MUST_USE err_h sys_screen_show(uint8_t id);                                 // a screen on the display
MUST_USE err_h sys_screen_shown(sys_screen_id_t *out);                      // the screen on the display, SYS_SCREEN_ID_NONE for none
bool sys_screen_prop_size(uint8_t prop, uint8_t *out);                      // how many bytes a property's value takes (0: text)
```

- Every call takes the render lock (`sys_render_lock`) and calls the engine only under it.
- Add makes a screen (`SYS_SCREEN_TYPE_SCREEN`, its parent `SYS_SCREEN_ID_NONE`) or a widget (its parent an object that exists): one call and one engine `create` for both. It checks the ID's range and the type first, then under the lock: the parent (`ERR_SCREEN_PARENT`: a widget's holds no object, a screen's is not none), a free ID, the reserve of the engine's pool (`sys_render_pool_check(0)`: `ERR_RENDER_NOT_INSTALLED`, `ERR_RENDER_POOL_BELOW_RESERVE`); last what the engine made (`ERR_SCREEN_CREATE_FAILED`). A failed call leaves the table and the engine as they were.
- Set checks the ID's range and the data, then under the lock: an object, a property of its type (`ERR_SCREEN_PROP_UNKNOWN`), the value's size (`ERR_SCREEN_PROP_LEN`), a number's most (`ERR_SCREEN_PROP_VALUE`), the pool's room for the engine's copy of a text (`sys_render_pool_check(len + 1)`); both the app and the program call it through the router: the program's values come as SET commands from `vm_screen_adapter` (`../../vm/vm_screen_adapter/VM_SCREEN_ADAPTER.MD`), which alone knows both, of this board or of another board's program.
- Show checks an object that is a screen (`ERR_SCREEN_NOT_A_SCREEN`) and remembers it as the one shown.
- Shown answers the screen on the display under the render lock (`ERR_NULL_PTR` without `out`): what the app watches on change to draw the display's twin (the Screens view's mirror).
- `sys_screen_prop_size` is the byte size of any property's value (0 for a text, 1/2/4 for a single number, 8 for `RANGE`), false for no `sys_screen_prop_e`: what a module that packs a value asks (vm_screen_adapter); no lock, the table is constant.
- The render adapter's reset removes every object: a constructor (before `app_main`) subscribes an inline listener to `RENDER_EV_RESET`, published under the render lock while the engine still has the objects.

## Router (`MODULE_ID_SCREEN`)

`SCREEN_OPERATIONS` (`router/sys_screen_router.h`), `[key][dir][op][args]`, writes and one read; the op codes are wire format. SET's value is the rest of the frame (`ROUTER_WRITE_TAIL`): no length field.

| Op | Code | Args | Calls |
|---|---|---|---|
| `SCREEN_OP_ADD` | 0x02 | `sys_screen_add_t {u8 id, u8 type, u8 parent}` | `sys_screen_add` |
| `SCREEN_OP_REMOVE` | 0x03 | `sys_screen_id_t {u8 id}` | `sys_screen_remove` |
| `SCREEN_OP_SET` | 0x04 | `sys_screen_set_t {u8 id, u8 prop}`, then the value | `sys_screen_set` |
| `SCREEN_OP_SHOW` | 0x05 | `sys_screen_id_t {u8 id}` | `sys_screen_show` |
| `SCREEN_OP_SHOWN` | 0x06 | read; answers `sys_screen_id_t {u8 id}`, 0 for none | `sys_screen_shown` |

The app's Screens view (`runit-app/src/app/screens/`) watches SHOWN (a watch `ON_CHANGE`, SYS_WATCH.MD) while it mirrors the display, sends the writes live and writes them as the stored record `SYS_ACTIONS_ID_SCREENS` (SYS_ACTIONS.MD), run at start after the render adapter's RESET, INSTALL and START.

## The engine (`sys_screen_interface.h`)

| Member | Does |
|---|---|
| `create(type, parent, id)` | Makes an object of `type`: an empty screen (`parent` NULL) or a widget in `parent`, and ties `id` to it; NULL when none was made |
| `destroy(obj)` | Deletes `obj` and every object inside it, each with its `sys_screen_engine_deleted` |
| `set(obj, type, prop, data, len)` | Sets a property of `obj` of `type` (`sys_screen_type_e`), checked already |
| `show(obj)` | Shows a screen |

On LVGL a screen is `lv_obj_create(NULL)` and a container `lv_obj_create(parent)` (both with `LV_OBJ_FLAG_SCROLLABLE` removed), a label `lv_label_create(parent)`, a bar `lv_bar_create(parent)`, an arc `lv_arc_create(parent)` without its knob and not clickable, a LED `lv_led_create(parent)`, a chart `lv_chart_create(parent)` with one series on its primary Y axis (no series: the chart is deleted, none made); each type, the screen's too, is a row of the engine's table `k_widgets` (`create`, `set`); the properties every object shares are a table of the main part's local styles (`k_shared`: X `LV_STYLE_X`, Y `LV_STYLE_Y`, WIDTH `LV_STYLE_WIDTH`, HEIGHT `LV_STYLE_HEIGHT`, TEXT_COLOR, BG_COLOR, BORDER_COLOR their colour styles, FONT `LV_STYLE_TEXT_FONT`, RADIUS `LV_STYLE_RADIUS`, whose `SYS_SCREEN_RADIUS_ROUND` is `LV_RADIUS_CIRCLE`, BORDER_WIDTH `LV_STYLE_BORDER_WIDTH`), TEXT `lv_label_set_text_fmt` with `%.*s` (an empty one `lv_label_set_text` of `""`; skipped when unchanged), VALUE `lv_bar_set_value` without animation, `lv_arc_set_value`, `lv_led_set_brightness`, `lv_chart_set_next_value`, RANGE `lv_bar_set_range` / `lv_arc_set_range` / the chart's Y axis range, POINTS `lv_chart_set_point_count`, INDICATOR_COLOR the bar's indicator background, the arc's indicator arc, `lv_led_set_color`, the series' colour (empty: the theme's primary for a LED and a chart), an arc's BG_COLOR its track's arc; a local style is set only when it differs and 0 bytes remove it (a background colour also sets `LV_STYLE_BG_OPA` to cover, and its reset removes it); show is `lv_screen_load` (remembering the display's initial blank screen so deleting the active screen loads it back first). Each object gets a callback on `LV_EVENT_DELETE` with its ID as the user data, which calls `sys_screen_engine_deleted`.

## Errors

| Tag | Data | When |
|---|---|---|
| `ERR_SCREEN_ID_OUT_OF_RANGE` | `id`, `max` | an ID outside 1 .. `max`, the size of the table |
| `ERR_SCREEN_ID_TAKEN` | `id` | add on an ID that holds an object |
| `ERR_SCREEN_NO_OBJECT` | `id` | remove, set or show of an ID that holds no object |
| `ERR_SCREEN_TYPE_UNKNOWN` | `id`, `type` | a type that is not a `sys_screen_type_e` |
| `ERR_SCREEN_PARENT` | `id`, `parent` | a widget's parent holds no object (itself, 0, one out of range); a screen's is not `SYS_SCREEN_ID_NONE` |
| `ERR_SCREEN_CREATE_FAILED` | `id` | the engine made no object |
| `ERR_SCREEN_PROP_UNKNOWN` | `id`, `type`, `prop` | a property its type does not have |
| `ERR_SCREEN_PROP_LEN` | `id`, `prop`, `len`, `need` | a value not of the property's size, a text longer than `need` |
| `ERR_SCREEN_NOT_A_SCREEN` | `id` | show of a widget |
| `ERR_SCREEN_PROP_VALUE` | `id`, `prop`, `value`, `max` | a colour past 0xFFFFFF, a font past `SYS_SCREEN_FONT_LAST` |

## Tests

Host tests in `host/` (`python test_host/run.py sys_screen` from `runit-esp/`, `HOST_TESTS.MD`): the real `sys_screen.c`, `sys_event` and `errors`; the render adapter's lock and pool check and the engine are the test's (a fake engine keeps a tree and deletes a subtree as LVGL does). `test_sys_screen.c`: add makes a tree in the engine with the IDs, a screen with no parent; the IDs' range; only a type; a taken ID; a widget's missing parent (itself, 0, out of range), a screen's parent refused; a pool below its reserve and an engine that makes nothing leave the table as it was; every ID 1 .. max; remove of a widget and of a screen with all inside, the ID taken again; an object the engine deletes by itself; the render adapter's reset; set gives the engine the value, a text up to its most with the pool asked for its copy, a fixed value exactly its size, only a property of the widget's type, the colours and the font on the types that have them (a screen's too), a number past its most, no object, no data; an arc, a LED and a chart with their value in their colour and the properties each has not refused; a range of two `i32` on a bar, an arc and a chart only; a chart's points asking the pool for theirs, only on a chart; show of a screen only; shown: none at first, the last screen shown, kept when a widget is refused or another screen is removed, none after its removal and after the render adapter's reset; every engine call under the render lock.

Not covered on the host: `lvgl_impl` (the LVGL objects and their callback) and the router (no logic of its own).
