# sys_event_stream

Component `components/sys/sys_event_stream/`. The events (SYS_EVENT.MD) as one port of the data matrix (DATA_MATRIX.MD), **both ways**: `EVENTS`, `DATA_MATRIX_PORT(MODULE, MODULE_ID_SYS_EVENT)`, each packet `[hdr PUSH, MODULE_ID_SYS_EVENT][sys_event_t][payload]`. A component of its own: `sys_event` knows no port.

| Way | What |
|---|---|
| out | every event with `SYS_EVENT_NOTIFY` in its flags (set in the events table: the ones that matter to the user), and every event a peer follows (below), as the `sys_event_t` it is, urgent, `NOWAIT` |
| in | a `sys_event_t` from another board: only passed on, to every port linked from `EVENTS` but the one it came from (`data_matrix_send_except`). It is **not published here**: its source and channel are the sender's own numbers, which no listener of this board could tell from its own (a slave's SAFE would stop this board's VM, a slave's device ID would read as this board's). A packet whose length is not `header + sizeof(sys_event_t) + len` is dropped. |

A constructor (before `app_main`; the component links `WHOLE_ARCHIVE`, as nothing outside calls it) registers `EVENTS`, subscribes the listener that sends the events out (`SYS_EVENT_RUN_FIRST`, every event: the notify ones and the followed ones go; an action that stops the board can't hide its cause) and the one of the sessions' end (`SESSION_GONE_FILTER`).

## Follow

A peer (the app) has the events of a filter sent out of `EVENTS` too, while it wants them: the app's pin panel follows the IO events of its pin, so they are marked on its live drawing. The router under `MODULE_ID_SYS_EVENT` (`router/sys_event_stream_router.h`, `EVENT_STREAM_OPERATIONS`; `router/contract_event_stream.json`):

| Op | Side | Args | What |
|---|---|---|---|
| `FOLLOW` | write | `sys_event_key_t` (a filter, as `sys_event_match` reads it: `SYS_EVENT_ANY_*` for any) | The events matching it go out as well, for the caller (`router_origin()->src`, its owner); a filter it follows already is not added again; `ERR_FULL` when `CONFIG_SYS_EVENT_STREAM_FOLLOW_MAX` filters are followed |
| `UNFOLLOW` | write | the same `sys_event_key_t` | The caller stops following it; nothing when it does not |

A followed filter goes when its owner unfollows it or the owner's session ends (`SESSION_EV_GONE`). An event that is a notify one and followed too goes out once. The C side is `sys_event_stream_follow` / `sys_event_stream_unfollow` (`sys_event_stream.h`). `SYS_EVENT_ANY_*` are published to the app (`event_any` in `enums.json`).

| Kconfig | Default | |
|---|---|---|
| `CONFIG_SYS_EVENT_STREAM_FOLLOW_MAX` | 8 | filters followed on this board, of every owner |

## Tests

Host tests in `host/` (`python test_host/run.py sys_event_stream` from `runit-esp/`): the real `sys_event_stream.c`, `sys_event` and the data matrix, a spy port linked from `EVENTS` for the app's session: a notify event goes out and an unfollowed one does not, a followed key sends its events until unfollowed, the keys of a session that ends go with it, a full table refuses one more.

Where they go and come from is the links (`app/runit`; those of a board's session, one attached as a slave or a master, are made by the attach: SYS_SESSION.MD): `EVENTS → S(app's session, MODULE_ID_SYS_EVENT)` is the app's events, and `S(a slave's session, MODULE_ID_SYS_EVENT) → EVENTS` takes a slave's, which `EVENTS` passes on to the app's session.

An event that comes in has the **sender's** source and channel (its device ids), and the board that made it is the packet's `src`: the app tells the boards apart by it. A board that has devices of another board as its own remote devices gets their events mapped to the alias by `sys_device_remote` (`SYS_DEVICE_REMOTE.MD`), which publishes them here as the alias's; that is the only way another board's events reach this board's listeners (the VM's ON_EVENT among them).
