# If

A two-way router for the flow of the program. While it is enabled it works out its **condition** and drives one of its two outputs:

- **Yes** when the condition is non-zero,
- **No** when it is zero.

The outputs are not data: they are flow. Wire them to the enables of the blocks that should run on that branch; the branch that is not taken is switched off.

## The condition

The condition is a formula over the block's inputs, written as in an **Expression**: `in0` is the first input, `in1` the second, and so on. A new If reads its first input as it is (`in0`): wire a flag or a number to it and it routes by that. Write more to decide in the block itself, for example `in0 > 5`, `in0 > 5 and in1 < 3`, `abs(in0 - in1) <= 0.5`. Comparisons, logic (`and or xor not`) and all the functions of the Expression block are there.

## Pins

| Pin | Meaning |
|---|---|
| Inputs | Read by the condition by position. Every input the condition names must be wired. |
| Yes, No | Flow outputs. Exactly one is active while the block decides. |
| ENO | Active while the block took a branch. |

## Behaviour

- The condition is checked once, when the program loads: a condition that names an input that is not wired, or that is not a whole formula, rejects the program.
- When the block is disabled, or the condition cannot be worked out (a division by zero, a value out of range: reported once), **neither** branch runs and ENO is off.
- Both outputs are cleared every pass they are not taken, so a block below never keeps running by accident.
