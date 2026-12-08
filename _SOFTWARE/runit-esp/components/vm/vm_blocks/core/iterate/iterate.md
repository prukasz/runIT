# Iterate over

Runs the blocks right after it once for **each element of an array**, within one pass: a "for each" loop.

Before each turn it sets:

- **Index**: the element's position, from 0.
- **Item**: a pointer to the element itself. The blocks below read it and write it through Item, so a **Set** or an **Increment** on Item changes that element of the array.

The blocks it owns are the ones its span covers (the program editor places them directly below it).

## Pins

| Pin | Meaning |
|---|---|
| Array (required) | The array walked, from the first element to the last. An Item of an outer loop works too, for an array of arrays. |
| Index | The position of the element of this turn. |
| Item | Points at the element of this turn. |
| ENO | Wire it to the enable of a block to make it (and everything that depends on it) part of the loop body. |

## Settings

- **Max turns**: a hard budget per pass. An array longer than it is walked only that far, and that is reported.

## Behaviour

- **Item is the element, never a copy.** In an array of groups Item points at the group, and a pin wired to Item reads a value inside it chosen under **Inside** (Item.x). In an array of plain numbers Item is the number at Index: an **Increment** on Item adds to that number in the array.
- A copy made by **Clone** is the copy's own: Item cannot point into it (that is reported). Walk such an array by Index.
- After the loop, Index and Item stay on the last element.
- The whole loop runs inside the pass. A long array makes the pass long, which delays everything else in the program.
- An empty array, or a block that is not enabled, runs no turn and ENO is off.
