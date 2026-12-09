# The VM engine (for agents)

`runit-app/src/engine/`: everything an app needs to build on the runIT VM, with no UI, no DOM and no connection: the block palette, the user's variables and paths (accessors), block wiring, execution order, and the compiler that turns a project into the frames the board loads. Written from the firmware (`runit-esp/components/vm/`) and `generated/`.

```ts
const engine = createEngine()                       // bundled descriptors; new Engine({definitions, limits, codecs}) for your own
const result = engine.compile(project)              // { ok, diagnostics, frames, ir, arena, ids, order }
if (result.ok) await loadProgram(link, result.frames)                  // OPEN, objects, values, accessors, blocks (src/backend/BACKEND.md)
```

A `Project` is `{ variables, blocks }`, plain data. The engine holds neither a project nor a connection: data in, data out.

## Layout (dependencies point down)

| Module | What it is |
|---|---|
| `wire/` | `format/`: the wire format: object / accessor / block records (`records.ts`), the program (`program.ts`), value encoding (`codec.ts`, `bytes.ts`), types and the numbers firmware publishes (`types.ts`, `definitions.ts`). `load/`: how the board takes it: batching into frames (`frames.ts`), run-time writes and the telemetry reader (`runtime.ts`), the arena the board will use (`arena.ts`), what it refuses at load (`check.ts`), limits and the frame arithmetic (`limits.ts`). `format/bytes.ts` holds the UTF-8 and little-endian helpers; `load/frames.ts` `dataRecords` makes the data records of a load and of a run-time write. |
| `generated/` | The one place that reads `generated/`: the wire numbers (`wire.ts`; `enumValue`: a symbol of an enum group, thrown when it is not published, the backend's too), the board's limits (`limits.ts`) and the descriptor files (`index.ts`, Vite globs). Everything else takes parsed data as arguments. A firmware with no VM (no `contract_vm.json`, no `#@limit`) gives the engine no wire numbers (`Engine.wire` is undefined: `compile` checks a program and builds no frames, the frame builders throw) and leaves it its default limits. |
| `catalog/` | The block palette. `fromGenerated.ts` is the only file that knows the descriptor format (`vm-block` v3): it resolves enums, and a device variant's contract / device command into the variant's fields (the arguments), pins and outputs. A command has a read side, a write side or both: the variant runs the one its `dir` names (or the only one); a read's outputs are what it answers without the key it echoes (a mirror read answers the pin first: the board hands the block what follows). `shape.ts` gives the pin shape the board checks (`shapeOf`). `layouts.ts`: where the values sit in a device block's state (the descriptor does not describe the struct). |
| `model/` | The project, one folder per subject. `variables/`: `variables.ts` (tree of values, folders, references; edits return a new tree) and `layout.ts` (variables as objects: ids, flags, initial data). `paths/`: `paths.ts` (accessors as the user sees them; format, resolve, the name scanner `parseDraft` reads with) and `pathBuilder.ts` (the accessor builder, below). `program/`: `program.ts` (`BlockInstance`, `Source`), `pins.ts` (groups expanded), `pointers.ts` (pointer outputs, below), `diagnostics.ts`. `blockTitle` is a block's name as people read it (its own, else the type's, numbered when two read alike). |
| `graph/` | `arrange.ts`: execution order (wiring, then the user's order), gates, feedback, loop bodies made contiguous with their spans. |
| `expression/` | The formula component of the expression blocks (below). Depends on `catalog` types and the generated enums only; `compiler/` uses it. |
| `compiler/` | `compile.ts` (the pipeline), `accessors.ts` (paths to accessors); `block/`: a block's state bytes (`state.ts`, `values.ts`) and the codecs (`codecs.ts`: the extension point, `expressionCodec.ts`: the formula editors); `runtime.ts`: writing and reading variables of a compiled program. `ids.outputs`: per block the object of each output and of its enable-out. |

## Expressions

A built-in component, no UI. `engine.expression('expr')` is the formula language of that block (`undefined` for a block that is not a formula block). Which opcodes a block speaks is in its descriptor: `opcodes: { enum, constant }` names the published enum (`vm_expr_op_e` / `f32` for `expr` and `if`, `vm_bit_op_e` / `u32` for `expr_bit`); the opcode numbers, aliases and descriptions are read from that enum of `generated/common/enums.json`, so an opcode added in C reaches the block's language with no descriptor or engine change (the stack effect and the operator syntax of a new one are added in `expression/syntax.ts`). A block with `opcodes` gets the codec of its `editor` automatically; its `editor_default` (if and expr: `in0`) is the text a new block starts with (`BlockType.editorDefault`).

```ts
const f = engine.expression('expr')!
f.operators; f.functions; f.constants         // what an editor lists: symbol / name, opcode, arity, precedence, the firmware's description
f.tokenize('min(in0, 2) > 1')                  // { tokens: [{kind, text, from, to}], error? } for colouring
const r = f.compile('in0 * 2 + in1', 2, (pin) => wired[pin])   // { ok, formula: {constants, code, depth, inputs} } | { ok: false, error: {message, from, to} }
f.state(r.formula)                             // the block's state bytes
f.decompile(state)                             // { ok, text } | { ok: false, reason }: RPN back to text
```

The text is infix with C-like precedence (float: `+ - * / mod % ^ == != < <= > >= and && or || xor not ! ?:`, `true`, `false`, `pi`, `e`; bit: `| ^ & << >> >>> ~`, hex and binary numbers) and `inN` for input N; every opcode that takes stack operands is also a function by its alias or opcode name (`min(a, b)`, `rol(a, 8)`). It compiles to RPN: operands first, `IN` / `K` with one operand byte, constants deduplicated, the stack depth checked against the board's 16. `decompile` prints with the fewest brackets and reads back as the same bytes. In a project the formula is `BlockInstance.editor = { text }`; the codec reports `expression-empty` / `expression-error` (with the character range) as diagnostics.

## The accessor builder

No UI and no engine of its own: it sits on `resolvePath`, so an editor sees exactly what the compiler and the board will. A path is edited as a `PathDraft` (the root variable and a chain of steps; a position read at run time may still be an empty slot).

```ts
const { draft, problem } = parseDraft(tree, 'table[se')   // tolerant: reads what it can of half-typed text, problem = { message, at }
inspectDraft(tree, draft)       // { resolution (what it names or why not), empty slots, complete }
nextSteps(tree, draft)          // children of the folder reached (by name and by position, dimensions), or the positions of an array
rootOptions(tree)               // top-level variables with their shape and one `[]` per dimension
positionOptions(tree, 'se')     // single numbers anywhere in the tree whose path matches: what a slot can read
appendStep / replaceStep / cutSteps / setRoot / draftForVariable    // edits return a new draft
formatDraft(tree, draft)        // text with names; an empty slot is `[]`
toPath(draft)                   // the `ObjectPath` the compiler takes; undefined while a slot is empty
```

An empty slot stands for the first entry while the draft is inspected, so what follows it can still be offered. `dimensionsOf` / `shapeText` read arrays of one to three dimensions (a value array, a folder of equal rows, of such matrices).

## Run time: writing and reading variables

`engine.write(result, [{ variable, value, element? }])` gives the frames of a runtime write (`DATA` on a running program, applied at the next pass; refused for a `usr_protected` object); a long value is cut between elements to fit the frame. `engine.telemetry(result)` gives a `TelemetryReader`: `read(frame)` takes the data of a PUSH of the stream `MODULE_ID_VM` (`[DATA][count]…`, the same records a write is made of; a frame the board sends, so it has no router key or direction byte) and returns `{ values, objects }`; a value has its object id, first element, bytes, type, decoded `value` and the user's `variable`. A heap object the board creates is announced (`ADD_OBJECTS`) before its values and the reader remembers its type. Checked against frames captured from a board.

`engine.watch(result)` (`compiler/watch.ts`, `watchPlan`) is what to SUBSCRIBE to: the blocks' When done, every variable, then every block output (the block's own objects included, the first left out when the board takes no more). A program compiled with `allEnableOuts` has a When done object for every block (without it only those something reads). The plan holds the ids within the board's limits (`subscribeMax`, and `subscribeTracked`: the objects its folders reach, which the board follows 8 levels deep, so a folder is one id), the flow first; `dropped` counts what did not fit. `targets` names what each object stands for: `variableKey(id)`, `outputKey(block, n)`, `doneKey(block)` (a block that writes a variable has both of its names on the one object).

## How a project becomes frames

1. Variables are checked and laid out as objects (ids `0..n-1`, depth-first). A folder is a pointer object over its children, a reference one over its target; an empty folder has no object.
2. Blocks are arranged: a block runs after what it reads (outputs, enable-outs, variables a block writes); a loop block is followed directly by its body (everything gated by its enable-out and what depends on it, but for a block whose Run when comes from outside the loop, e.g. a branch reading what the body wrote: it runs after the loop, when its own gate fires, and so does what depends on the loop only through it) and carries `[start, end)` in its state.
3. Each block gets the objects it writes: every output, wired or not (a screen, the live view or the debugger may read any), the variable the user named for it, else an object of its own (bool for flow, i32 for int, f32 for float; `usr_protected`); and one for its enable-out when something reads it.
4. Every reading pin becomes an accessor. A path is **folded into its root** where the walk is the same every time (`motors[1][2]` is root = the object of `motors[1]`, step `[2]`: the board's fast path), but not through a folder a `cell` pin names (clone re-links it), nor through a folder or reference marked `dynamic` (known only at run time), nor past a run-time position. Below such a container a name stays a `NAME` step (the board finds the child by its tag), and a step the project cannot follow is no error: `resolvePath` gives an `unchecked` target (type unknown) and the board checks it. Identical accessors are made once; an accessor a path reads is made before it (the board needs it loaded).
   A **pointer output** (a pin with `element_of`, iterate's Item) is a reference to the element of the input it names, never a copy (`model/program/pointers.ts`, `pointerTarget`). Over an array of objects the block links its cell to the element each turn: a pin reading it goes through the cell, `item[0]`, and on along the output source's `steps` (`Item.x`; checked against every entry the array holds, `resolveInside`; a name a `NAME` step, a folder position a literal when every entry has it at one place). Over an array of numbers there is no object to link: the pin reads the array at the output `position` names (`array[@index]`, a `REF` step to Index), the number itself, written in place.
5. State is encoded (its length is the descriptor's `state_len`): a core block's fields at their offsets, a loop's span, a formula by its codec; a device block as `vm_block_device_data_t` (56 bytes): device id, op, idle op, the side of op (`dir`, byte 7: `cmd_dir_e`), `k[]` constants (the bits of a float for a scaled argument; a block's scale over a contract argument divides the argument's min / max / step, so the range is checked in the block's unit: drive -100..100 %, not ±4095 steps). `op` is the u16 the firmware builds: `(contract_id << 8) | n` for a contract command, `0xFF00 | n` for a device's own command, never the bare `op` of the descriptor.
6. The program is held against `wire/load/check.ts` (the loader's rules), then framed to fit the board's frame (`wire/load/limits.ts`); a record that cannot fit one is an error (`ERR_ROUTER_FRAME_LEN`). **A mistake in a project is a diagnostic, never a thrown error**; a program with any error has no frames.

## Where each fact comes from

| Fact | Source | Held against it by |
|---|---|---|
| Op ids, enum values, flags | `generated/common/enums.json`, `generated/services/contract_vm.json` | `wire/frames.test.ts` (against the firmware's own numbers) |
| Record layouts, arena rules, load checks | `runit-esp/components/vm/vm_core/loader/vm_wire.h`, `obj/vm_obj.h` (an object's bytes in memory), `store/vm_store.c`, `block/vm_block_build.c`, `loader/vm_loader.c` | `vm-golden.json` frames byte for byte; the arena test replays the allocator |
| Blocks: pins, fields, offsets, variants | `generated/blocks/block_*.json` | `catalog.test.ts` parses each block's `VM_BLOCK_TYPE_DEFINE` / `VM_DEVICE_BLOCK_DEFINE`: the pin shape must equal the C |
| Device block ops and arguments | `generated/contracts/*.json`, `generated/devices/*.json` | `catalog.test.ts` (every variant resolves; the op code equals `SYS_DEVICE_OP` / the driver's `SYS_DEVICE_OWN_OP`), `palette.test.ts` (every variant compiles) |
| Block numbers and state sizes | `wire_id`, `state_len` of `generated/blocks/block_*.json` | not written by hand: `templates/generate_bundle.py` reads them from each block's C definition |
| Device state layout | `catalog/layouts.ts` | `catalog.test.ts` lays out `vm_block_device_data_t` from `vm_block_device.h` |
| Expression opcodes and stack effects | enums + `vm_expr_ops` / `vm_bit_ops` in `vm_expr_core.h` | `expression.test.ts` compares the table to the header and runs formulas on a reference stack machine; `language.test.ts` covers the per-block language, tokens and the decompile round trip |
| Telemetry and run-time writes | `VM_CORE.MD` "Telemetry is the same command" (`vm_wire.h` records) | `tests/hardware/l-vm.hw.test.ts` runs a program on a board and reads a variable out of its stream |
| Limits | `generated/common/limits.json`: the options marked `#@limit` in the components' `Kconfig.runit`, with the values the firmware is built with (`templates/generate_limits.py`); the frame size `CMD_FRAME_MAX` from `enums.json` (group `cmd_frame`) | `limits.test.ts`: the file equals `runit.config`, the frame size `cmd.h`, `DEFAULT_LIMITS` equals the files |
| Frame size | `CMD_FRAME_MAX` (`cmd.h`, group `cmd_frame` of `enums.json`) less the frame's header room `CMD_HEAD` and `[key][dir][op]` of a VM command | `limits.test.ts` reads `CMD_FRAME_MAX` and `CMD_HEAD` from `cmd.h`. The same on every link, so not an option of `createEngine` |

## Extending it

- **A new block:** a `block_<name>.json` in the firmware next to its source and `sync.sh`: it appears in the catalog with no engine change. A block whose data grows with what the user wrote has `state_variable` and a codec for its `editor`.
- **A new editor:** `createEngine({ codecs: [{ editor: 'my-editor', encode(ctx) { ... } }] })`; the block descriptor names it in `editor`, the user's data lives in `BlockInstance.editor`.
- **Another board:** its `generated/` carries its own `limits.json`; or `createEngine({ limits: { maxIn: 8 } })` for one figure, or `new Engine({ definitions })` with your own descriptors.

## What the firmware publishes for the engine

Three things are published from the source, not held in the engine: `state_len` of every block (from its C definition), the `op` of every device variant (the servo's too), and the limits (`generated/common/limits.json`). The engine reads them; the tests hold the published values against the C and `sdkconfig`.

`tests/engine/fixtures/vm-golden.json` is the load frames of the firmware host suite's builder (`vm_lib.Prog`, run against the board) for a sample program. `wire/frames.test.ts` compares byte for byte. It pins the packing policy of that builder (400 bytes a frame, a value cut at 192), which is why `frameBudget` and `dataChunk` default to those: the board takes any frame up to `frameMax`.

## Known gaps

- The layout of `vm_block_device_data_t` and of the core blocks' fields (offsets, `raw_type`) is in the descriptors only where they publish it; the device struct is held in `layouts.ts` and checked against the header.
- `generated/common/limits.json` holds the values of the build in `runit-esp/runit.config`. Two boards built differently need their own file (or `limits` passed by the app); no command of the system or VM contract reports them at run time.

## Not done yet

A watch list from the variables marked `subscribed` (which the compiler ignores; the app's live view follows every variable), the settings / BLE side. The wire layer has `subscribeFrame`, `execFrame`, `speedFrame` (the slow-motion factor and `step_ms`, always both: the program time a stepped pass adds), `resetFrame`.

## Tests

`npm test` (vitest), `npm run typecheck`, from `runit-app/`. Tests mirror the modules under `tests/engine/`; `palette.test.ts` compiles every block and variant, `expression/expression.test.ts` and `catalog.test.ts` read the firmware C source to catch drift.
