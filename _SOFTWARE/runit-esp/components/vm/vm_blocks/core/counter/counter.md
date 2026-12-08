# Counter

An up / down counter, as in a PLC: it counts the moments **Up** turns on, and takes one away each time **Down** turns on. Wire only Up for a counter up (CTU), only Down for a counter down (CTD), both for an up / down counter (CTUD).

## Pins and settings

Load and At min are left off the block on the canvas until something is wired to them: wire them from the block's details or the link window.

| | Meaning |
|---|---|
| Up | Adds 1 when it turns on. Held on, it counts once. |
| Down | Takes 1 when it turns on. Up and Down turning on in the same pass cancel. |
| Reset | While on, the count is Min. It wins over Load. |
| Load | While on, the count is the Preset. |
| Preset | The count **Reached** compares with, and the one Load puts. Wire it to take it from a variable. |
| Min, Max | The range of the count. Max may not be below Min. |
| Wrap round | Off: the count stops at Max and at Min. On: past Max it goes on from Min, below Min from Max (a counter that goes round, like a dial). |
| Count (output) | The count. |
| Reached (output) | On while the count is at or above the Preset. |
| At min (output) | On while the count is at Min. |
| ENO | On every pass the block counted (it is enabled). |

## Behaviour

- Up and Down are watched on every pass, also while the block is not enabled; only the counting needs the enable. Enabling the block while Up is already on does not count.
- The count is kept in the **Count** variable itself. Make that variable retained and the count survives a restart; write it from the app and the counter goes on from there.
- Not enabled, the count and the outputs keep their values and ENO is off.
