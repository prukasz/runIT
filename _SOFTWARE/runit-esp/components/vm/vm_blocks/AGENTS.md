# vm_blocks

Spec: `VM_BLOCKS.MD` (this folder). The runtime: `../vm_core/VM_CORE.MD`. One user guide per block: `<name>.md` next to its code.

- Every change in this folder is followed by an edit of this file, if it is needed.
- The block type numbers (`VM_BLOCK_TYPE_DECLARE` in each block's source), the state structs (sizes pinned by `_Static_assert`, `vm_block_device_data_t` 56 B), the pin order and the option bits are program format: an uploaded program holds them. Do not renumber or re-layout them; new fields go at the end and change `state_len`.
- Every block has a `block_<name>.json` (schema `templates/vm-block.schema.json`) and a `<name>.md`. Changing a block's pins, state, options or behaviour changes both: update the descriptor and the guide with the code, then run `sh templates/sync.sh` (validates, checks `wire_id` and `state_len` against the code, refreshes `runit-app/generated/blocks/`). Commit with `--check` green.
- The `<name>.md` guides are for the user of the block: what it does, its pins and settings, its behaviour. No C names, no wire details.
- A block adds itself to the palette with `VM_BLOCK_TYPE_DEFINE` at the end of its `.c`. The shape (`min_in` .. `required_in`, `state_len`) is checked at load by `vm_block_verify`; the body never re-checks it. Private state is checked once in `.check`.
- A body runs every pass and acts on every pass it is enabled (`vm_block_is_enabled`): EN → do it. Not acting keeps the outputs and turns ENO off; only IF / SWITCH write 0 to their other outputs (gates). A block may skip work it already did, as long as its outputs end up what acting would give.
- A body does not allocate, block or touch flash. Device calls go through `BLOCK_CALL`, so a failure is reported with the block.
- A block's error tag goes into the VM's one map, `../errors/vm_errors.h` (`ERR_VM_MAP`), with its message in `../errors/errors_vm.json`; a generic case takes the core tag (`ERR_RANGE`, `ERR_BAD_ARG`, ...).
- Device blocks: one table per contract over the shared engine (`device-contract/vm_block_device.c`). A `_Static_assert` per row ties the fields to the contract's argument struct. Contract blocks depend only on the `sys_*` contract headers (their components in `REQUIRES`); a device's own ops go to `device-custom-block/<chip>/`, which never includes the driver: it defines the ops it uses by the driver's symbols and numbers (`#define OWN_<DEVICE>_OP_<NAME> SYS_DEVICE_OWN_OP(0x..)`), and a change of the driver's table is followed by the block's (the app's catalog test fails until it is).
- A new block goes into `CMakeLists.txt` (`SRCS`, `INCLUDE_DIRS`); the component is `WHOLE_ARCHIVE` and builds at `-O2`.
- New behaviour gets a host test (`host/test_vm_blocks.c`, a logic block) and, for a device block or what the board matters for, a case in `.claude/skills/runit-esp/scripts/vm_suite.py`. A new logic block goes into `host/host_test.json` too.
