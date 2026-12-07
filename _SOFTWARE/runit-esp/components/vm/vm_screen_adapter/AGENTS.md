# vm_screen_adapter

Spec: `VM_SCREEN_ADAPTER.MD` (this folder).

- Every change in this folder updates this file, `VM_SCREEN_ADAPTER.MD` and `DECISIONS.md` if needed; a change of an op or its args also `router/contract_vm_screen.json` (then `sh templates/sync.sh` and `python tools/gen_api_html.py`).
- The adapter is the only place that knows both sides. It reads the program's objects only in `vm_screen_template.c` (`vm_screen_value`, `vm_screen_value_changed`, through `vm_obj.h`'s inline lookups; the host test gives them real `vm_obj_t` in its own registry) and reaches the VM's run only through `vm_exec_add_hooks`; it reaches the screen only through `sys_screen.h` (`sys_screen_set`, `sys_screen_prop_size`, `sys_screen_set_t`). Neither `sys_screen` nor `vm_core` ever includes this module.
- How many bytes a property's value takes is sys_screen's (`sys_screen_prop_size`): the adapter keeps no table of its own and binds only single-value properties (`size <= 4`).
- The sample hook runs on the VM task between passes: it only reads, packs and publishes, never draws or waits for the render lock. Drawing is the UI lane's (`SET`). The UI lane never takes the adapter's mutex: a binding's UI state byte (`s_ui_state`: `UI_WAITING`, `UI_REPORTED`) and the generation are atomics; the lane changes its bits only while the generation is the one of its SET.
- For `LATEST` bindings, the waiting mark is set before the publish (the lane may take the SET at once) and cleared by the lane after its set only while the generation still matches; `EVERY` bindings never set `UI_WAITING`. A failed publish leaves the binding `dirty`.
- A binding is checked whole by the call that adds it, before it is stored (fail closed); nothing is checked again when a value comes, except by `sys_screen_set` itself.
- Op codes and error codes are wire format: new ones go at the end with the next code. A new error tag has its message in `errors/errors_vm_screen.json`.
