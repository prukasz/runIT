# boards decisions (the Boards tab, the board names, the connection's broker)

- A board's name is stored on the board with its id (`SESSION ID`) — Bluetooth and MQTT take it from there, so the app keeps no second name to write (a Bluetooth-only `BLE NAME` was refused).
- The app checks that the names of a project's boards differ (`boardNameError`), the board does not — only the project knows all its boards.
- A new board, and the main board when it says a name another board has, get a free name (`freeBoardName`) — a connection never stops for a name twice.
- The MQTT broker and its login are the project's (`ProjectFile.mqtt`), the board's Wi-Fi is its project's (`ProjectFile.wifi`), both in plain text for now — the project holds what a board is set up with; encrypting them waits (a store outside the file was refused).
- A profile keeps neither the broker nor the Wi-Fi — a profile is static configuration (`PROFILE_PARTS`).
- A board's MQTT topics are made of its Bluetooth address, never its name — a name can change and clash, the address does not; the name is shown only in the UI.
- Each connection of the app opens its own session topic, `runit/session/{mac}/{sid}` with a random `{sid}` — two apps, or a reconnect, never share a topic; the board listens on `runit/session/{mac}/+` and answers on the topic a frame came on.
- The board's address for MQTT is the project's remembered Bluetooth address, which the user can type in the connection panel — a board never connected over Bluetooth can still be reached.
