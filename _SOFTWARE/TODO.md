# TODO

## Keep the project on the board

A board holds its project's tag and its board profile, not the project: an app that does not have it can only start an empty one under that name.

- Firmware: a partition table of our own with a data partition `project` (1 MB; the flash is 8 MB), and commands that write and read it in chunks, with length and CRC. A new partition table needs a flash over the cable and may erase what the board stores.
- Write: the whole project with its board profiles, compressed (deflate), on every board of it, so any one of them connected brings all of it back.
- Connect: a project the app lacks is opened from the board; the same one opens as it is; one that differs from the app's copy is asked about, nothing overwritten by itself.

Measured, compressed: a small project (up to 14 blocks) about 1 KB, a board profile 0.5 to 1.5 KB. Estimated for about 1000 blocks (not measured): 40 to 80 KB.

## The device blocks' tables from the contracts

Each contract block of the VM (`runit-esp/components/vm/vm_blocks/device-contract/`) writes its table of operations by hand: per op the field types, with a `_Static_assert` on the sizes of the contract's argument structs. The fields are already in the contracts' descriptors (`contract_*.json`, made from the headers). A generator in `templates/` makes the tables from them; only what the VM adds stays by hand, from the blocks' descriptors (`block_*.json`): the kind (change, edge, read), the scale and the limit.

## One bounds-checked frame reader for every router

`vm_cursor.h` (`runit-esp/components/vm/vm_core/loader/`) reads a frame's tail with its bounds checked and refuses a short one with `ERR_CMD_BAD_LEN`. The other routers check their lengths by hand (`sys_device_router`, `sys_data_provider`, `sys_power_manager`, `sys_device_remote`, `sys_watch_client` and more). The reader moves to `core/cmd` and every router reads with it.
