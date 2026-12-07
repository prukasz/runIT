# vm_screen_adapter

Which of the program's values set the widgets of the screen. Neither side knows of the other: the VM runs its program, sys_screen takes a property of an object by ID (`sys_screen_set`), and only this module holds the pairs between them. It is in the `vm` layer because it names the program's values, and it depends on `sys_screen` for a property's byte size (`sys_screen_prop_size`) and for the head of a SET (`sys_screen_set_t`).

## Files

| File | Role |
|---|---|
| `vm_screen_adapter.c/.h` | The bindings: added, checked, sent as SET events at each pass (`LATEST` or `EVERY`), set on the UI lane, dropped with the program |
| `vm_screen_template.c/.h` | Text templates (`0xFF` slot markers + `vm_screen_slot_t` descriptors): validated, checked for changes across all slots, rendered to UTF-8 for `SYS_SCREEN_PROP_TEXT`; the one reading of a VM number (`vm_screen_number`) and the one UTF-8 cut (`vm_screen_utf8_fit`), which the adapter uses too |
| `vm_screen_source.h`, `vm_impl/vm_screen_source_vm.c` | The program's values by object ID and element, the current change window (`vm_screen_source_pass`) and side-effect-free change check (`vm_screen_source_changed`), read from the VM's objects (the only file that reads them; the host tests have their own) |
| `vm_screen_events.h` | The adapter's event, `SET` (lane UI) |
| `router/` | Its op (`MODULE_ID_VM_SCREEN`) and its descriptor `contract_vm_screen.json` |
| `errors/` | The errors (`MODULE_ID_VM_SCREEN`) and their messages |

## Bindings

A value of the program is an object's ID (`obj_id`, vm_id.h) and its element (`idx`, 0 for a single value; a text, STR, is always whole and its `idx` is ignored). `BIND` (`vm_screen_adapter_bind(obj_id, idx, widget_id, prop, mode)`) ties it to any single-value property `prop` of widget `widget_id` (`X`, `Y`, `WIDTH`, `HEIGHT`, `TEXT`, `VALUE`, colours, `FONT`, `POINTS`; multi-value `RANGE` is not bindable).

The value becomes the property's bytes as sys_screen takes them (`sys_screen_prop_size`): one number for `X`, `Y`, `WIDTH`, `HEIGHT` (i16), `VALUE` (i32), a colour (u32), `FONT` (u8), `POINTS` (u16); `TEXT` a STR whole, up to `min(VM_SCREEN_VALUE_MAX, CONFIG_SYS_SCREEN_TEXT_MAX)` bytes (cut between UTF-8 characters). A finite float in range is rounded; non-finite or out-of-range floats, a text for a number, a number for a text, an element past the end, or a missing object set nothing. Whether the widget exists and has the property is sys_screen's to say, when a value is set: the screen may be built after the bindings.

Two update modes (`vm_screen_mode_e`):
- `VM_SCREEN_MODE_LATEST`: at most one `SET` waits in the UI lane (its `UI_WAITING` bit); intermediate changes while it waits are coalesced and the newest value goes once the lane finishes.
- `VM_SCREEN_MODE_EVERY`: every VM pass in which the bound object changed queues a `SET` immediately, never marked waiting (e.g. a chart's points).

`BIND_TEMPLATE` (`vm_screen_adapter_bind_template(widget_id, mode, slot_n, data, data_len)`) binds a formatted text template to `SYS_SCREEN_PROP_TEXT` of `widget_id`: `slot_n` packed `vm_screen_slot_t` descriptors (`obj_id`, `idx`, float `decimals` 0..6, `format` of `vm_screen_slot_format_e`) followed by UTF-8 literal bytes where each `0xFF` (`VM_SCREEN_TEMPLATE_SLOT_MARK`) marks the next slot. No `{}` parsing runs on the board; `STR` slots are concatenated directly, numbers formatted by the slot's `format`: `NUMBER` in decimal (`decimals` for `F`), `TIME` as a time of day `HH:MM:SS` from seconds (the day dropped: seconds since midnight or since 1970, as the Clock block gives), `DURATION` as `H:MM:SS` from seconds (the hours unbounded, a minus sign below 0); `--` when missing or non-finite, and the result is cut cleanly between UTF-8 characters to `min(VM_SCREEN_VALUE_MAX, CONFIG_SYS_SCREEN_TEXT_MAX)` bytes and sent as a standard `SET` for `SYS_SCREEN_PROP_TEXT`.

`BIND` is checked whole before it is stored, fail closed: a property that is no single-value `sys_screen_prop_e` (`ERR_VM_SCREEN_PROP`), an unknown mode (`ERR_VM_SCREEN_MODE`), a property that is bound already (`ERR_VM_SCREEN_BIND_TAKEN`), a full table (`ERR_VM_SCREEN_BINDS_FULL`, `CONFIG_VM_SCREEN_BINDS_MAX`), a malformed template (`ERR_VM_SCREEN_TEMPLATE`), or a full template table (`ERR_VM_SCREEN_TEMPLATES_FULL`, `CONFIG_VM_SCREEN_TEMPLATES_MAX`). A new binding starts `dirty` so its initial value is sent on the next pass.

A binding (`bind_t`, 7 B) is its source `src` (a VM object, or a template's index), the object's element `idx`, the widget, the property and three bits: `every` (the mode), `is_template` (how `src` reads), `dirty`. The table `s_binds` is under the adapter's mutex; what the UI lane shares is one byte per binding, `s_ui_state` (`UI_WAITING`, `UI_REPORTED`, atomic), and the program's number `s_program_gen` (moved on by each reset).

## With the program

The bindings are part of the program: the app sends `BIND` after the program's `OPEN` (`MODULE_ID_VM`), and the stored program replays them the same way. The VM's reset hook (`vm_exec_add_hooks`: `OPEN`, `RESET`, a failed load) drops them all under the program barrier, before `OPEN` returns, so whatever is bound after an `OPEN` is the new program's.

## From the program to the screen

| Step | Where | What |
|---|---|---|
| Sample | The VM's sample hook, on the VM task, at the end of each pass (and each stop of block mode), after the VM closed the window of its writes | For each binding: `bind_changed` tests its source against the shared `s_unseen_pass` (the first pass the sample has not seen) and marks `dirty`; if dirty and (`EVERY` or not `UI_WAITING`), `bind_encode` packs the value and publishes `SET` (deferred, lane UI). A full lane leaves it dirty: the next pass retries with the current value. After the loop `s_unseen_pass` moves to `vm_screen_source_pass()` |
| Set | The `SET` listener, on the UI lane's task | Calls `sys_screen_set` with the event's payload, then, while the generation still matches, clears its `UI_WAITING` (what changed meanwhile goes in its next SET) and sets or clears `UI_REPORTED` by the result; after a reset it touches no bit |

`SET`'s payload is sys_screen's SET as its router takes it: `sys_screen_set_t` (the widget, the property), then the value's bytes, as many as the event's `len` says. Its key carries the binding (`channel`) and the bindings' generation (`source`), which the reset hook moves on: a SET of the program before a reset is dropped and frees nothing. The reset zeroes every `s_ui_state` byte.

So the VM task only reads and packs, never draws; the UI lane never reads the program and never takes the adapter's mutex. A refused set is reported once (`ERR_VM_SCREEN_SET_FAILED` around sys_screen's error), again only after a set of that binding passed.

## Errors

`errors/vm_screen_errors.h` (`MODULE_ID_VM_SCREEN`), messages in `errors/errors_vm_screen.json`.

## Tests

`python test_host/run.py vm_screen_adapter`: `host/test_vm_screen_adapter.c` (the VM's hooks, values and windows and `sys_screen_set` are the test's; sys_screen's property table and sys_event are the real ones): every single-value property bound and `RANGE`/unknown rejected; mode validation; one binding per property (separate geometry props on one widget allowed); the table's limit; initial value sent even when bound after passes, then only when changed; `LATEST` coalescing while in-flight; `EVERY` queueing each changed pass; full lane retrying without loss; SET from before reset dropped; element, rounded float, scalar `WIDTH`/`Y`; text whole and UTF-8 cut; missing/invalid/NaN/Inf values set nothing; refused set reported once.

## Open

- A stopped VM runs no pass: a value written while it is stopped reaches the screen at the next pass.
- A heap object (`VM_OBJ_ID_DYN_BIT`) is bound by its ID like any other, but the app knows no such ID when it makes the bindings.
