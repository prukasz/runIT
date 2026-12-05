import { Button, Card, CardStack, ChoiceField, ColorField, EditableField, FormGrid, FormRow, NumberField, PanelHeader, Slider, Switch } from '@ui/components'
import { BAR_MAX, BAR_MIN, defaultSize, inheritedText, kindLabel, lookOf, lvglLook, objectOf, screenFonts, screenLimits, screenOf, startScreen, textBytes } from './screens'
import type { LookProp, ScreenObject } from './screens'
import { KIND_ICONS } from './ScreensExplorer'
import type { ScreensState } from './useScreens'
import './Screens.css'

/** A coordinate the board takes (an `i16` of SET POS and SIZE). */
const I16_MIN = -32768
const I16_MAX = 32767

/** The name of each colour of the look. */
const COLOR_LABELS: Readonly<Record<Exclude<LookProp, 'font'>, string>> = { textColor: 'Text colour', bgColor: 'Background', borderColor: 'Border', indicatorColor: 'Bar colour' }

/**
 * The look's colours and font of `o` (`lookOf`): each one set or not; not set, what applies shows (the theme's, or the text's
 * colour and font of what it is in). A colour picked is drawn and, while live, sent at every step.
 */
function LookCard({ o, state }: { o: ScreenObject; state: ScreensState }) {
  const props = lookOf(o.kind)
  if (props.length === 0) return null
  const width = state.size?.w ?? 0
  const look = lvglLook(width)
  const passed = inheritedText(state.screens, o.id, look)
  const screen = objectOf(state.screens, screenOf(state.screens, o.id)?.id)
  const theme: Record<Exclude<LookProp, 'font'>, string> = {
    textColor: passed.color,
    bgColor: o.kind === 'container' ? look.container.background : o.kind === 'bar' ? look.bar.trackShown : o.kind === 'label' ? screen?.bgColor ?? look.screen.background : look.screen.background,
    borderColor: look.container.borderColor,
    indicatorColor: look.bar.color,
  }
  const fonts = screenFonts()
  return (
    <Card title="Look" help="Colours and the font on the board. Not set: the theme's, or what the screen or container it is in gives its texts (a text's colour and font are passed on).">
      <FormGrid>
        {props.map((p) => p === 'font'
          ? (
            <FormRow key={p} label="Font">
              <ChoiceField<number> aria-label="Font" value={o.font} emptyLabel={`Passed on (${passed.font} px)`} choices={fonts.map((f) => ({ value: f.px, label: f.label }))}
                onChange={(font) => state.update(o.id, { font })} />
            </FormRow>
          )
          : (
            <FormRow key={p} label={COLOR_LABELS[p]}>
              <ColorField aria-label={COLOR_LABELS[p]} value={o[p]} inherited={theme[p]} onInput={(color) => state.preview(o.id, { [p]: color })} onChange={(color) => state.update(o.id, { [p]: color })} />
            </FormRow>
          ))}
      </FormGrid>
    </Card>
  )
}

/**
 * The right panel of the Screens view: the selected object's name and, for a screen, whether it is shown at start; for a
 * widget its place and size in px (a size left out is the widget's own: a label's text's), a label's text (in bytes, at most
 * the board's limit), a bar's value.
 */
export function ScreenDetails({ state }: { state: ScreensState }) {
  const o = state.selected
  if (!o) return null
  const Icon = KIND_ICONS[o.kind]
  const limit = screenLimits().text
  const own = defaultSize(o.kind)
  const sizeNote = o.kind === 'label' ? 'Empty: the size of its text.' : own ? `Empty: its own, ${own.w} × ${own.h} px.` : undefined
  return (
    <div className="screens-details">
      <PanelHeader icon={<Icon aria-hidden="true" />} title={o.name} />
      <CardStack>
        <Card title={kindLabel(o.kind)}>
          <FormGrid>
            <FormRow label="Name">
              <EditableField aria-label="Name" value={o.name} onChange={(name) => name.trim() && state.update(o.id, { name }, `name:${o.id}`)} />
            </FormRow>
          </FormGrid>
          {o.kind === 'screen' && (
            <Switch label="Shown at start" checked={startScreen(state.screens)?.id === o.id} disabled={startScreen(state.screens)?.id === o.id} onChange={(on) => on && state.setStart(o.id)} />
          )}
        </Card>
        {o.kind !== 'screen' && (
          <Card title="Place" help="In px of the display, from the top left of its parent's content (a container's inside its border and padding).">
            <FormGrid>
              <FormRow label="X"><NumberField aria-label="X" value={o.x ?? 0} min={I16_MIN} max={I16_MAX} integer onCommit={(x) => state.update(o.id, { x }, `x:${o.id}`)} /></FormRow>
              <FormRow label="Y"><NumberField aria-label="Y" value={o.y ?? 0} min={I16_MIN} max={I16_MAX} integer onCommit={(y) => state.update(o.id, { y }, `y:${o.id}`)} /></FormRow>
              <FormRow label="Width" {...(sizeNote ? { note: sizeNote } : {})}><NumberField aria-label="Width" value={o.w} min={1} max={I16_MAX} integer placeholder={own ? String(own.w) : 'Auto'} onCommit={(w) => state.update(o.id, { w, h: o.h ?? own?.h ?? w }, `w:${o.id}`)} /></FormRow>
              <FormRow label="Height" {...(sizeNote ? { note: sizeNote } : {})}><NumberField aria-label="Height" value={o.h} min={1} max={I16_MAX} integer placeholder={own ? String(own.h) : 'Auto'} onCommit={(h) => state.update(o.id, { h, w: o.w ?? own?.w ?? h }, `h:${o.id}`)} /></FormRow>
            </FormGrid>
            {o.w !== undefined && (
              <Button size="sm" onClick={() => state.update(o.id, { w: undefined, h: undefined })}>{o.kind === 'label' ? 'Fit the text' : 'Its own size'}</Button>
            )}
          </Card>
        )}
        {o.kind === 'label' && (
          <Card title="Text">
            <FormRow label="Text" hint={`${textBytes(o.text ?? '')} / ${limit} bytes`}>
              <EditableField aria-label="Text" value={o.text ?? ''} error={textBytes(o.text ?? '') > limit} title={`At most ${limit} bytes (UTF-8)`}
                onChange={(text) => textBytes(text) <= limit && state.update(o.id, { text }, `text:${o.id}`)} />
            </FormRow>
          </Card>
        )}
        <LookCard o={o} state={state} />
        {o.kind === 'bar' && (
          <Card title="Value">
            <Slider label="Value" value={o.value ?? 0} min={BAR_MIN} max={BAR_MAX} step={1} onInput={(value) => state.preview(o.id, { value })} onChange={(value) => state.update(o.id, { value })} />
          </Card>
        )}
      </CardStack>
    </div>
  )
}
