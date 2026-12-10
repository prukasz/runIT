# vm_core — the program runtime (for agents)

Component `components/vm/vm_core/`. The VM runs a program that the app compiles off-device and uploads: objects (typed data), accessors (paths to values), blocks (behaviour), executed as scan passes. This component is the **core** only: store, objects, accessors, the block layer, the supervisor, the loader, telemetry and retained values. The block types (the palette) are the separate component `vm_blocks` (VM_BLOCKS.MD): each block adds itself to the palette, and the core runs whatever is there.

## Layout

```
vm/errors/   the VM's errors, beside vm_core and vm_blocks and built by vm_core: vm_errors.h (ERR_VM_MAP, the tags of
             the core and the blocks, and the cold-path builders), vm_errors.c (their registration and the builders),
             errors_vm.json (the messages)
vm/events/   the VM's own events, on vm_core's include path: vm_events.h (VM_EVENTS: STATE, LOADED, HUNG, RECOVERED;
             vm_event_cause_e)
vm_core/
  store/     arena + the three registries
  obj/       objects, accessors, dynamic objects, copy / clone / link
  block/     block layout and API (vm_block.h), build + verify, helpers,
             vm_blocks.h/.c (the palette: VM_BLOCK_TYPE_DEFINE, a block's number and entry, its index, lookups)
  exec/      supervisor (vm_exec.c), program clock, pass statistics, events, runtime overrides
  loader/    load state machine, vm_wire.h (every wire record), vm_cursor.h (the bounds-checked read of a tail)
  sub/       telemetry subscriptions (vm_sub.c)
  retain/    retained values (vm_retain.c)
  router/    vm_router.c/.h, contract_vm.json: the remote interface (MODULE_ID_VM), the VM's constructor vm_start, the SAFE listener
```

Includes are by bare filename; every folder is on the include path (`CMakeLists.txt`). The component builds at `-O2` (hot path) and is linked `WHOLE_ARCHIVE` (tag registration).

## The model

A program lives in three ID spaces over one arena per program (`vm_store`; size and slot counts come with OPEN, `CONFIG_VM_STORE_MAX_POOL` caps it):

- **Objects** (`vm_obj.h`): a 4-byte head, the window of its last change (4 B, in memory only: the app's arena size counts both, `VM_OBJ_MEM_HEAD_SIZE`), a payload of one value or an array, an optional tag (name, up to 15 chars). Types `PTR U8 U32 I32 F B STR`. There is no struct type: a tree is a `PTR` array of child objects. Flags: mutable, retentive, usr_protected; the board's own: tagged, dynamic.
- **Accessors** (`vm_obj_access*.h`): a root object plus a chain of index steps: `LITERAL` (fixed position), `REF` (index read live from another accessor), `NAME` (child by tag). Every input pin and enable source is an accessor. At load the root must exist, and a fixed path (no steps, or one `LITERAL` on the root) is resolved once into the accessor's cache, or refused (`ERR_VM_ACC_UNKNOWN_ID` / `_OOB`): reading it is then a flag test and a copy (`vm_acc_resolve`). Any other path is walked when used (`vm_acc_walk`).
- **Blocks** (`vm_block.h`): `[cfg 16 B on the board][inputs: accessor*][outputs: object][enables: accessor*][state]`. `block_type` indexes the palette (`g_vm_block_types[]`), which gives the body, the optional load check, the pin shape and the state size.
- **Heap objects** (`vm_obj_dyn`): trees built at run time (a CLONE's copy; a block building a tree with `vm_obj_dyn_new` / `vm_obj_dyn_adopt`). ID = `VM_OBJ_ID_DYN_BIT` | slot, at most `CONFIG_VM_DYN_MAX` live. A small header in front of the object holds its slot and its owner. Ownership is a tree: a heap object hangs in at most one PTR cell, and losing that cell frees it with everything below it; sharing means copying (CLONE). Linking a tree into a cell checks it once (no owner yet, not containing the cell, at most `CONFIG_VM_DYN_MAX_DEPTH` heap levels: `ERR_VM_OBJ_OWNERSHIP`). Nothing else allocates after the load.

**A pass** (the supervisor task, `vm_exec.c`, `CONFIG_VM_EXEC_TASK_CORE`): latch the program clock, take the events of this pass, apply the runtime writes (overrides), run blocks `0..n-1` in upload order (a span owner, FOR, runs its range and the walk jumps past it), run the sample hooks, hand the retained values over. In the normal mode a pass starts every `VM_CLOCK_PASS_MS` (`1000 / CONFIG_VM_EXEC_PASS_HZ`, `vm_clock.h`; times the slow-motion factor), counted from the start of the pass before; a pass that overran its period is followed by the next after one tick, and the passes it missed are not run to catch up. A stepped pass is followed by one tick. The supervisor waits on its task notification, which `EXEC`, a program load and a stop give (`wake_supervisor`), so a new mode is seen at once, not at the end of the period.

**Hooks** (`vm_exec_add_hooks`, up to `VM_EXEC_HOOKS_MAX`, added at boot): a module that follows the program without being part of it gives a `sample` and a `reset`. `sample` runs on the VM task at the end of each pass and at each stop of block mode (the telemetry, `vm_sub_scan`; the screen bindings, vm_screen_adapter); it reads the objects and returns, never waits. `reset` runs under the program barrier when a program is dropped (`OPEN`, `RESET`, a failed load: the loader calls `vm_exec_hooks_reset`), before the op returns.

**The window of a change** (`vm_obj_touch`, `vm_obj_changed_since`): every object keeps the number of the window its value last changed in (`changed`), and `g_vm_pass` is the window open now. The VM closes it (`vm_obj_pass_close`) before each sample, so the hooks and the retained values after them all see the same changes. A write marks the object only when it changes it: the scalar store (a block's output, a user's write) and a copy compare the bytes first, so a block that writes the same value every pass marks nothing, but in an object whose every write counts (`every_write`, the head's last bit, the board's own and never on the wire: set by vm_screen_adapter on an `EVERY` binding's source, so a chart gets a point at each write; `vm_obj_write_counts`); a link marks the PTR (its value is its children), and `SET_DATA`, an override, ENO and a restored value mark what they write. Blocks never read it. A reader keeps the window open when it last looked (`from`, 0 at first: everything is new) and asks `vm_obj_changed_since(o, from)`: the telemetry per object, the retained values once for all, each at its own pace.

Rules everything else follows:

- **The client sorts, the board never does.** Block ID = execution order.
- **Every block is called every pass, and acts on every pass it is enabled** (`vm_block_is_enabled`): EN → do it. There is no hidden "new data" state: a value is a level, read as it is now. An event is a value too: a pulse that is on for one pass (EDGE, PERIODIC, ON_EVENT), wired to an enable; LATCH holds one until a later block acts on it. A block may itself skip work it already did (CLONE refills its copy in place while the shape stays the same).
- **Not acting = outputs kept, ENO off.** The routers (IF, SWITCH) write every output, 1 on the branch taken and 0 on the others: their outputs are enable gates.
- **`cfg.on_error`**: `STOP` drops ENO after a failed call (everything below it skips), `CONTINUE` leaves the flow; both report the error. Outputs are never retracted. A failure is the block's per-call bit `VM_BLK_RT_FAULT`; errors go out through `BLOCK_CALL` / `vm_block_report_error`, tagged with the block.
- **One report per episode**: a block that keeps failing with the same root cause reports the first failure only (`VM_BLK_RT_REPORTED`, the root tag folded into `cfg.err_key`); the repeats still fail the call (`on_error` acts) but are freed unreported, so the errors stream, the history and the device error policy see one record, not one per pass. A call that passes, another root cause or a start of the program (`VM_EXEC_NORMAL_MODE` / `SCAN_MODE` / `BLOCK_MODE`; the next pass clears every block) ends the episode.
- **Reporting is not the block's time**: a block's report (`vm_block_report_error`, or `vm_exec_report` from a body) goes through `vm_exec_report`, which pauses the block watchdog while `err_report` logs the chain to the console (tens of ms).
- **Everything from the wire is untrusted**: IDs, counts and lengths are checked before anything is stored. An ID that was never bound reads NULL; ID `0xFFFF` is refused (`ERR_VM_REG_OOB`), and an accessor cannot take a reference step to itself.
- **Block watchdog**: a block that runs longer than `CONFIG_VM_EXEC_BLOCK_WD_MS` is reported (`ERR_VM_EXEC_BLOCK_HUNG`) once; it stays quiet until one of its calls finishes within that time or the program starts again, so a block slow on every pass is one report. It is sampled by a `board_timer` (TIMER.MD), the program clock reads `board_time_uptime_us` (TIME.MD).
- **Pass statistics** (`vm_stats.c`): the pass count and the last pass's time (STATUS). `CONFIG_VM_PASS_PROFILE` (off by default) also times the phases of a pass and each block and logs, every 5 s, the block and pass times and the slowest blocks.
- **Run modes** (`vm_run_mode_e`, set by `EXEC`): normal (a pass every `VM_CLOCK_PASS_MS`), scan (one pass per `ONCE`), block (one block per `NEXT`), pause / resume, reset to start. In block mode the supervisor parks before each block, and at each stop it sends what the block before changed (the telemetry sample, once per stop) instead of waiting for the end of the pass; `STATUS` says which block the next `NEXT` runs (`next_block`: the one it is parked before, 0 between two passes). Time spent not running passes does not count for the program clock (`vm_clock.h`); so that stepping does not stop the timing blocks, each pass asked for (scan `ONCE`, a whole pass of `NEXT`s) adds `step_ms` of program time (SPEED, default `VM_CLOCK_PASS_MS`, a pass at full speed; 0 stands time still).

## Remote (`MODULE_ID_VM`, `vm_router.h`)

A request is `[MODULE_ID_VM][dir][op][payload]`: `dir` (`cmd_dir_e`, read 0 / write 1) picks the side of the op (a side the op does not have: `ERR_CMD_DIRECTION`). Ops never renumber. The ops are one table, `VM_OPERATIONS(X, P)` in `vm_router.h` (`cmd_table.h`), its handlers `ROUTER_WRITE` / `ROUTER_WRITE_TAIL` / `ROUTER_READ` (`router_table.h`). The table checks the size: a fixed payload of another size, or one shorter than its head, is `ERR_CMD_BAD_LEN {got, need}` and never reaches the VM. The records of a tail are read in `vm_router.c`, each bounds-checked; one cut short is `ERR_CMD_BAD_LEN` too.

| Op | Dir | Payload | Effect |
|---|---|---|---|
| `0x01` RESET | W | `cmd_none_t` | Unload everything; leaves the VM stopped |
| `0x02` OPEN | W | `vm_wire_open_t` | Replace the program with an empty one of this size (fail closed) |
| `0x03` ADD_OBJECTS | W | `vm_wire_count_t` n, n × (`vm_wire_obj_t`, name) | Create + bind objects |
| `0x04` DATA | W | `vm_wire_count_t` n, n × (`vm_wire_data_t`, data) | Stopped: load values and PTR links. Running: a runtime write, applied at the next pass start |
| `0x05` ADD_ACCESSORS | W | `vm_wire_count_t` n, n × (`vm_wire_acc_t`, steps) | Create + bind + pre-resolve |
| `0x06` ADD_BLOCK | W | `vm_wire_block_t`, pins, state | One block per frame, in execution order |
| `0x07` SUBSCRIBE | W | `vm_wire_count_t` n, n × `vm_wire_sub_t` | Telemetry for those objects; 0 clears, more than `CONFIG_VM_SUB_MAX_SUBSCRIBERS` is `ERR_RANGE` |
| `0x08` EXEC | W | `vm_wire_exec_t` | `vm_exec_command_e` (scan, once, block, next, rewind, normal, pause, resume, reset, ack fault, forget retained) |
| `0x09` SPEED | W | `vm_wire_speed_t` | Slow motion (debugging aid): `factor` and the `step_ms` of stepping, both always sent |
| `0x0A` STATUS | R | `cmd_none_t` | Answers `vm_wire_status_t`: run mode (`vm_run_mode_e`), load state, `ready` (loaded and complete: EXEC can start it), the latched fault (device and root tag, meaningful only while latched), slow-down, pass count, last pass time, arena bytes used, `next_block` (the block the next `NEXT` runs in block mode, `0xFFFF` otherwise). At any time |

**Load order**: RESET or OPEN, ADD_OBJECTS, DATA (initial values, PTR links), ADD_ACCESSORS, ADD_BLOCK one by one, then EXEC. The first start checks the program is complete (`vm_loader_verify_complete`).

**Fail closed**: any failing load op (OPEN to ADD_BLOCK, and the first start) discards the whole program (`vm_loader_abort`): the cause comes back wrapped in `ERR_VM_LOAD_ABORTED {packet = the op}` and the upload restarts at OPEN. Nothing is rolled back piecemeal. A frame shorter than its head is refused by the table before the loader sees it: the program stays, the slot it would fill stays empty, and the first start discards the program (`ERR_VM_LOAD_INCOMPLETE`).

**While running**: ADD_OBJECTS, ADD_ACCESSORS and ADD_BLOCK are refused and leave the program as it is; DATA is a runtime write (`vm_override`, a ring of `CONFIG_VM_OVERRIDE_BUF_SIZE` bytes) applied at the next pass start, refused for a `usr_protected` object; OPEN replaces the running program.

The object head on the wire is an explicit 4-byte layout (`vm_wire_head_t`, `vm_wire_head_pack` / `_unpack`): u16 payload size, type | name length << 4, flags `VM_OBJ_F_*` (mutable 0, tagged 3, retentive 4, dynamic 5, usr_protected 6; bits 1, 2 and 7 sent as 0, ignored when read). Only mutable, retentive and usr_protected are taken from the wire; tagged and dynamic are the board's.

### Telemetry is the same command

`vm_sub.c` sends the telemetry out of the port `VM_STREAM` of the data matrix (`DATA_MATRIX_PORT(DATA_MATRIX_PORT_MODULE, MODULE_ID_VM)`, out only, registered by the VM's constructor): a PUSH `[hdr PUSH, MODULE_ID_VM][op][u8 count]{records}`, the op and the records those of this router (the packet is a write of it without the direction byte):

```
values        [hdr PUSH, MODULE_ID_VM][0x04 DATA][u8 count] count × (vm_wire_data_t, data)
heap objects  [hdr PUSH, MODULE_ID_VM][0x03 ADD_OBJECTS][u8 count] count × (vm_wire_obj_t, name)
```

Where it goes is its links (`app/runit`: to the sub-port `MODULE_ID_VM` of the app's sessions). With no link from the port nothing is sampled, so a link made later gets every change since. A frame a linked line loses (a busy one) counts as sent, as a watch's entry does (SYS_WATCH.MD): its objects go again at their next change.

So the board writes values out in the format the app writes them in, and the app parses both directions with one decoder. The record structs are shared (`vm_wire.h`), the key and ops are the same constants (`MODULE_ID_VM`, `VM_OP_*`).

Sending: only objects whose value changed since last sent (the window of a change; a heap object's header by a hash of it), everything once after a subscribe; sampled at the end of every pass, and in block mode also at every stop before a block (`block_gate` in `vm_exec.c`, once per stop), so a stepped program shows what each block did; an object larger than a frame is split by `start_idx`. A heap object is described before any value that refers to it. Limits: `CONFIG_VM_SUB_MAX_SUBSCRIBERS`, `CONFIG_VM_SUB_MAX_TRACKED` (subscribed objects plus everything reachable through their PTR children; past it `ERR_FULL`, reported once), `CONFIG_VM_SUB_MAX_FRAME_LEN`.

## Integration

| Part | How |
|---|---|
| Errors | Module `MODULE_ID_VM`: one `ERR_VM_MAP` in `vm/errors/vm_errors.h` for the core and the blocks, its messages in `vm/errors/errors_vm.json`. A bad argument, a NULL, no memory, a value out of range and a full table are the core tags (`ERR_BAD_ARG`, `ERR_NULL_PTR`, `ERR_NO_MEM`, `ERR_RANGE` by `ERR_CHECK_RANGE`, `ERR_FULL`). An error that ends where it is raised is `err_report(ERR_NEW(…))`; a block's goes through `BLOCK_CALL` / `vm_block_report_error` / `vm_exec_report`. The ID constants (`VM_ID_NONE`, `VM_OBJ_ID_DYN_BIT`) are in `obj/vm_obj.h`, the wiring points of a bad reference (`VM_REF_KIND_*`) in `block/vm_block_build.h` |
| Fault latch | `vm_exec_fault_latch(u16 device, u32 root_tag)`. A critical device error reaches the VM as the board's SAFE with the reason FAULT (below): the VM latches the device (SAFE's source) and stops; `EXEC` ACK_FAULT clears the latch |
| Actions | `vm_exec_request_action(u32 id)` calls `sys_actions_request` (queued, run on a router task, never inside a pass); the VM sits above sys_actions |
| Events | One wildcard `sys_event` subscription (`vm_event_init`, queued, `CONFIG_VM_EVENT_DEPTH`) fills the per-pass queue, only while the loaded program has an `ON_EVENT` block (the loader turns it on, `vm_event_listen`; a load turns it off): a program that reads no event queues none, so a burst (a safe stop suspends every device, an event each) drops and reports nothing. An event lives exactly one pass; `ON_EVENT` matches the snapshot with its filter, a `sys_event_key_t` (tag, source, channel), by the rule of a subscription (`vm_event_matches`: `sys_event_match`; `SYS_EVENT_ANY_NOTIFY` matches nothing, the snapshot keeps no flags). A full queue drops the event; the first pass of a run of passes with drops reports them as `ERR_VM_EVENT_OVERFLOW` (count and the last source), the next only after a pass without a drop. Only this board's events: another board's reach it only as a remote device's, by its alias (SYS_EVENT_STREAM.MD) |
| Own events | `vm/events/vm_events.h` (module `MODULE_ID_VM`, lane SYS, all deferred; `contract_vm.json` "events"). **STATE** {cause}: the VM task compares the mode before each pass and each idle tick with the one it told last (`publish_state`: a STEP is SCAN, a BLOCK_STEP BLOCK) and publishes the new one, channel the mode; the cause is the last one noted (`vm_exec_note_cause`: EXEC notes COMMAND, a fault latch FAULT, the loader LOAD, SAFE SAFE), back to COMMAND once told. **LOADED** {gen}: after every OPEN and RESET (the loader, also a failed OPEN: the old program is gone). **HUNG** {block}: the watchdog's report of a block (`wd_sample`, beside `ERR_VM_EXEC_BLOCK_HUNG`); **RECOVERED** {block}: that block's next call within the limit (the pass) |
| Telemetry | `data_matrix_push` out of the port `VM_STREAM`; data `[op][count]{records}` (above) |
| Retained values | One record (`vm_retain.c`) on `nvs_store` (partition `nvs`, namespace `vm`, key `retain`), its newest copy in RAM: read at boot, captured from the program, written by the retain task when it changed. Kept by name (a retentive object must be named), type and size; captured every `CONFIG_VM_RETAIN_PERIOD_S` when a retentive object changed since the last capture, on teardown (RESET, OPEN) and in the safe state (SAFE, below); restored from RAM on the first start after a load, which makes the record that program's (the values under names it does not have are dropped, so the board's stored project, started at boot, replaces those of another program); `EXEC` RETAIN_CLEAR forgets them. A program retaining more than `CONFIG_VM_RETAIN_MAX_BYTES` is refused at load |
| Palette | `VM_BLOCK_TYPE_DEFINE` in each block file adds its type (a pointer to it, the number inside) to the linker set `vm_block_types` (`linker_set.h`, `vm_core.lf`), like `SYS_DEVICE_TYPE_DEFINE`: a type defined twice fails to link. The number is an argument of the definition (one outside the palette fails to compile); no list of the numbers exists, and the core names no block (`.events` says a type reads the board's events, which the loader then queues). The VM's constructor indexes the set by number into `g_vm_block_types[VM_BLOCK_TYPES_MAX]` (`vm_block_types_init`, which asserts no two share one), which a pass reads. The blocks are in `vm_blocks` |

## Boot and safe state (RUNIT.MD, SYS_SYSTEM.MD)

The VM starts in its constructor (`vm_start`, `vm_router.c`, before `app_main`): the palette, the event subscriptions, telemetry's port, the supervisor task. Its retained values are read at boot by `vm_retain_init` (RUNIT.MD), after `nvs_store_init`. The supervisor task runs before that: it saves nothing until a program has started (retain is off before), and no program loads before the boot of the project.

**Safe state:** `vm_start` subscribes `on_safe` (`vm_router.c`) inline to the board's SAFE (`sys_system_events.h`), which `sys_system_enter_safe_state` publishes before it suspends the devices, whoever enters it (STOP, the dead-man, the power manager, the device policy). `on_safe` only asks for a save of the retained values (`vm_exec_request_retain_save`) and for the stop (`vm_exec_request_stop`; reason FAULT: `vm_exec_fault_latch` with SAFE's source as the device, which requests it too) and never waits for either: it runs on the task that enters the safe state, and the pass may be inside a device op that waits for that task. The pass ends at the next block boundary; a block's write that comes after the sweep reached its device is refused (`ERR_DEV_SUSPENDED`). Then the VM task, with no pass running, takes the program lock (as a load does) and saves the retained values as the stopped pass left them (`vm_retain_save_stopped`); a VM already stopped or frozen saves at once. The program stays loaded and stopped after SAFE_LEAVE: `EXEC` starts it again.

## Open

- **Palette:** blocks for the own operations of the other devices (VM_BLOCKS.MD "Not yet written"); "run once at start" as an explicit block option.
- **A message block (JSON in, a heap tree out):** not written. The core is ready for it: the block builds the tree with `vm_obj_dyn_new` / `vm_obj_dyn_adopt` and links the root into its output's cell (`vm_obj_link_direct`); other blocks read it by name (`msg["key"]`) or position (`msg[i]`) through accessors the app keeps walked (a `dynamic` folder). Mapping decided: a number is `F`; an object is a `PTR` with named children (keys up to 15 characters); an array of numbers is one `F` array; a 2-D array is a `PTR` of 1-D arrays; a string is `STR`. Open: `null` and empty values (an object cannot be empty: probably an unwired cell).
- **Retained values as a record:** a snapshot as `DATA` frames in a record would make readback symmetric with the rest; for now a plain NVS blob.
- **Start with no program:** `EXEC` normal on an empty VM succeeds (`vm_loader_verify_complete` checks only an open program) and runs zero blocks. Undecided whether this should be an error.
- **Data in:** the port of `MODULE_ID_VM` is output only (no `in`): nothing reaches the program from the data matrix, only `DATA` commands through the router. No general input (a provider's bytes, another board's values, a watch) for a block yet; the port is not among a board session's sub-ports either (`k_slave_subs` / `k_master_subs` in `app/runit`), so a slave's telemetry does not go up the tree.
- **Telemetry per session:** one subscription list for the board: a SUBSCRIBE from one session replaces another's, and every linked session gets the same stream (`sys_watch` sends to the session that added the watch). The telemetry goes in the BLE session, not on the raw telemetry characteristic (which carries the watches): undecided.
- **Two tags for one case:** `ERR_VM_OBJ_NOT_PTR` (object layer) and `ERR_VM_ACC_TYPE_MISMATCH` with `expected` PTR (accessor layer) say the same; the NULL checks of internal C calls (`ERR_NULL_PTR`) are many, against "validate once" (conventions.md).
- **Fault latch:** the latch at SAFE (reason FAULT) has root tag 0 (`ERR_VM_EXEC_FAULT_LATCHED` names no cause): SAFE carries no error.
- **Program generation:** LOADED's `gen` is not in STATUS, and the VM's API takes no generation: a read between a load and its LOADED can reach the new program's objects.
- **Pass overrun:** no limit on a whole pass (only the block watchdog), so no event for a pass that takes too long.
- **Lost answers:** a request now and then gets no answer on the USB-Serial-JTAG link (about twice in 1500 requests, not repeatable); no cause found.

## Tests

**Host** (`host/`, no board: `python test_host/run.py vm_core` from `runit-esp/`): the VM built for the PC, where a pointer is 8 bytes (a `PTR` element, the block header and the accessor are wider than on the board; `VM_PTR_32` in `vm_obj.h` keeps the board's size asserts). `vm_host.h` (shared with `vm_blocks`) builds a program as the app does and loads it through the router, runs one pass per `ONCE` on the VM's task (`host_ms`), reads the objects where they live and catches the errors, the events and the telemetry. `test_vm_core.c`, with blocks of its own: the frame sizes and the load (fail closed), the modes (normal, pause, slow motion, scan / ONCE, block / NEXT), enables and ENO, one report per episode, on_error, program time, accessors (literal, name through a `PTR` cell), a protected write, a value's change window (the same value again marks nothing, but in an `every_write` object; a runtime write and its copy do; ENO only when it turns), a module's hooks (sample each pass, reset with the program, the limit), telemetry, retained values, the events, the safe state and the fault latch.

**Board**: `.claude/skills/runit-esp/scripts/vm_suite.py` (`--port COM9`, runs on the PCB; `--only`, `--list`, `--skip-hw`): the wire (every op truncated and malformed, the direction byte, fail closed, IDs), objects, accessors, supervisor modes (scan / ONCE, block / NEXT, pause, restart, speed) and what STATUS reads of them, runtime writes and the override ring, telemetry (limits, split objects, trees, a frame as a command), retained values, loads and limits, and every block (VM_BLOCKS.MD "Tests"). Not covered on the board (the host suite has them): the stop at SAFE (STOP while a program runs) and a latched device fault (SAFE with the reason FAULT). Not covered: the heap-object limit (`CONFIG_VM_DYN_MAX`), BLE as the telemetry transport.
