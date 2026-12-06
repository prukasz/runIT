# vm_screen_adapter

Spec: `VM_SCREEN_ADAPTER.MD` (this folder).

- Every change in this folder updates this file and `VM_SCREEN_ADAPTER.MD` if needed; a change of an op or its args also `router/contract_vm_screen.json` (then `sh templates/sync.sh` and `python tools/gen_api_html.py`).
- The adapter is the only place that knows both sides. It reads the program only in `vm_impl/vm_screen_source_vm.c` (`vm_screen_source.h`) and reaches the VM's run only through `vm_exec_add_hooks`; it reaches the screen only through `sys_screen_set`. Neither `sys_screen` nor `vm_core` ever includes this module.
- The sample hook runs on the VM task between passes: it only reads and copies, never draws or waits for the render lock. Drawing is the UI lane's (`CHANGED`). The mutex is never held across `sys_screen_set`.
- A direct binding, a template and a place are each checked whole by the call that adds them, before they are stored (fail closed); nothing is checked again when a value comes, except by `sys_screen_set` itself. A label's `TEXT` is set only through a template.
- A template is compiled by the app (text, then a place: `VM_SCREEN_TEMPLATE_PLACE` and its format); the board never parses `{}`. It is never a `printf` format: `vm_screen_template.c` formats only each number, by a format of its own. A change of the format changes the app's compiler with it.
- `k_shapes` (`vm_screen_adapter.c`) is how many numbers of how many bytes each `sys_screen_prop_e` takes: a new property of sys_screen gets its row here, or it sets nothing.
- Op codes, error codes and `vm_screen_template_e` are wire format: new ones go at the end with the next code; never renumber. A new error tag has its message in `errors/errors_vm_screen.json`.
