# Screens view — decisions

- The twin draws the design with the program's values from the VM's telemetry, not the board's pixels — a frame of the display over BLE is about 150 KB, below one a second; the twin is near the board, not 1:1 (HTML is not LVGL's renderer).
- The twin asks for the values bound on the screen the board shows only, and only while the Screens view is open — the board keeps one subscription list for everything; nothing else is sent for a screen nobody looks at.
- Which screen the board shows is a read of sys_screen (`SHOWN`) watched on change — the app cannot know it: a program's Show screen block chooses it on the board.
- The twin packs each value as vm_screen_adapter does and renders a template as the board does, in `twin.ts` — the twin shows what the board would set (a value it refuses changes nothing), checked in unit tests against the firmware's rules.
- A chart's points are the trail of its bound value, every value the telemetry sends — the board sends a value on each pass that wrote it, as the adapter's EVERY mode adds a point; a value between two samples is lost to both alike.
- The twin is read only and excludes Live — one shows the board, the other sends the design to it; edits while mirroring would draw what the board does not show.
- Without a program this session loaded, the twin reads the program written to the board (`writtenProgram`) — its object IDs are the ones the board runs; a project changed since is not what the board runs.
