# sys_screen — decisions

- The types' and properties' tables are a file of their own (`sys_screen_props.c`), apart from the checks — one table says what each property takes, and a module that packs a value (vm_screen_adapter) and its host tests use it without the rest of sys_screen.
- Position and size are four scalar properties (`X`, `Y`, `WIDTH`, `HEIGHT`), not pairs — changing one coordinate or dimension from the VM leaves the other as created, and every bindable property is a single value.
- `sys_screen_prop_size` is the one way out of the tables — the tables stay private, so a new column never reaches another module.
