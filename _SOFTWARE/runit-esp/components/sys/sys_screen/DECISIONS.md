# sys_screen — decisions

- The types' and properties' tables are a file of their own (`sys_screen_props.c`), apart from the checks — one table says what each property takes, and a module that packs a value (vm_screen_adapter) and its host tests use it without the rest of sys_screen.
- Position and size are four scalar properties (`X`, `Y`, `WIDTH`, `HEIGHT`), not pairs — changing one coordinate or dimension from the VM leaves the other as created, and every bindable property is a single value.
- A screen is an object of the type `SYS_SCREEN_TYPE_SCREEN` made by ADD with no parent — one op, one call and one engine `create` for every object; a NEW of its own was refused: a second path to the same table.
- No most of screens, only the table's size — a screen is an object like any other and LVGL gives it no buffer of its own; what it takes is the pool's to say.
- The reset's listener is subscribed by a constructor — one slot always, no state of whether it is yet.
- `sys_screen_prop_size` is the one way out of the tables — the tables stay private, so a new column never reaches another module.
- The shared properties on LVGL are one table of local styles with one setter that skips an equal value — every one is a local style; one path instead of a case per property, and LVGL refreshes the object on every set (its own `lv_obj_set_x` and the like compare only some).
- A shape (a rectangle, rounded corners, a circle) is a container with RADIUS and BORDER_WIDTH, not a type of its own — LVGL's plain object is all of them by these two styles; a shape type would be a second container (and vector graphics, ThorVG, too big and slow for the board).
- Symbols are no property: a label's text holds them (`LV_SYMBOL_*`, FontAwesome glyphs the built-in Montserrat fonts carry) — the firmware needs nothing for them.
- The screen shown is kept by the module (`s_shown`) and read with SHOWN, watched on change by the app — no event of its own: a watch already sends only a change, and a read answers a client that comes later too; asking LVGL (`lv_screen_active`) was refused: it gives an object, not an ID, and the display's own blank screen is no object of the table.
