# vm_screen_adapter — decisions

- The pairs of a value and a widget live only here, in the `vm` layer — the VM and sys_screen stay unaware of each other; only this module names both.
- It depends on `sys_screen` for a property's byte size (`sys_screen_prop_size`) and the head of a SET — one table of what a property takes, not a copy here.
- Only single-value properties (0 or 1..4 bytes) are bindable — `X`, `Y`, `WIDTH`, `HEIGHT` are separate scalar properties, so editing one dimension leaves the other as created with no sentinel values or multi-element packing.
- The VM task reads and packs, the UI lane sets the widgets — drawing under the render lock never holds up a pass.
- A change is the VM's window of a change (`s_unseen_pass` shared across the table, side-effect-free `vm_screen_value_changed`), not a copy of the value — no compare on each pass, smaller `bind_t`, and ready for future multi-ref text templates.
- The value travels in a `SET` event shaped as sys_screen's SET — the lane needs no tables and no mutex, and the payload is the router's format.
- Each binding chooses `LATEST` (at most one SET waits, its `UI_WAITING` bit) or `EVERY` (every changed VM pass queues a SET, e.g. for charts) — `on_set` stays identical for both modes.
- For `LATEST`, `UI_WAITING` is set before the publish and cleared after `sys_screen_set` only if `s_program_gen` still matches — an immediate consume cannot stick, and a stale SET after a reset cannot clear a new binding's flag.
- State is split by owner: `s_binds` under the mutex, one atomic `s_ui_state` byte per binding (`UI_WAITING`, `UI_REPORTED`) shared with the UI lane — the reset zeroes it, so the lane tracks no generation of its own; one struct would mix a mutex-guarded whole write with another task's lock-free bits.
- A binding is 8 B (7 and the pad of its `u16` alignment): `src` (a VM object or a template's index, `is_template` says which), `idx`, widget, property, bit-fields `every`, `is_template`, `dirty` (only ever touched under the mutex; `s_ui_state` stays masks, as atomics take no bit-field) — no field with two meanings and no separate reference or value type; a value is read as its bytes with its type and length.
- A full lane leaves the binding marked `dirty` — the next pass retries with the current value; VM never blocks and no retry queue is kept.
- A SET carries its bindings' generation — one from before a reset is dropped and cannot free or set the new program's binding.
- A direct text is a STR bound whole, and a formatted label is a `vm_screen_template` (`0xFF` slot markers + packed `vm_screen_slot_t` array) — no `{}` parser on the board, `0xFF` never collides with valid UTF-8, and rendered text travels as a regular `SYS_SCREEN_PROP_TEXT` `SET` event.
- The program's objects are read directly in `vm_screen_template.c` through `vm_obj.h`'s inline lookups, no source interface or `vm_impl` file — the host test puts real `vm_obj_t` in its own registry (`g_vm_store`, `g_vm_pass`), so no reader needs faking.
- A number is read in one place (`vm_screen_number`, a double) and a text cut in one (`vm_screen_utf8_fit`), both in the template file — the adapter rounds that double for a property, a slot formats it; no second switch over the VM's types.
- A slot shows seconds as a time of day or a duration by its `format` byte, rendered on the board — the label follows the value without the app, and the Clock block's TIME and UPTIME need no formula to be read; a bad format is refused at bind, like bad decimals.
