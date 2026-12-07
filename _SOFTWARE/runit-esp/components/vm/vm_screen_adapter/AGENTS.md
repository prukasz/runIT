# vm_screen_adapter

Spec: `VM_SCREEN_ADAPTER.MD` (this folder).

- Every change in this folder updates this file, `VM_SCREEN_ADAPTER.MD` and `DECISIONS.md` if needed; a change of an op or its args also `router/contract_vm_screen.json` (then `sh templates/sync.sh` and `python tools/gen_api_html.py`).
- The adapter is the only place that knows both sides. It reads the program's objects only in `vm_screen_template.c` (`vm_screen_value`, `vm_screen_value_changed`, through `vm_obj.h`'s inline lookups; the host test gives them real `vm_obj_t` in its own registry) and reaches the VM's run only through `vm_exec_add_hooks`; it reaches a screen only through sys_screen's `SET` command (`SCREEN_OP_SET`, `sys_screen_set_t`), sent by `router_inject` (this board) or `sys_session_request` (another), and asks `sys_screen_prop_size`; it hears the boards reached (`SESSION_EV_REACHED`) on the `SYS` lane's task, never inline. Neither `sys_screen` nor `vm_core` ever includes this module.
- How many bytes a property's value takes is sys_screen's (`sys_screen_prop_size`): the adapter keeps no table of its own and binds only single-value properties (`size <= 4`).
- The sample hook runs on the VM task between passes: it only reads, packs and queues, never draws, waits for the render lock or waits for an answer. Everything is under the adapter's mutex, the answer (`on_answer`, on a router task) too: it can't deadlock, as `router_inject` and `sys_session_request` never call it before they return, so it waits for the sample to let go.
- A SET that went counts in `s_calls` and marks a `LATEST` binding `waiting`; `EVERY` bindings never set it. A call that does not go (the calls' most, a full queue, no session) counts nothing and leaves the binding `dirty`. An answer that is no OK leaves it `dirty` too; a board reached marks all of its bindings `dirty`. A reset keeps `s_calls`: every call is answered.
- The adapter reports no refused SET: the router that ran it does, with its command.
- A binding is checked whole by the call that adds it, before it is stored (fail closed); nothing is checked again when a value comes, except by `sys_screen_set` itself.
- Op codes and error codes are wire format: new ones go at the end with the next code. A new error tag has its message in `errors/errors_vm_screen.json`.
