# sys_screen — LVGL screens and widgets built from frames (for agents)

Folder `components/sys/sys_screen/`, layer `sys`, module `MODULE_ID_SCREEN` (`sys_screen_id.h`). It will build LVGL screens and their widgets at run time from frames, on the render adapter [`sys_render`](../sys_render/sys_render.h). Each object (a screen or a widget) has an ID, an index into a static table. So far the folder holds the module's number and its errors.

## Files

| File | Role |
|---|---|
| `sys_screen_id.h` | `MODULE_ID_SCREEN`: the module of the errors |
| `errors/sys_screen_errors.h` | `ERR_SYS_SCREEN_MAP`: the error tags |
| `errors/sys_screen_errors.c` | `ERR_MODULE_DEFINE` of the tags (kept by `WHOLE_ARCHIVE`) |
| `errors/errors_sys_screen.json` | The tags' user messages |
| `CMakeLists.txt` | Requires `errors` and `utils`; `WHOLE_ARCHIVE` |
| `AGENTS.md` | Rules for changing this folder |

## Objects, IDs and parents

- An object's ID is a `u8`: 1 up to the size of the table. ID 0 means no object.
- Every object has exactly one parent: LVGL's objects form a tree. A screen's parent is 0; any other object's parent is the ID of an object that already exists, so a parent is always made before its children and the tree has no cycles.

## Errors

| Tag | Data | When |
|---|---|---|
| `ERR_SCREEN_ID_OUT_OF_RANGE` | `id`, `max` | an ID outside 1 .. `max`, the size of the table |
| `ERR_SCREEN_ID_TAKEN` | `id` | create on an ID that holds an object |
| `ERR_SCREEN_NO_OBJECT` | `id` | an ID that holds no object |
| `ERR_SCREEN_TYPE_UNKNOWN` | `id`, `type` | a type the dictionary does not have |
| `ERR_SCREEN_PARENT_MISSING` | `id`, `parent` | the parent's ID holds no object |
| `ERR_SCREEN_BAD_PARENT` | `id`, `type`, `parent` | a screen with a parent, or a widget with none |
