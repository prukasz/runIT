# board_id — the board's identity

Component `components/core/board_id/` (in `core`: the id is the header's `src`, CMD.MD "The header"). The board's id and name (kept together), its boot id and its firmware's build, read once at boot. The logic is `board_id.c`; what is this chip's (the random number, the firmware's description) is `esp/`, behind `internal/board_id_port.h`.

## Files

| File | Role |
|---|---|
| `board_id.h` / `board_id.c` | `board_id_init`, `board_id`, `board_name`, `board_id_save`, `board_id_pending`, `board_id_apply`, `board_boot_id`, `board_build_id` |
| `internal/board_id_port.h` | What it takes from the chip: `board_id_port_random`, `board_id_port_build` |
| `esp/board_id_esp.c` | ESP-IDF's `esp_random` and the app's description (the first 4 bytes of its ELF SHA-256) |
| `Kconfig.runit` | `CONFIG_BOARD_ID_DEFAULT`, `CONFIG_BOARD_NAME_DEFAULT` |

## The identity

- **The id** (`board_id()`): the board's place in the project, `CMD_SRC_NONE` (0, none given) or `0x01..0xEF`. `board_id_init` reads it from the store (partition `nvs`, namespace `board_id`, key `board`: one value, `[u8 id][name, BOARD_NAME_SIZE bytes]`, written whole by one `nvs_store_set`, so a cut-off save keeps the old pair; none kept, a value of another length, or an id no board may have: `CONFIG_BOARD_ID_DEFAULT`, 0). `board_id_save(id, name)` keeps another in the store; it is the board's from `board_id_apply()` (`board_id_pending()`: one waits), which the sessions call a tick after, so the answer to the command leaves under the old id and the peers are told (SYS_SESSION.MD "A new id"). No restart. The app sets it with the session's ID (SYS_SESSION.MD "Remote").
- **The name** (`board_name(out)`, `BOARD_NAME_SIZE` bytes with the NUL): 1 to 15 printable ASCII characters, kept with the id (in the same value; none kept, or one that is not a name: `CONFIG_BOARD_NAME_DEFAULT`; an empty name given to `board_id_save` is that default) and taken with it by `board_id_apply`. It is the one place the name lives: Bluetooth advertises it (SYS_BLE.MD) and the MQTT client names itself by it (its client id, SYS_MQTT). The app keeps one name per board of a project and checks that they differ; the board does not.
- **The boot id** (`board_boot_id()`): random, drawn once at `board_id_init`: a peer that sees a new one knows the board restarted (the session's hello).
- **The build** (`board_build_id()`): the first 4 bytes of the firmware's ELF SHA-256: whether two boards run the same build (the session's hello).

`board_id_init` runs at boot after `nvs_store_init("nvs")` and before anything reads them (`app/runit`).

## Tests

Host tests in `host/` (`python test_host/run.py board_id` from `runit-esp/`, `HOST_TESTS.MD`), on `nvs_store`'s RAM implementation: the default id and the boot and build ids; a saved id and name reloaded, an id out of range and a name that is not allowed refused; a corrupt stored id or name falling back to the default on its own, a value of another length to both.
