# TODO

## Keep the project on the board

A board holds its project's tag and its board profile, not the project: an app that does not have it can only start an empty one under that name.

- Firmware: a partition table of our own with a data partition `project` (1 MB; the flash is 8 MB), and commands that write and read it in chunks, with length and CRC. A new partition table needs a flash over the cable and may erase what the board stores.
- Write: the whole project with its board profiles, compressed (deflate), on every board of it, so any one of them connected brings all of it back.
- Connect: a project the app lacks is opened from the board; the same one opens as it is; one that differs from the app's copy is asked about, nothing overwritten by itself.

Measured, compressed: a small project (up to 14 blocks) about 1 KB, a board profile 0.5 to 1.5 KB. Estimated for about 1000 blocks (not measured): 40 to 80 KB.
