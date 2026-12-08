# Increment

Adds a step to a variable, or takes it away (**Direction** `-`: a decrement), in place: `x = x + 1`, `x = x - 1`, or by any other step.

## Pins and settings

| | Meaning |
|---|---|
| Variable (required) | The variable changed. It is read and written in its own type. |
| By | The step, 1 unless you set another. Wire it to take the step from a variable. |
| Direction | `+` adds the step, `-` takes it away. |
| ENO | On every pass the variable was changed. |

## Behaviour

- It changes the variable on **every pass** it is enabled, so an Increment on its own counts the passes. To change the variable once, enable it with a pulse: an **Edge**, an **Every** tick, an **On event**. To count the edges of a signal, use the **Counter**.
- A whole-number variable takes the step rounded (2.4 adds 2) and stops at the ends of its type: a byte stays at 255, a whole number at its largest or smallest. A decimal variable stops at the largest decimal number.
- A wired step that is not a number counts as 0.
- Not enabled, the variable keeps its value and ENO is off.
