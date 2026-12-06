# sys_event — decisions

- The UI lane's task is below the router work task — drawing waits for commands and for the devices, never the other way.
- One lane per kind of work, each a ring and a task of its own — a flood or a slow listener in one lane never holds up another.
- The UI lane's queue holds a SET of every screen binding (2 KB) — a full lane only delays a value to the next pass, but a lane that fits them all never does.
