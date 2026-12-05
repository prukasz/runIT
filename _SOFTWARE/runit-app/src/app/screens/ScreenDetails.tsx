import { Button, Card, CardStack, ChoiceField, ColorField, EditableField, FormGrid, FormRow, NumberField, PanelHeader, Slider, Switch } from '@ui/components'
import {
  BAR_MAX, BAR_MIN, defaultSize, effectiveBackground, fontLineHeight, inheritedText, kindLabel, lookOf, lvglLook,
  screenFonts, screenLimits, startScreen, textBytes,
} from './screens'
import type { LookProp, ScreenObject } from './screens'
import { KIND_ICONS } from './ScreensExplorer'
import type { ScreensState } from './useScreens'
import './Screens.css'

/** A coordinate the board takes (an `i16` of SET POS and SIZE). */
const I16_MIN = -32768
const I16_MAX = 32767

/** Short plain labels for the look's colour dials. */
const COLOR_LABELS: Readonly<Record<Exclude<LookProp, 'font'>, string>> = {
  textColor: 'Text',
  bgColor: 'Background',
  borderColor: 'Border',
  indicatorColor: 'Bar fill',
}

/**
 * Colours and font of `o` (`lookOf`): visual colour dials (no hex) and font size. Unset values show what LVGL actually
 * draws (the theme's or parent's); picking a colour previews live on both the canvas and the connected board.
 */
function LookCard({ o, state }: { o: ScreenObject; state: ScreensState }) {
  const props = lookOf(o.kind)
  if (props.length === 0) return null
  const look = lvglLook(state.size?.w ?? 0)
  const passed = inheritedText(state.screens, o.id, look)
  const theme: Record<Exclude<LookProp, 'font'>, string> = {
    textColor: passed.color,
    bgColor: effectiveBackground(state.screens, o.id, look),
    borderColor: look.container.borderColor,
    indicatorColor: look.bar.color,
  }
  const fonts = screenFonts()
  return (
    <Card title="Look" help="Colours and font drawn on the board. Dashed swatch: default from the theme or parent.">
      <FormGrid>
        {props.map((p) => p === 'font'
          ? (
            <FormRow key={p} label="Font">
              <ChoiceField<number>
                aria-label="Font"
                value={o.font}
                emptyLabel={`Default (${passed.font} px)`}
                choices={fonts.map((f) => ({ value: f.px, label: f.label }))}
                onChange={(font) => state.update(o.id, { font })}
              />
            </FormRow>
          )
          : (
            <FormRow key={p} label={COLOR_LABELS[p]}>
              <ColorField
                aria-label={COLOR_LABELS[p]}
                value={o[p]}
                inherited={theme[p]}
                onInput={(color) => state.preview(o.id, { [p]: color })}
                onChange={(color) => state.update(o.id, { [p]: color })}
              />
            </FormRow>
          ))}
      </FormGrid>
    </Card>
  )
}

/**
 * The right panel of the Screens view: one compact card for the object's identity & primary content (start screen,
 * label text, or bar value), one for Look (colour dials + font), and one for Position & size on widgets.
 */
export function ScreenDetails({ state }: { state: ScreensState }) {
  const o = state.selected
  if (!o) return null
  const Icon = KIND_ICONS[o.kind]
  const limit = screenLimits().text
  const own = defaultSize(o.kind)
  const look = lvglLook(state.size?.w ?? 0)
  const lineH = fontLineHeight(o.font ?? inheritedText(state.screens, o.id, look).font)
  const autoW = own?.w ?? 80
  const autoH = own?.h ?? lineH
  const isStart = o.kind === 'screen' && startScreen(state.screens)?.id === o.id
  return (
    <div className="screens-details">
      <PanelHeader icon={<Icon aria-hidden="true" />} title={o.name} />
      <CardStack>
        <Card title={kindLabel(o.kind)}>
          <FormGrid>
            <FormRow label="Name">
              <EditableField aria-label="Name" value={o.name} onChange={(name) => name.trim() && state.update(o.id, { name }, `name:${o.id}`)} />
            </FormRow>
            {o.kind === 'label' && (
              <FormRow label="Text" hint={`${textBytes(o.text ?? '')} / ${limit} B`}>
                <EditableField
                  aria-label="Text"
                  value={o.text ?? ''}
                  error={textBytes(o.text ?? '') > limit}
                  title={`At most ${limit} bytes (UTF-8)`}
                  onChange={(text) => textBytes(text) <= limit && state.update(o.id, { text }, `text:${o.id}`)}
                />
              </FormRow>
            )}
          </FormGrid>
          {o.kind === 'screen' && (
            <Switch label="Start screen" checked={isStart} disabled={isStart} onChange={(on) => on && state.setStart(o.id)} />
          )}
          {o.kind === 'bar' && (
            <Slider
              label="Value"
              value={o.value ?? 0}
              min={BAR_MIN}
              max={BAR_MAX}
              step={1}
              onInput={(value) => state.preview(o.id, { value })}
              onChange={(value) => state.update(o.id, { value })}
            />
          )}
        </Card>
        <LookCard o={o} state={state} />
        {o.kind !== 'screen' && (
          <Card
            title="Position & size"
            help="In display pixels, from the top left of its parent (inside a container's padding). Empty size uses the widget's automatic size."
            actions={(
              <Button size="sm" disabled={o.w === undefined && o.h === undefined} onClick={() => state.update(o.id, { w: undefined, h: undefined })}>
                Auto size
              </Button>
            )}
          >
            <FormGrid>
              <FormRow label="X"><NumberField aria-label="X" value={o.x ?? 0} min={I16_MIN} max={I16_MAX} integer onCommit={(x) => state.update(o.id, { x }, `x:${o.id}`)} /></FormRow>
              <FormRow label="Y"><NumberField aria-label="Y" value={o.y ?? 0} min={I16_MIN} max={I16_MAX} integer onCommit={(y) => state.update(o.id, { y }, `y:${o.id}`)} /></FormRow>
              <FormRow label="Width"><NumberField aria-label="Width" value={o.w} min={1} max={I16_MAX} integer placeholder={own ? String(own.w) : 'Auto'} onCommit={(w) => state.update(o.id, { w, h: o.h ?? autoH }, `w:${o.id}`)} /></FormRow>
              <FormRow label="Height"><NumberField aria-label="Height" value={o.h} min={1} max={I16_MAX} integer placeholder={own ? String(own.h) : 'Auto'} onCommit={(h) => state.update(o.id, { h, w: o.w ?? autoW }, `h:${o.id}`)} /></FormRow>
            </FormGrid>
          </Card>
        )}
      </CardStack>
    </div>
  )
}
