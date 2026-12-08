# vm_screen_adapter

Which of the program's values set the widgets of a screen, this board's or another board's. Neither side knows of the other: the VM runs its program, sys_screen takes a property of an object by ID (its router's `SET`), and only this module holds the pairs between them. It is in the `vm` layer because it names the program's values, and it depends on `sys_screen` for a property's byte size (`sys_screen_prop_size`), the head of a SET (`sys_screen_set_t`) and its op (`SCREEN_OP_SET`), on `router_queue` for this board's commands (`router_inject`) and on `sys_session` for another board's (`sys_session_request`) and for the boards reached (`SESSION_EV_REACHED`, through `sys_event`).

## Files

| File | Role |
|---|---|
| `vm_screen_adapter.c/.h` | The bindings: added, checked, sent as sys_screen's `SET` command to their board's router at each pass (`LATEST` or `EVERY`), dropped with the program |
| `vm_screen_template.c/.h` | The program's values and their text: a value by object ID and element (`vm_screen_value`) and whether it changed since a window (`vm_screen_value_changed`, side-effect free), an `EVERY` source marked to count every write (`vm_screen_value_every_write`), read from the VM's objects (the only file that reads them); the one reading of a number (`vm_screen_number`) and the one UTF-8 cut (`vm_screen_utf8_fit`); text templates (`0xFF` slot markers + `vm_screen_slot_t` descriptors): validated, checked for changes across all slots, rendered to UTF-8 for `SYS_SCREEN_PROP_TEXT` |
| `router/` | Its op (`MODULE_ID_VM_SCREEN`) and its descriptor `contract_vm_screen.json` |
| `errors/` | The errors (`MODULE_ID_VM_SCREEN`) and their messages |

## Bindings

A value of the program is an object's ID (`obj_id`, vm_id.h) and its element (`idx`, 0 for a single value; a text, STR, is always whole and its `idx` is ignored). `BIND` (`vm_screen_adapter_bind(obj_id, idx, board, widget_id, prop, mode)`) ties it to any single-value property `prop` of widget `widget_id` of `board`'s screen (`CMD_SRC_SELF`: this board's; else a board this one has a session with, its widget IDs its own) (`X`, `Y`, `WIDTH`, `HEIGHT`, `TEXT`, `VALUE`, colours, `FONT`, `POINTS`; multi-value `RANGE` is not bindable).

The value becomes the property's bytes as sys_screen takes them (`sys_screen_prop_size`): one number for `X`, `Y`, `WIDTH`, `HEIGHT` (i16), `VALUE` (i32), a colour (u32), `FONT` (u8), `POINTS` (u16); `TEXT` a STR whole, up to `CONFIG_SYS_SCREEN_TEXT_MAX` bytes (cut between UTF-8 characters). A finite float in range is rounded; non-finite or out-of-range floats, a text for a number, a number for a text, an element past the end, or a missing object set nothing. Whether the board is reached and the widget exists and has the property is said when a value is set (at start the screens' record runs before the program, so this board's widgets are made before its first SET).

Two update modes (`vm_screen_mode_e`):
- `VM_SCREEN_MODE_LATEST`: at most one `SET` on its way (its `waiting` bit); the changes while it is are coalesced and the newest value goes once it is answered.
- `VM_SCREEN_MODE_EVERY`: every VM pass in which the bound object was written sends a `SET`, never marked waiting (e.g. a chart's points): its `BIND` marks the source object `every_write` (`vm_screen_value_every_write`; a template's every slot), so the same value written again is a change (VM_CORE.MD, the window of a change), for the telemetry too, and a constant value still draws a point at each write. The mark lasts the program's life.

`BIND_TEMPLATE` (`vm_screen_adapter_bind_template(board, widget_id, mode, slot_n, data, data_len)`) binds a formatted text template to `SYS_SCREEN_PROP_TEXT` of `widget_id` of `board`'s screen: `slot_n` packed `vm_screen_slot_t` descriptors (`obj_id`, `idx`, float `decimals` 0..6, `format` of `vm_screen_slot_format_e`) followed by UTF-8 literal bytes where each `0xFF` (`VM_SCREEN_TEMPLATE_SLOT_MARK`) marks the next slot. No `{}` parsing runs on the board; `STR` slots are concatenated directly, numbers formatted by the slot's `format`: `NUMBER` in decimal (`decimals` for `F`), `TIME` as a time of day `HH:MM:SS` from seconds (the day dropped: seconds since midnight or since 1970, as the Clock block gives), `DURATION` as `H:MM:SS` from seconds (the hours unbounded, a minus sign below 0); `--` when missing or non-finite, and the result is cut cleanly between UTF-8 characters to `CONFIG_SYS_SCREEN_TEXT_MAX` bytes and sent as a standard `SET` for `SYS_SCREEN_PROP_TEXT`.

`BIND` is checked whole before it is stored, fail closed: a property that is no single-value `sys_screen_prop_e` (`ERR_VM_SCREEN_PROP`), an unknown mode (`ERR_VM_SCREEN_MODE`), a property of that board's widget that is bound already (`ERR_VM_SCREEN_BIND_TAKEN`), a full table (`ERR_VM_SCREEN_BINDS_FULL`, `CONFIG_VM_SCREEN_BINDS_MAX`), a malformed template (`ERR_VM_SCREEN_TEMPLATE`), or a full template table (`ERR_VM_SCREEN_TEMPLATES_FULL`, `CONFIG_VM_SCREEN_TEMPLATES_MAX`). A new binding starts `dirty` so its initial value is sent on the next pass.

A binding (`bind_t`, 8 B) is its source `src` (a VM object, or a template's index), the object's element `idx`, the board, the widget, the property and four bits: `every` (the mode), `is_template` (how `src` reads), `dirty`, `waiting`. The table `s_binds` and the count of SETs on their way, `s_calls`, are under the adapter's mutex, which the answers take too.

## With the program

The bindings are part of the program: the app sends `BIND` after the program's `OPEN` (`MODULE_ID_VM`), and the stored program replays them the same way. The VM's reset hook (`vm_exec_add_hooks`: `OPEN`, `RESET`, a failed load) drops them all under the program barrier, before `OPEN` returns, so whatever is bound after an `OPEN` is the new program's.

## From the program to the screen

| Step | Where | What |
|---|---|---|
| Sample | The VM's sample hook, on the VM task, at the end of each pass (and each stop of block mode), after the VM closed the window of its writes | For each binding: `bind_changed` tests its source against the shared `s_unseen_pass` (the first pass the sample has not seen) and marks `dirty`; if dirty and (`EVERY` or not waiting), `bind_encode` packs the value and sends the `SET`: `router_inject` for this board, `sys_session_request` for another (never waited for). After the loop `s_unseen_pass` moves to the VM's open window (`g_vm_pass`) |
| Set | That board's router, on its work task | Runs sys_screen's `SET` (`sys_screen_set`, under the render lock) like any command; a refused one is reported there, with its command, by that board's router |
| Answer | `on_answer`, on the router task the answer comes on, under the mutex | Clears its binding's `waiting` (what changed meanwhile goes in its next SET), marks it `dirty` when the answer is no OK, and takes one from `s_calls` |

The request is `[MODULE_ID_SCREEN][write][SCREEN_OP_SET][sys_screen_set_t][the value's bytes]`, one request (`CMD_DATA_MAX`). The call's `ctx` is the binding's index. An answer of the program before a reset frees the new binding at its place, early: two SETs of one widget on their way at most, in order (its SET still runs: the widget shows it until the new program sets it). The reset keeps `s_calls`: every call is answered (its answer, its timeout or its session's end), so the count comes back by itself. The answer can't deadlock with the sample: `router_inject` and `sys_session_request` never call it before they return.

- **The calls' most**: at most `CONFIG_VM_SCREEN_CALLS_MAX` SETs on their way, of every binding: they take the router's queue and call slots (`CONFIG_ROUTER_CALLS`), which the other commands share. A binding that finds them all taken, a full queue or no session to its board stays `dirty`: a later pass sends its newest value. So the pace follows the answers, never the passes.
- An answer that is no OK (refused, lost: `ERR_ROUTER_CALL_TIMEOUT`, `_CALL_DOWN`) leaves the binding `dirty`: the next pass sends its newest value, changed or not, so a widget made later (another board's screens' record) still gets it. The adapter reports nothing: a refusal is reported by the board that ran it, every time it is sent.
- **A board reached** (`SESSION_EV_REACHED`, the peer the event's source; a listener on the `SYS` lane's task, under the mutex) marks every binding of that board's screen `dirty`: a board started again has made its widgets afresh, and its values that did not change go too.
- So the VM task only reads, packs and queues, never draws or waits for an answer; nothing on the router tasks reads the program.

## Showing a screen

`vm_screen_adapter_show(screen_id)` (the Show screen block, VM_BLOCKS.MD) queues `[MODULE_ID_SCREEN][write][SCREEN_OP_SHOW][sys_screen_id_t]` to this board's router (`router_inject`, no answer wanted): a screen the board has not is refused and reported there, by the router; a full queue is the call's error, which the block reports. It takes none of the calls' most: it goes once per pulse of the block's enable, not every pass.

## Errors

`errors/vm_screen_errors.h` (`MODULE_ID_VM_SCREEN`), messages in `errors/errors_vm_screen.json`.

## Tests

`python test_host/run.py vm_screen_adapter`: `host/test_vm_screen_adapter.c` (the VM's hooks, `router_inject`, `sys_session_request` and `sys_screen_set` are the test's: a SET is kept until the test runs it and answers, OK, refused or lost; its objects real `vm_obj_t` in the test's registry with its own `g_vm_pass`; sys_screen's property table is the real one): every single-value property bound and `RANGE`/unknown rejected; mode validation; one binding per property of a board's widget (separate geometry props on one widget allowed); the table's limit; initial value sent even when bound after passes, then only when changed; `LATEST` coalescing while one is on its way; `EVERY` sending each changed pass; `EVERY` marking its source (a template's slots too) `every_write`, `LATEST` not; at most `CONFIG_VM_SCREEN_CALLS_MAX` on their way, the rest at the next passes; a refused call (full queue) sent at the next pass; the count of the SETs still on their way kept across a reset; a refused or lost SET sent again at the next pass, unchanged; another board's widget set by a call to that board, the newest value once it is reached; a board reached again getting every value of its screen, the other boards' none; element, rounded float, scalar `WIDTH`/`Y`; text whole and UTF-8 cut; missing/invalid/NaN/Inf values set nothing; a SHOW queued to this board's router with no answer wanted, a full queue its error.

## Open

- A stopped VM runs no pass: a value written while it is stopped reaches the screen at the next pass.
- A heap object (`VM_OBJ_ID_DYN_BIT`) is bound by its ID like any other, but the app knows no such ID when it makes the bindings.
