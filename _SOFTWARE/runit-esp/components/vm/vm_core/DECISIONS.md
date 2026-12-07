# vm_core — decisions

- A change is the window number in `vm_obj_t.changed`, not a value hash — a reader asks in O(1), and readers of any pace (telemetry, retained values) share one mark.
- The window sits in the object, not in a table by ID — a store knows only the object's pointer; its ID is a registry scan.
- Windows are `u32` — a `u16` wraps in about a minute of the fastest passes (`CONFIG_VM_EXEC_PASS_HZ` up to 1000), and a slow reader would take an old window for a new one.
- The window closes before each sample, not at a pass's start — a write between passes (a load, a subscribe while stopped) is then seen by the next sample.
- A scalar store and a copy write and mark only different bytes — blocks write their outputs every pass; marking each write marks nearly everything.
- `SET_DATA`, overrides and restores mark without comparing — rare paths, a compare buys nothing.
- A write of the same value counts as a change only in an object marked `every_write` (one bit of the head, set by a reader that wants every write: a chart's `EVERY` binding) — the object gets no second window (+4 B on every object) and no per-pass bit that one reader would clear for another; the readers keep their windows as they are.
- Blocks never read the window — a value is a level, read as it is now; there is no hidden "new data" state.
- The window is memory only (`VM_OBJ_MEM_HEAD_SIZE`), not on the wire — the wire head is its own struct; only the app's arena size counts it.
- Modules follow the program through hooks (`vm_exec_add_hooks`), not one sample pointer — the telemetry and the screen both need the pass's end and the program's reset, and neither knows the other.
- The normal mode runs a pass every `VM_CLOCK_PASS_MS` (`CONFIG_VM_EXEC_PASS_HZ`, 50 by default), not back to back — a steady scan time like a PLC's, and the telemetry, the screen and the BLE link are not swamped by a thousand samples a second; an overrun starts the period afresh instead of running the missed passes in a burst.
- The supervisor waits on its task notification, not `vTaskDelay` — a pause, a step or a load is seen at once, not after a whole period (times the slow-motion factor).
