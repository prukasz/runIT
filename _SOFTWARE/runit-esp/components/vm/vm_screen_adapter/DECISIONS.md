# vm_screen_adapter — decisions

- The pairs of a value and a widget live only here, in the `vm` layer — the VM and sys_screen stay unaware of each other; only this module names both.
- It depends on `sys_screen` for a property's byte size (`sys_screen_prop_size`) and the head of a SET — one table of what a property takes, not a copy here.
- Only single-value properties (0 or 1..4 bytes) are bindable — `X`, `Y`, `WIDTH`, `HEIGHT` are separate scalar properties, so editing one dimension leaves the other as created with no sentinel values or multi-element packing.
- The VM task reads and packs, the UI lane sets the widgets — drawing under the render lock never holds up a pass.
- A change is the VM's window of a change (`s_from` shared across the table, side-effect-free `vm_screen_source_changed`), not a copy of the value — no compare on each pass, smaller `bind_t`, and ready for future multi-ref text templates.
- The value travels in a `SET` event shaped as sys_screen's SET — the lane needs no tables and no mutex, and the payload is the router's format.
- Each binding chooses `LATEST` (at most one SET waits via `s_in_flight`) or `EVERY` (every changed VM pass queues a SET, e.g. for charts) — `on_set` stays identical for both modes.
- For `LATEST`, `s_in_flight` is set before the publish and cleared after `sys_screen_set` only if `s_gen` still matches — an immediate consume cannot stick, and a stale SET after a reset cannot clear a new binding's flag.
- A full lane leaves the binding marked `dirty` — the next pass retries with the current value; VM never blocks and no retry queue is kept.
- A SET carries its bindings' generation — one from before a reset is dropped and cannot free or set the new program's binding.
- A direct text is a STR bound whole, and a formatted label is a `vm_screen_template` (`0xFF` slot markers + packed `vm_screen_slot_t` array) — no `{}` parser on the board, `0xFF` never collides with valid UTF-8, and rendered text travels as a regular `SYS_SCREEN_PROP_TEXT` `SET` event.
- A slot shows seconds as a time of day or a duration by its `format` byte, rendered on the board — the label follows the value without the app, and the Clock block's TIME and UPTIME need no formula to be read; a bad format is refused at bind, like bad decimals.
