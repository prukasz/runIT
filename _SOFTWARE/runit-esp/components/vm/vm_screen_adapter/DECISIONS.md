# vm_screen_adapter — decisions

- The pairs of a value and a widget live only here, in the `vm` layer — the VM and sys_screen stay unaware of each other; only this module names both.
- The VM task reads and copies, the UI lane sets the widgets — drawing under the render lock never holds up a pass.
- One `CHANGED` in flight, the values in the adapter's tables — a value set many times between two turns of the UI lane is set once, and a full lane loses nothing (the marks stay).
- A label's text from the program only through a template — fixed text is the app's, through sys_screen's router.
- Templates come compiled by the app and are never given to `printf` — the board checks only the places and the length; no format string from the wire.
