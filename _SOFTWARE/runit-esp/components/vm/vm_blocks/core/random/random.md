# Random

Gives a new random value **Y** on every pass, from **Min** to **Max**: with decimals (37.82) or whole numbers only (1, 2, 3), as **Values** says. For example a die (Min 1, Max 6, Whole numbers), a random wait before a movement, or a flicker of a light.

The values come from the board's hardware random generator, so they differ at every start.

## Pins and settings

| | Meaning |
|---|---|
| Y (output) | The random value. |
| Min, Max | The range of Y. Max may not be below Min. |
| Values | With decimals (the default): any value from Min up to Max, such as 37.82, Max itself never quite reached. Whole numbers: only whole numbers from Min to Max, both included, each as likely; there must be one between them (Min 0.2, Max 0.8 is refused). |
| ENO (Done) | On every pass Y was written. |

## Behaviour

- It draws a new value on every pass it is enabled. For a new value at a steady rate, enable it from **Every**; for one value per event, from **Edge** or **On Event**.
- Not enabled, Y keeps its last value and ENO is off.
- Min and Max are settings of the block, written into it with the program; they do not change while it runs.
- With Whole numbers, Min and Max may be up to about 16 million apart.
