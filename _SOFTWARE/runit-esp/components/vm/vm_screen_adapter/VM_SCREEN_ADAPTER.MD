# vm_screen_adapter

Which of the program's values set the widgets of the screen: what they show (a value, a text) and how (a position, a size, a colour, ...). Neither side knows of the other: the VM runs its program, sys_screen takes a property of an object by ID (`sys_screen_set`), and only this module holds the pairs between them. It is in the `vm` layer because it names the program's values: it keeps its own list of the values it shows and reads them itself at the end of each pass, through one file (`vm_screen_source.h`).

## Files

| File | Role |
|---|---|
| `vm_screen_adapter.c/.h` | The direct bindings and the templates with their places: added, checked, read at each pass, set on the UI lane, dropped with the program |
| `vm_screen_template.c/.h` | A label's template, compiled by the app: made (checked) once, rendered with the values into the text to show |
| `vm_screen_source.h`, `vm_impl/vm_screen_source_vm.c` | The program's values by reference, read from the VM's objects (the only file that reads them; the host tests have their own) |
| `vm_screen_events.h` | The adapter's event, `CHANGED` (lane UI) |
| `router/` | Its ops (`MODULE_ID_VM_SCREEN`) and their descriptor `contract_vm_screen.json` |
| `errors/` | The errors (`MODULE_ID_VM_SCREEN`) and their messages |

## Bindings

A value of the program is a `vm_screen_ref_t`: an object's ID (vm_id.h) and its element (`idx`, 0 for a single value; a text, STR, is always whole and its `idx` is ignored). It sets the screen in one of two ways:

| Binding | Op | Call | What a new value does |
|---|---|---|---|
| Direct | `BIND` | `vm_screen_adapter_bind(ref, screen_id, prop)` | Sets property `prop` of widget `screen_id`: any `sys_screen_prop_e` but `TEXT` |
| Template | `TEMPLATE`, then `PLACE` for each place | `vm_screen_adapter_template(screen_id, tmpl, len)`, `vm_screen_adapter_bind_place(ref, screen_id, place)` | Renders label `screen_id`'s template again with the last value of each place and sets its `TEXT` |

A direct value becomes the property's bytes as sys_screen takes them (`k_shapes`): one number for `VALUE` (i32), a colour (u32), `FONT` (u8), `POINTS` (u16); two for `POS`, `SIZE` (i16 each) and `RANGE` (i32 each), the elements `idx` and `idx + 1` of one array. A float is rounded, a value with fewer elements than the property takes, a text, an object that is not there sets nothing.

A label's `TEXT` is only a template's: fixed text is the app's (through sys_screen's router), text from the program comes through a template, a lone place for a text or a number as it is. A template is given before its places; a place with no value renders as `?`. Whether the widget exists and has the property is sys_screen's to say, when a value is set: the screen may be built after the bindings.

Each call checks what it adds, fail closed: a property that is no `sys_screen_prop_e`, or `TEXT` bound directly (`ERR_VM_SCREEN_PROP`), a property or a label's text that is set already (`ERR_VM_SCREEN_BIND_TAKEN`), a template that is wrong (`ERR_VM_SCREEN_TEMPLATE`, with the byte and the reason, `vm_screen_template_e`), a place of a label with no template (`ERR_VM_SCREEN_NO_TEMPLATE`), a place the template does not have (`ERR_VM_SCREEN_PLACE`) or that has its value (`ERR_VM_SCREEN_PLACE_TAKEN`), a full table (`ERR_VM_SCREEN_BINDS_FULL`, `ERR_VM_SCREEN_TEMPLATES_FULL`).

## With the program

The bindings are part of the program: the app sends `BIND`, `TEMPLATE` and `PLACE` after the program's `OPEN` (`MODULE_ID_VM`), and the stored program replays them the same way. The VM's reset hook (`vm_exec_add_hooks`: `OPEN`, `RESET`, a failed load) drops them all under the program barrier, before `OPEN` returns, so whatever is bound after an `OPEN` is the new program's.

## From the program to the screen

| Step | Where | What |
|---|---|---|
| Sample | The VM's sample hook, on the VM task, at the end of each pass (and each stop of block mode) | Reads every bound value (`vm_screen_source_read`), copies the ones that changed into the tables and marks their binding; when something is marked and no `CHANGED` waits, publishes `CHANGED` (deferred, lane UI). A full lane leaves the marks: the next pass tries again |
| Set | The `CHANGED` listener, on the UI lane's task | Takes each marked binding from the tables, one at a time under the mutex, and sets it outside it: a direct one as its bytes, a template rendered (`vm_screen_template_render`, up to `CONFIG_SYS_SCREEN_TEXT_MAX`) |

So the VM task only reads and copies, never draws; the UI lane never reads the program, only the copies. A value set many times between two turns of the UI lane is set once, at its last. A refused set is reported once (`ERR_VM_SCREEN_SET_FAILED` around sys_screen's error), again only after a set of that binding passed. A text value is kept up to `CONFIG_VM_SCREEN_TEXT_VALUE_MAX` bytes.

Tables: `CONFIG_VM_SCREEN_BINDS_MAX` direct bindings, `CONFIG_VM_SCREEN_TEMPLATES_MAX` templates (each with room for `CONFIG_VM_SCREEN_TEMPLATE_MAX` bytes and `VM_SCREEN_TEMPLATE_VALUES_MAX` places), all static, guarded by `vm_screen_mutex`.

## Templates

A label's template comes compiled by the app: the user writes `temp {:.1} C` there, the board gets UTF-8 text without its NUL with a place for each value, numbered in the order of the text from 0. A place is two bytes, `VM_SCREEN_TEMPLATE_PLACE` (a byte that is never one of UTF-8, so no text is taken for a place) and its format:

| Format byte | The value |
|---|---|
| `VM_SCREEN_TEMPLATE_AS_IS` | As it is: a number as the shortest that shows it, a text as it is |
| 0 .. `VM_SCREEN_DECIMALS_MAX` | A number with that many decimals (a text ignores it) |

`"temp "`, the place mark, a format of 1, `" C"` with 21.46 shows `temp 21.5 C`. Every other byte is text, braces too. The board only checks the places (a mark with no format after it, a format it does not know, none or more than `VM_SCREEN_TEMPLATE_VALUES_MAX`) and the length. A value is `vm_screen_value_t` (its type, a number U8 / U32 / I32 / F / B or a text STR, its bytes); one it cannot read is shown as `?`. A text ends at its NUL or its bytes. `vm_screen_template_render` writes at most the room it is given and cuts only between UTF-8 characters, nothing after the cut. The template is never given to `printf`: only each number is formatted, by a format of the module.

## Errors

`errors/vm_screen_errors.h` (`MODULE_ID_VM_SCREEN`), messages in `errors/errors_vm_screen.json`.

## Tests

`python test_host/run.py vm_screen_adapter`: `host/test_vm_screen_adapter.c` (the VM's hooks and values and `sys_screen_set` are the test's: every property but `TEXT` bound directly, a template and its places, each refusal, the tables' limits; a value set only when it changes, an element of an array, a float rounded, a position from two elements, a value that is not there, a template rendered with a number and a text, a refused set reported once, the reset) and `host/test_vm_screen_template.c` (each wrong template with its byte, the numbers of each type, decimals, a text, a value it cannot read, a cut).

## Open

- The app: the compiler of a label's text with places (`{}`, `{:.N}`) into the template, its test vectors shared with the board's checks; the Screens view binding the program's values to the widgets' properties and to a label's places; the ops sent after the program's `OPEN`.
- A stopped VM runs no pass: a value written while it is stopped reaches the screen at the next pass.
- A heap object (`VM_OBJ_ID_DYN_BIT`) is bound by its ID like any other, but the app knows no such ID when it makes the bindings.
