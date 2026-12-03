# vm_core

Spec: `VM_CORE.MD` (this folder). The palette: `../vm_blocks/VM_BLOCKS.MD`.

- Every change in this folder is followed by an edit of this file, if it is needed.
- The module number `MODULE_ID_VM`, the op numbers (`VM_OP_*`, 0x01 RESET to 0x0A STATUS), the records in `vm_wire.h` (layouts pinned by `_Static_assert`), the wire object head (`vm_wire_head_t`, flag bits), the side and the value type of each op (`VM_OPERATIONS` in `vm_router.h`), `vm_exec_command_e`, the block type numbers in `block/vm_block_ids.h` and the error tags in `ERR_VM_MAP` are wire format: do not renumber or re-layout them. New ones go at the end; a removed block number stays unused.
- Changing an error tag, a `#ref-*` enum (`//@alias` comments) or a `#@limit` Kconfig option requires an update in `templates/`: run `sh templates/sync.sh` (regenerates `enums.json` / `errors.json` / limits, refreshes `runit-app/generated/`, validates). Commit with `--check` green.
- The core knows no block: never include a `vm_blocks` header here. A block type is only what `g_vm_block_types[]` holds.
- A telemetry frame is a command of this router without the direction byte (`[MODULE_ID_VM][DATA | ADD_OBJECTS][count]`). A change to a record changes both directions: keep `vm_router.c`, the loader and `vm_sub.c` on the same `vm_wire.h` structs.
- Everything from the wire is untrusted: check IDs, counts and lengths before storing. A failing load op goes through `vm_loader_abort(err, VM_OP_*)` (fail closed); a running program is never changed by ADD_*, and DATA while running goes through `vm_override`.
- The hot path (pass, accessors, block helpers) does not allocate and does not block. Only heap-object builders allocate (`vm_obj_dyn`: CLONE, a block building a tree); a heap object hangs in one cell at most (a tree), so sharing is a copy. Flash writes (retained values) run on the retain task, never on the VM task.
- There is no freshness: a block acts on every pass it is enabled, and an event is a one-pass pulse value (VM_CORE.MD "Rules"). Do not add hidden per-pass state that a block reads instead of a value.
- A block never keeps a pointer to a heap object (`vm_obj_dyn`) in its state across passes: the tree may be replaced and freed by the next pass. Read it through its accessor every time.
- Actions are requested (`vm_exec_request_action`), never run inside a pass.
- One error map for the VM, `vm/errors/vm_errors.h` (the core's and the blocks' tags; the folder is beside both components, built by `vm_core`), its messages in `vm/errors/errors_vm.json`; no tag of the VM for what a core tag says (`ERR_BAD_ARG`, `ERR_NULL_PTR`, `ERR_NO_MEM`, `ERR_RANGE`, `ERR_FULL`) and no alias of an error macro. Only errors go in that folder. An error that ends where it is raised is `err_report(ERR_NEW(…))`; block errors go through `BLOCK_CALL` / `vm_block_report_error` (one report per episode, VM_CORE.MD) or `vm_block_emit(ERR_NEW(…))`, so they carry the block and the watchdog does not count the reporting. A block never calls `err_report` itself.
- The component builds at `-O2` and links `WHOLE_ARCHIVE` (the error tags register from a constructor): keep both in `CMakeLists.txt`.
- New behaviour gets a host test (`host/test_vm_core.c`) and, where the board matters, a case in `.claude/skills/runit-esp/scripts/vm_suite.py`.
- The code builds for 4-byte pointers (the board) and 8-byte ones (the host tests): a width or alignment is `sizeof(void*)` / `vm_type_width`, never a literal 4 for a pointer; the board's sizes are asserted under `VM_PTR_32`.
