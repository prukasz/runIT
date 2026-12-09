# runit-app UI Standards (`src/ui/`)

This document defines the layout, theming, error handling, interaction stability, and component reuse rules for `runit-app`. All screens under `src/app/` must follow these rules.

`src/ui/` has **no dependency** on `src/backend/` or `src/engine/`. Screens in `src/app/` compose backend/engine state with `@ui/components`.

---

## 1. Single Source of Truth: Theme, Colors, Fonts (`src/ui/styles/theme.css`)

All visual tokens live in **one file**: `src/ui/styles/theme.css`.

- **Font families** (defined on `:root`):
  - `--font-sans`: UI text (`html` sets `font-family: var(--font-sans)`).
  - `--font-mono`: numeric tables, hex values, code, terminals, logs, paths, expressions.
  - Never hardcode `ui-monospace`, `monospace`, `system-ui`, `sans-serif`, `Consolas`, `Segoe UI`, or `Roboto` in any other CSS file.
- **Type scale** (defined on `:root`):
  - `--text-xs` (`10px`) — compact badges, micro-labels
  - `--text-sm` (`12px`) — notes, secondary text, buttons, logs, code
  - `--text-md` (`13px`) — body text, inputs, form rows (shell default)
  - `--text-lg` (`15px`) — card titles, prominent values
  - `--text-xl` (`18px`) — screen titles (`PanelHeader`), primary readouts
  - Never write literal `px`/`rem`/`em`/`pt` `font-size` values in CSS outside `theme.css`.
- **Colors & Dark/Light mode**:
  - Dark theme (default) is defined on `:root, .shell`.
  - Light theme overrides are defined on `:root.theme-light, .shell.theme-light`.
  - `App.tsx` synchronizes `document.documentElement.classList.toggle('theme-light', theme === 'light')` so `html`, `body`, native scrollbars, and fixed overlays (such as `ErrorToast`) follow the active theme identically to `.shell`.
  - All semantic tokens live in `theme.css`: surfaces (`--background`, `--frame`, `--panel`, `--terminal-bg`, `--hover`, `--selected`, `--divider`), accents (`--accent`, `--accent-hover`, `--on-accent`), palette (`--color-*`), status (`--status-ok`, `--status-warn`, `--status-lost`, `--status-on`), error (`--error`, `--error-bg`), syntax highlighting (`--syntax-*`), value types (`--type-*`), block categories (`--category-*`), scope tints (`--group-tint-*`), and hardware SVG materials (`--hw-*`).
  - Never hardcode `#hex`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, or named colors (`white`, `black`, `red`, etc.) in CSS outside `theme.css` or in `.tsx` UI files.

**Automated enforcement (part of `npm test`):**
- `tests/ui/theme-tokens.test.ts` — forbids raw colors, raw font families, and `color-scheme` / `.theme-*` rules outside `theme.css`, and raw hex/rgb colors in `.tsx`.
- `tests/ui/type-scale.test.ts` — forbids literal `font-size` values outside `theme.css`.
- `tests/ui/check-ui.test.ts` / `npm run check:ui` (`tools/check-ui.mjs`) — forbids raw `<input>`, `<select>`, and hand-rolled component CSS classes outside `src/ui/components/`.

---

## 2. Screen & Card Layout Uniformity

Every screen tab (Project, the board profile's page, Boards, Connections, Power, Settings, UART, I2C, App settings, Devices) follows one structure:

- **`PageShell`**: standard scrollable container with unified padding (`20px 20px 32px`: the cards fill the centre column, as far from its sides as from its top), and a top `PanelHeader` whose actions align flush-right. A page the left panel already names has no `title` (no label twice) and no row above its content, so switching tabs moves nothing: a page-wide action or note goes in the app's top bar, an action of one thing on its card.
- **`Card` + `CardStack`**: all settings groups sit inside `Card`s stacked with `CardStack`:
  - `title` + optional amber `icon` on the left, card-level `actions` on the right of the title row. A title that is a field (`EditableField`, `ListableField`) takes the row's free width, up to 600px.
  - `subhead` directly under the title row (rendered as `<div className="ui-card-subhead">`, safe for text or `EditableField`).
  - `help` for longer explanations (surfaced via `HelpOverlay` instead of walls of text in the layout).
- **`ActionRow`**: standard horizontal flex row (`gap: 8px`) for buttons or inline control pairs (`inline` removes top margin). Never invent per-screen `.foo-actions` or `.bar-row` CSS duplicates.
- **`ScreenNote`**: muted helper or empty-state line (`.ui-screen-note`).
- **`DisclosureSection`**: unified collapsible toggle (`Advanced`, `Details`, `Session settings`) with chevron icon and proper `aria-expanded`.
- **`FormGrid` + `FormRow`**: two-column form layout (collapsing to one column on narrow viewports). Put explanatory help text in `FormRow`'s `note` prop (shown by `HelpOverlay`); reserve `hint` for short, directly relevant field hints.

---

## 3. Zero Layout Shift (Button & Form Stability)

UI elements must stay visually stable during interactions:

1. **Buttons must not jump when clicked or when state changes.**
   - Prefer `disabled` over mounting/unmounting buttons (e.g. `Read`, `Apply`, `Revert`, `Switch board`, `Remove`).
   - Never swap a safe toggle (`Unlock`) for a destructive button (`Remove`) in the same pixel position under the user's pointer. Keep `Remove` next to `Lock/Unlock` in `disabled` state while locked, and give label-swapping buttons a stable `min-width` (e.g. `.interfaces-lock-btn`, `.i2c-transfer-submit`).
   - Do not change button widths dynamically with long variable names (e.g. row delete confirmation uses fixed `Delete` + `×`, never `Delete <long project name>`).
   - In `SerialTerminal`, keep the line-ending dropdown mounted and `disabled` in Hex mode so trailing controls stay put.
   - In the open right panel header, place conditional `STOP` on the left of right-aligned `.header-icons` so `Play/Pause`, `Eye`, `Bug`, `Write`, `Console`, and `Bluetooth` stay at fixed coordinates when starting a program.
2. **Never insert transient status/error banners above `<CardStack>` or inside button rows.**
   - Clicking a chip, button, or icon must never push cards or command lists down and back up.
3. **A switch never says its row's label again.**
   - In a labelled row (`FormRow`, a card's title) it says its state, `On` / `Off`; on its own it says what it turns on (`Listen`, `Subscribe`). Never two texts of different widths (e.g. `Allowed` ↔ `Not allowed`).

---

## 4. Errors & User Feedback

Separate **user-action errors**, **field validation**, **background activity**, and **tool output**:

| Situation | Mechanism | Layout impact |
|---|---|---|
| **Error from a direct user action** (clicking `Write`, `Read`, `Apply`, `Install`, `Turn off`, `Scan`, `Recover`, `Send`, `Run now`, `Import`, `Run`/`Stop`, changing board ID, session/routing clicks, lifecycle actions) | Global top popup: `useErrorToast().showError(msg)` (`ErrorToastProvider` in `App.tsx`) | Zero shift (fixed top overlay, dismissible with `×`, auto-dismisses after 7 s) |
| **Background / automatic operations** (auto-read on connect, `boardSettings` connect retries, `useRouting` connect load, `probe()`, `SerialTerminal` `Listen` polling) | **Never** trigger `ErrorToast`. Keep silent, update badges/status, or log inside the terminal itself (`Listen`). | Zero shift |
| **Live field validation / compiler diagnostics** (invalid variable initial value while typing, block compiler diagnostics, `PathEditor`, persistent `boardProblems`) | Inline `<FieldError>` attached directly to the field or a dedicated diagnostics card | Integral to the validated field |
| **Integral tool output** (terminal lines, I2C read bytes & log, `CommandTester` read answer, `I2cScanResult`) | Rendered in the tool's own output area | Integral to the tool |
| **Long-running progress** (`Write` / `Read` / VM upload steps) | `.bar-note` in toolbar spacer or spinning icon on the triggered button | Zero shift |

---

## 5. Copy & Naming Conventions

- **Move multi-sentence explanations into `help` / `note` (`HelpOverlay`)** rather than placing paragraphs inline in screens.
- **No internal jargon or developer instructions** in user-facing text (never `"remote ghost"`, `"write manual.md in the device's manual folder"`, `"what hangs on it"`).
- **Consistent terminology across tabs:**
  - Live device presence: `on board` / `not installed` / `suspended` / `other type`
  - Board sync: `Read` / `Write` (toolbar & headers), `Apply` / `Revert` (card-level settings)
  - Clear logs/terminals: `Clear`
  - Board identity: `Board ID`, `Profile`
  - BLE GATT: `Service`, `Characteristic`, `Framed`

---

## 6. Shared Components (`@ui/components`)

Always import from `@ui/components` (`src/ui/components/index.ts`). If a needed reusable UI primitive is missing, add it to `src/ui/components/` first.

| Component | Purpose |
|---|---|
| `PageShell`, `ActionRow`, `ScreenNote`, `DisclosureSection` | Standard screen container, button/control rows, helper notes, collapsible sections |
| `ErrorToastProvider`, `useErrorToast`, `errorText` | Fixed top error popup for failed user actions + shared error-to-string helper |
| `Card`, `CardStack`, `PanelHeader` | Titled cards (`actions`, `subhead`, `help`), stacked cards, panel headers |
| `Button`, `ToggleChip` | Text/icon buttons (`default`, `primary`, `danger`, `dashed`, `sm`, `icon`, `icon-sm`, `block`), toggle pills |
| `TextField`, `NumberField`, `HexField`, `EditableField`, `InlineRename` | Text, validated decimal numbers, validated hexadecimal integers (`0x..`), adorned editable fields (`tag`: a short label inside the frame before the pencil; `error`: an error frame), inline rename |
| `ListableField`, `ChoiceField` | Themed dropdown with groups (the chosen option shown as `group · label`, or the label alone with `showGroup={false}`), hints, badges, upward flip, and **built-in search filtering** (`searchable: 'auto' \| boolean`, auto-enabled at 8+ options; `Enter` picks best match, `Escape` clears filter then closes) |
| `Switch`, `SegmentedSwitch`, `Slider` | Boolean toggles, mutually exclusive segment bars, bounded range sliders |
| `ColorField` | A colour: a round swatch that opens a visual colour dial popover (hue/saturation wheel, brightness bar, quick basic colours) and a stable Reset button; no hex codes |
| `FormRow`, `FormGrid`, `FieldLabel`, `FieldError` | Labelled form controls with `note` (`HelpOverlay`), 2-column grid, inline field validation errors |
| `PaletteSearch`, `PaletteSectionHeader`, `matchesSearch`, `bestMatch` | Search/filter input (reused across Explorers, Add device, and `ListableField`) and collapsible section headers |
| `TreeSlab`, `TreeDisclosure`, `TreeAction`, `TreeChildren` | List/tree rows (`icon`, `label`, `badges`, `actions`, `selected`, `isError`, `refKey`); a row takes no children: badges go in `badges={...}` |
| `Badge`, `TypeBadge`, `TypeLead`, `DeviceTile`, `RefPill` | Semantic badges, type indicators, device tiles, jumpable reference pills (`inline`: the name alone, a link inside a sentence, as in an error's message) |
| `Dialog` | A question over the whole screen: its content offers every way out |
| `LinkPicker` | The window a link button opens: fixed beside the button and inside the window (`placePicker`: below, or above when there is more room there), a search that matches a name or its heading and keeps the headings (Enter takes the best match), the choices under their headings, each heading's on a tile of its own, every other one a shade apart, with full names and type badges; a heading the caller lets fold (`folds`) is folded at first over two choices; Escape, its close button or a press outside closes it |
| `OptionMenu`, `MenuOption`, `ErrorEntry`, `LogLine`, `Sparkline`, `HelpOverlay` | Popover listbox, board error entries, console log lines, live sparklines (a panel one has a time axis under the drawing, `axis`: its start and now at the ends; it may carry `marks`: a dashed line at each moment in its kind's colour, and a legend of the kinds on the axis between its ends; the axis' line is always there, so nothing moves), interactive help overlay |
