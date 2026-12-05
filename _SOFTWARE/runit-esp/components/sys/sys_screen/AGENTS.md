# sys_screen

Spec: `SYS_SCREEN.MD` (this folder).

- Every change in this folder updates this file and `SYS_SCREEN.MD` if needed.
- New error tags go at the end of `ERR_SYS_SCREEN_MAP` with the next code, each with its message in `errors/errors_sys_screen.json`; never renumber.
- LVGL objects are made, changed and deleted only under `sys_render_lock`, in the pool of `sys_render`; the panel and the touch are never reached from here.
