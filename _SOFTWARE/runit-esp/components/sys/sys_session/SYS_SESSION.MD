# sys_session — sessions, the board's peers

Component `runit-esp/components/sys/sys_session/`. A **session** is the peer of a framed provider (SYS_DATA_PROVIDER.MD), a board or a client, known by its hello. It is **ports of the data matrix** (DATA_MATRIX.MD): its port, linked both ways with its provider, and a sub-port per module it shows. It adds little to a frame: this board's id as `src` when a frame has none, a PUSH's `seq`; its own are the hello, the ping, NO_SESSION and the dead-man, and it publishes who is reached and who is gone (events). **No routing, no task, no queue**: a frame goes out of the sub-port of its module and the links say where; what comes in runs on the sender's task (a driver's RX task, the router's task, a stream's sender), the timeouts on the board timers' task.

```
 provider ⇄ session port ─┬─ CONTROL: hello, ping, NO_SESSION (its own)
                          ├─ REQUEST, ANSWER ⇄ sub-port MODULE_ID_ROUTER ⇄ ROUTER (router_queue)
                          └─ PUSH (key m)    ⇄ sub-port m                ⇄ module m's port
```

## Files

| File | Role |
|---|---|
| `sys_session.h` | The session's wire format (the control ops, HELLO's body; the header, its kinds and ids are cmd.h's), the ports' name (`SYS_SESSION_PORT`), the use: start and this board; attach, detach, a peer's port, the peer of a port, wired, the dead-man, broadcast |
| `sys_session.c` | Everything except board id NVS and router handlers: the sessions, their ports' inputs, the control frames, the hello, the providers' events, the 10 ms tick, attach, detach and the dead-man |
| `sys_session_events.h` | The module's events: `SESSION_EV_REACHED`, `SESSION_EV_GONE`, and the filters of them |
| `internal/sys_session_internal.h` | For `sys_session.c` and `router/` only: `sys_session_list` |
| `router/sys_session_router.h` / `.c` | The remote interface (root key `MODULE_ID_SESSION`): the frames, then `SESSION_OPERATIONS`; registers itself |
| `router/contract_session.json` | The router's descriptor |
| `errors/` | `MODULE_ID_SESSION`, `ERR_SYS_SESSION_MAP`, the messages |
| `Kconfig.runit` | `CONFIG_SYS_SESSION_MAX`, `CONFIG_SYS_SESSION_PORTS` (Limits) |

## Peers and ids

The ids are the header's sources (`CMD_SRC_*`, CMD.MD "The header"); this board's own, its name, its boot id and its build are `board_id`'s (BOARD_ID.MD). A **board id** (0x01..0xEF) is a board's place in the project, set by the app (ID, kept in NVS), not its identity: a board swapped for another takes the same id and the project runs on (its new `boot_id` ends the old session). `CMD_SRC_NONE` (0x00) is **no id given yet**: a new board has it, and so does a board flashed by another; any number of sessions may have such a peer (they are told apart by their provider). A **client** (the app, a test host) picks its id in 0xF0..0xFC.

Every peer says its own id as the `src` of its hello, and no two open sessions have the same (`ERR_SESSION_ID_TAKEN`); an id nobody may say (`CMD_SRC_SELF`, `_ALL`) or this board's own is refused too. A board knows its peers only by its sessions: a session has the same rules whoever is on it (the app on BLE, a board on UART).

## The ports

`sys_session_attach(provider, deadman_ms, flags, modules, n)`, or the command `ATTACH`, makes a framed provider's peer a session (a raw one, or none: `ERR_SESSION_NOT_FRAMED`; a provider's id below 0x80):

- **its port** `SYS_SESSION_PORT(provider, 0)` (`DATA_MATRIX_PORT(DATA_MATRIX_PORT_SESSION | provider, 0)`), linked with the provider both ways by the attach itself;
- **a sub-port per module** of the list, `SYS_SESSION_PORT(provider, module)` (at most `CONFIG_SYS_SESSION_PORTS`): `MODULE_ID_ROUTER` for the commands, a stream's module for its PUSH frames. The sub-ports are linked with the modules' ports by the board's record (`CONNECT`): the command sub-port with one link, to `ROUTER_PORT` (the router's answers and calls come back to it by its name, no link back).

The same attach again is done (a stored record runs at every start); another time, flag or list on an attached provider is `ERR_CMD_BAD_ARG`. **A board's session** (`SYS_SESSION_SLAVE`: the peer is a board below this one; `SYS_SESSION_MASTER`: the peer is the board above) has no module list: its sub-ports and their links are the rows the board gave `sys_session_set_boards` for that role, made by the attach itself (`app/runit` gives them: RUNIT.MD "Ways"). So two boards that attach to each other, one as the other's slave and the other as its master, have their errors, events, watch entries, remote devices' frames and commands linked with no further command. Slave and master together are `ERR_CMD_BAD_ARG`, so is a module list with either.

**A session lasts until `DETACH`** (`sys_session_detach(provider)`), the only way it goes: it ends the session and unregisters its ports (their links go). Whatever its provider does, the session stays attached and waits (the providers' events): DOWN ends it; REMOVED ends it too (the provider's links go with its port); CREATED again under the same id links the session port with it both ways (a raw one: `ERR_SESSION_NOT_FRAMED` reported, no link) and, when it is up, says the hello; UP says the hello. Its sub-ports, their links, its dead-man and its flag stay through all of it.

**From the line** (the session port's input, on the provider's RX task):

| Frame | Goes |
|---|---|
| `CONTROL` | the session's own (A session's life) |
| `REQUEST`, `ANSWER` | out of the sub-port `MODULE_ID_ROUTER`, unchanged; one whose `src` is not the peer's is dropped (a command is its sender's own, so the router's `src` and DEADMAN's session are the peer's) |
| `PUSH` | out of the sub-port of its `key` (a raw telemetry PUSH arriving with `src == CMD_SRC_NONE`, e.g. BLE `0xFFE4`, is tagged with the peer's id); none: dropped |

Anything but HELLO and NO_SESSION on a session not open here is answered NO_SESSION and the hello.

**Onto the line** (a sub-port's input, on the sender's task): only on an open session (else dropped: a call through it ends by its timeout or its end). The frame is copied, its `src` set to this board's id when it is `CMD_SRC_NONE` (an id already there stays: a slave's frame passed on keeps the slave's), a PUSH's `seq` set (below), and it goes out of the session port with the sender's flags, a PUSH with `NOWAIT | SPARE` too, so telemetry never takes the room an answer or a control frame needs.

**A module and its peer**: `sys_session_port(peer, module, &port)` is the sub-port of `module` of the open session with `peer` (`ERR_SESSION_NO_ROUTE` without one): this board's calls to a board go to its `MODULE_ID_ROUTER` sub-port with `router_request` (ROUTER_QUEUE.MD "Calls"): `sys_session_request(peer, req, flags, timeout_ms, cb, ctx)` and `sys_session_request_wait(peer, req, flags, timeout_ms, buf, cap, &len)` are those two calls in one. `sys_session_peer(port, &peer)` is the peer of the session a port belongs to: a module that takes a packet learns its board from `from`. `sys_session_wired(board)`: the session with it runs on a `STATE_WIRED` provider (`sys_device_remote` waits for its answers only then).

### Counting push frames

A PUSH's `seq` is the session's count of the PUSH frames it sent in that **class**, normal or urgent (`URGENT` in the type byte: an urgent frame overtakes the normal ones in the provider's queue, so one counter for both would show false gaps). Every module's PUSH on the session shares the counter; a frame is counted when it goes onto the line, also when the provider drops it. The counters start at 0 with the session's attach. Whoever follows a board reads the gap itself: a `seq` that is not the last one of its class plus one is frames lost, and the first frame after its session opened tells nothing.

## A session's life

1. Attached, and when the provider is up (at attach, or its UP event), the board sends HELLO: `[hdr CONTROL, src its id, MODULE_ID_SESSION][HELLO][boot_id u32, build_id u32]`: `boot_id` random per boot, `build_id` the first 4 bytes of its firmware's ELF SHA-256 (whether a board runs the same build). A client sends its hello with its own id as `src` and `build_id` 0.
2. The session **opens** when the peer's hello has come (an id it may say, that no other open session has). A client is answered every hello (it may have missed ours: a BLE client not subscribed yet); a board its first only, so two boards do not answer each other for ever. `SESSION_EV_REACHED` is published. A refused hello changes nothing and is no sign of life.
3. Until then only HELLO and NO_SESSION pass. Anything else on a session not open here is answered NO_SESSION with the hello, so a peer that missed a restart (UART has no disconnect) or this board's timeout starts over at once. NO_SESSION from the peer ends this side too, and this board says hello. Every other frame of the peer is its sign of life.
4. A hello on an open session is its sign of life; a new `boot_id` ends it first: the peer restarted, so what it had here is gone. The same `boot_id` under another id ends it the same way, but `SESSION_EV_GONE` carries no safety: the peer was given a new id ("A new id").
5. **A session ends** when its provider goes down or is removed, its peer says a new `boot_id`, NO_SESSION comes, it is detached, or, with the dead-man on, nothing is received for its time: the calls through it fail (`router_request_fail_to` of its command sub-port: `ERR_ROUTER_CALL_DOWN`), `SESSION_EV_GONE` is published. The session stays attached, empty, until the next hello: a session never goes by itself, only by DETACH. Without the dead-man silence ends nothing: a peer that disappears with no sign is noticed by its calls timing out.
6. A session not open says hello again every second: the peer may have started after this board, and a board answers only the hello it gets. A board's session (slave or master) says NO_SESSION before it: a board answers only the first hello of a session, so one that still holds its side open (this side ended by the dead-man, attached again, the cable out a while) would take the hello as a sign of life and never answer; NO_SESSION ends its side, it says its hello, and both open.

One board timer (every 10 ms) does it all: the dead-man's pings and ends, the hellos.

## A new id

A saved board id and name (`board_id_pending`) are taken by the timer a tick after it sees them, so the write's answer leaves under the old id. Once taken, it publishes **`SESSION_EV_IDENTITY`** (source the board's id now, channel 0, no payload, `SESSION_IDENTITY_FILTER`): whoever shows the name (Bluetooth's advertising name) reads `board_name` again. Then every open session says hello with the new id. A client learns it from that hello. A board's session stays open here; the peer ends its side (same `boot_id`, other id: no safety) and opens it again, and this board publishes `SESSION_EV_GONE` (no safety) and `SESSION_EV_REACHED` for that peer, so watches and remote devices on both sides subscribe again. A call on the way to a board fails.

## The dead-man

A session has a dead-man **of its own**: a time, or none. The attach sets it, `sys_session_deadman_set(peer, ms, safety)` changes it (sys_system's DEADMAN, for the session the command came on; `ms` 0: off), `sys_session_leave(peer)` turns it off (BYE: the peer leaves on purpose, `SESSION_EV_LEFT`), and the PEERS row says it. What a peer set is that peer's: each new session (a hello on a session not open) starts with the attach's time and flag again. With a time:

- the session ends after that much silence (`SESSION_EV_GONE` with `silent` 1: the peer is gone, its link may still be up);
- the **keepalive** is a third of it: the board sends a PING that often. A session with no dead-man of its own answers a PING with one (a board wired below another one, on its console's session), so a dead-man on one side alone hears the other; one with a dead-man answers none. A client that set the time itself sends at least that often;
- with the flag `SYS_SESSION_SAFETY` its end is a **safety event**: `SESSION_EV_GONE` carries `safety` 1 and sys_system enters the safe state (SYS_SYSTEM.MD). Without the flag it only ends.

No time: nothing is sent and the silence ends nothing.

## To every session

`sys_session_broadcast(req, flags)` / `sys_session_broadcast_except(req, flags, except)` sends a command on every open **board** session (`CMD_SRC_BOARD_FIRST..CMD_SRC_BOARD_LAST`, skipping `except` and skipping clients): a REQUEST with `NOREPLY`, `seq` 0, out of each session port. Excluding the sender (`origin->src`) stops two boards from echoing broadcasts (such as `SYS TIME`) back and forth forever.

## Reached and gone: events

The sessions publish three events (`sys_session_events.h`, module `MODULE_ID_SESSION`, source the peer's id, channel 0, inline): **`SESSION_EV_REACHED`** when a session opens, **`SESSION_EV_GONE`** `{safety, provider, silent}` when it ends (`silent` 1: by the dead-man's silence) and **`SESSION_EV_LEFT`** `{provider}` when its peer leaves on purpose (`sys_session_leave`, its BYE: the session stays open, its dead-man off). A listener subscribes with `sys_event_subscribe` and `SESSION_GONE_FILTER` / `SESSION_REACHED_FILTER` (`SYS_EVENT_RUN_INLINE`), the peer the event's source, GONE's `safety` its payload (`SYS_EVENT_DATA(event, SESSION_EV_GONE)`); it runs on the context that noticed it (a driver's RX task, the board timers' task, the events' task, the caller of detach), drops what it keeps for that peer and never blocks. The ones that listen: the watches (server and client), the remote devices, sys_system and `app/runit` (GONE by silence and LEFT of the BLE pair: it drops the link, RUNIT.MD "The app's BLE link").

## Remote (`sys_session_router`, root key `MODULE_ID_SESSION`)

The frames and the table are in `sys_session_router.h`; `contract_session.json` names them.

| Command | Side | Request / answer |
|---|---|---|
| ID | read / write | `sys_session_id_args_t` `{u8 board_id, char name[16]}` (the id 0: none, 1..0xEF; the name 1 to 15 printable ASCII characters, NUL-ended): `board_id()` and `board_name`; the write is `board_id_save` of both, the board's a tick later ("A new id") |
| PEERS | read | → `u8 count`, then `sys_session_info_t` per session, 11 B: `u8 provider`, `u8 open`, `u8 peer_id` (`CMD_SRC_NONE` before its hello), `u8 safety`, `u32 build_id`, `u16 deadman_ms` (0: none), `u8 role` (`SYS_SESSION_SLAVE`, `SYS_SESSION_MASTER` or 0: a client) |
| ATTACH | write | `sys_session_attach_args_t` `{u8 provider, u8 flags, u16 deadman_ms}`, then a `u8` module per sub-port (none with the slave or master flag) |
| DETACH | write | `sys_session_detach_args_t` `{u8 provider}` |
| FORWARD | write | `sys_session_forward_args_t` `{u8 board_id}` + inner `[key][dir][...]` → that board's raw answer |

## Errors (`MODULE_ID_SESSION`)

`ERR_SESSION_ID_TAKEN{board}`, `_NO_ROUTE{dst}`, `_FULL`, `_NOT_FRAMED`. A call's errors are the router's (ROUTER_QUEUE.MD "Calls").

## Limits

| Option | Default | Meaning |
|---|---|---|
| `CONFIG_SYS_SESSION_MAX` | 4 | sessions: one per provider |
| `CONFIG_SYS_SESSION_PORTS` | 8 | the sub-ports of a session (each a port of the data matrix) |

## Tests

On a board, as unittest: `python runit-esp/tools/test_session.py` (the PC's Python with pyserial and bleak; `RUNIT_PORT=COM10` names the port; the IDF venv has no bleak and skips the BLE class). `SessionUart` (one client on the console, 0xF0): PEERS, the hello (repeated, a new `boot_id`, ids nobody may say), the answer's `seq` and key, a foreign `src` dropped, ERROR answers and their records pushed, NO_SESSION, the PUSH count without gaps, the watches (PERIODIC, ON_CHANGE with the heartbeat, LIST, replace, REMOVE, refusals), the dead-man (the board's keepalive, ours, the end, the safe state, BYE), STOP and SAFE_LEAVE, ID, ATTACH's rules, the data matrix's commands. `SessionTwo` (the console and BLE, 0xF1, at once): both peers open, an id an open session has refused, each sees the other's writes, the watches' owners on telemetry and on the console, an error record on both, the PUSH count per session, a new `boot_id` ends only its own session, the dead-man of its own session, a gone session's watches removed. Every test leaves the board as it found it. Also: `python runit-esp/tools/session_client.py <COM port>` opens a session as a client (0xF0) over the console and runs PING and PEERS; `--smoke` runs PING, the data matrix's LIST, a pin as an output (MODE, LEVEL set and read back) and a PERIODIC watch on its level (entries counted, removed). The pin these tools and the tests drive is a simulated one of a testdev they create and remove (`runit_defs.PIN_DEV`), so no pin of the board is touched (the firmware built with `CONFIG_DEVICE_TESTDEV`, on by default); `--silence 4` leaves it silent and checks the board's dead-man ended the session (the console's dead-man is on only when `CONFIG_SYS_SYSTEM_DEADMAN_DEFAULT_MS` is not 0); a command by hand is `[key][dir][op][args]` in hex.

## Open

- The router suites on `router_link.py` (`router_tests.py`, `vm_suite.py`, `board_tests.py`) still import its former constants: they move to its names from the descriptors (`runit-esp` build.md §6).
- Two boards on a UART are not run on hardware yet.
