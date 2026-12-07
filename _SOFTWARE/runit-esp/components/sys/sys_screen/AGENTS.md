# sys_screen

Spec: `SYS_SCREEN.MD` (this folder).

- Every change in this folder updates this file and `SYS_SCREEN.MD` if needed; a change of an op or its args also `router/contract_screen.json` (then `sh templates/sync.sh` and `python tools/gen_api_html.py`).
- `lvgl_impl/` is the only place that includes `lvgl.h`; `sys_screen.c` reaches the engine only through `sys_screen_driver` (`sys_screen_interface.h`), so the host tests run it on a fake engine.
- Every call into the engine is made under `sys_render_lock`; objects live in the pool of `sys_render`, never in the system heap. The panel and the touch are never reached from here.
- A slot is freed only by `sys_screen_engine_deleted`, the engine's call back on every deletion; never clear a slot beside it.
- The router only calls the API of `sys_screen.h`, with no logic of its own.
- Includes are one level (`"sys_screen.h"`, `"sys_render.h"`): the folders are on the include path.
- A new property is a value of `sys_screen_prop_e`, a row of `sys_screen_props` (`sys_screen_props.c`: its byte size, its reset, its most), its bit in the rows of `sys_screen_type_props` of the types that have it and a case of the engine's `set`; nothing else changes on the board (the app's `LOOK` in `runit-app/src/app/screens/screens.ts` names it for the Screens view). A new font is a member of `sys_screen_font_e`, a `LV_FONT_MONTSERRAT_<n>` of `lv_conf.h` and an entry of the engine's `k_fonts`.
- A new widget is a value of `sys_screen_type_e` (where `SYS_SCREEN_TYPE_SCREEN` is the screen's), its row of `sys_screen_type_props` (`sys_screen_props.c`: the properties it has) and its row of the engine's `k_widgets` (`lvgl_impl/sys_screen_lvgl.c`: `create`, `set`).
- Widget types (`sys_screen_type_e`), properties (`sys_screen_prop_e`), op codes and error codes are wire format: new ones go at the end with the next code; never renumber. A new error tag has its message in `errors/errors_sys_screen.json`.
