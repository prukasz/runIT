# Show screen

Shows one of the project's screens on the board's display, once each time its enable turns on: a menu's page, an alarm's screen, the start screen again.

## Pins and settings

| | Meaning |
|---|---|
| Screen | The screen to show, one of the project's, by its name. It cannot be empty. |
| ENO | A one-pass pulse on the pass the screen was asked for. |

## Behaviour

- It fires on the **rising edge** of its enable: a pulse from **Edge**, **Every** or **On event** fires it once per pulse. A block with no enable sources fires once, when the program starts.
- The screen is shown just after the pass, not inside it. A screen the board does not have (the project's screens not written to it) is reported afterwards, not by this block.
- The screen stays shown until another **Show screen** shows another one.
