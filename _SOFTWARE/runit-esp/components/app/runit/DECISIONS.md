# app/runit: decisions

- A module with no logic at boot (its task, its port, its subscriptions, its hooks, its timer) starts in its own constructor (the router, the VM, the screen adapter); `runit_start` keeps only what reads NVS (`nvs_store_init`, `board_id_init`, `sys_actions_init`, `sys_board_init`, `vm_retain_init`), the composition (`runit_data_matrix_setup`), the error sink and the boot of the profile and the project — a constructor's failure aborts and their order is unspecified, so nothing that can fail at run time or needs another file's object goes there (refused: every init explicit in `runit_start`).
- `sys_log_init` stays in `runit_start` — in a constructor it would take ESP-IDF's log before the scheduler runs.
