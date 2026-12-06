# Clock

Gives the board's time: **Time**, the date and time in your time zone, and **Uptime**, how long the board has been running, in the unit you choose. For example a clock on the display, a light that turns on at 18:00, or a counter of the hours a machine ran.

## Pins and settings

| | Meaning |
|---|---|
| Time (output) | The date and time in seconds since 1970-01-01 00:00 UTC, with Time zone added. 0 while the board does not know the time. |
| Uptime (output) | The time since the board started, in whole Uptime units: 90 seconds is 1 in minutes. |
| Time zone | Minutes added to UTC: 60 for UTC+1, 120 for UTC+2. From -720 (UTC-12) to 840 (UTC+14). |
| Uptime unit | Milliseconds, seconds (the default), minutes or hours. |
| ENO (Time set) | On while the board knows the date and time. |

## Behaviour

- The board has no battery clock: the app gives it the time when it connects, and it keeps it until the power goes off (a restart keeps it). Until then Time is 0 and ENO is off; Uptime runs from the start anyway.
- Time zone has no summer time rules: change it yourself in spring and autumn.
- Uptime is the board's real time: a paused or stepped program does not stop it (Timer and Every count the program's time instead).
- A label shows Time as a time of day (14:05:09) and Uptime in seconds as a duration (26:03:05): pick the format on the value in the label's text.
- Time reaches its largest value in 2038; Uptime in milliseconds after about 24 days, and then stays there.
- Not enabled, the outputs keep their last values and ENO is off.
