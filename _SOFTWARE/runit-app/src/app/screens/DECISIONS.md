# Screens view — decisions

- The twin draws the design with the program's values from the VM's telemetry, not the board's pixels — a frame of the display over BLE is about 150 KB, below one a second; the twin is near the board, not 1:1 (HTML is not LVGL's renderer).
- The twin asks for the values bound on the screen the board shows only, and only while the Screens view is open — the board keeps one subscription list for everything; nothing else is sent for a screen nobody looks at.
- Which screen the board shows is a read of sys_screen (`SHOWN`) watched on change — the app cannot know it: a program's Show screen block chooses it on the board.
- The twin packs each value as vm_screen_adapter does and renders a template as the board does, in `twin.ts` — the twin shows what the board would set (a value it refuses changes nothing), checked in unit tests against the firmware's rules.
- A chart's points are the trail of its bound value, every value the telemetry sends — the board sends a value on each pass that wrote it, as the adapter's EVERY mode adds a point; a value between two samples is lost to both alike.
- The twin is read only and excludes Live — one shows the board, the other sends the design to it; edits while mirroring would draw what the board does not show.
- Without a program this session loaded, the twin reads the program written to the board (`writtenProgram`) — its object IDs are the ones the board runs; a project changed since is not what the board runs.
- Another board's screens show the main board's values by a mark on the value (`ScreenSource.main`), set in that board's Screens view — the screens stay its part, edited in one place; the main board's Screens view editing other boards' screens was refused: two places for one screen.
- The main board's program binds them, with the other board's id (`programScreens`), and the other board's program leaves them out — the program that has the value sends it (vm_screen_adapter's SET over the session); one binding table per program.
- A label's template takes values of one program only (`screenProblems`) — one adapter renders it; a template split over two boards was refused.
- The other board's twin gets the main board's values from the main board's view (`MainTwin`, one store per app): the slave's view asks, the main board's `useVm` subscribes them with its own twin's and shows what comes — that board's telemetry has none of them, and the main board's link is open already; a second reader of the main board's stream or a forward through the slave was refused (two subscription lists for one board).

- A value's link button opens `LinkPicker`, the UI kit's one window for every link button, fixed beside the button over the page — an inline list inside the narrow right panel cut the names and overlapped the next field; a picker of its own per screen was refused.
- Write resets the render adapter before it sweeps the devices, whatever the project — the screens are the project's: a project with no screens leaves the display without the last project's, and one with screens starts them again from its record.
