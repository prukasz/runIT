import { Card, CardStack, FormRow, PageShell, ScreenNote, SegmentedSwitch, Slider, Switch } from '@ui/components'
import { useAppPrefs } from './AppPrefs'
import type { useAppZoom } from './useAppZoom'

/*
 * The Project view's App settings tab: local preferences for this computer (not stored in the project or on the board).
 */

const percent = (factor: number) => `${Math.round(factor * 100)} %`

export function AppSettingsScreen({ zoom, theme, onTheme }: { zoom: ReturnType<typeof useAppZoom>; theme: 'dark' | 'light'; onTheme: (theme: 'dark' | 'light') => void }) {
  const prefs = useAppPrefs()
  return (
    <PageShell title="App settings">
      <CardStack>
        <Card title="Theme">
          <FormRow label="Appearance">
            <SegmentedSwitch label="Theme" value={theme} options={[['dark', 'Dark'], ['light', 'Light']]} onChange={onTheme} />
          </FormRow>
        </Card>
        <Card title="Interface scale" help="Adjusts overall UI scale. Ctrl + / Ctrl − also change it, Ctrl 0 resets to 130 %.">
          {zoom.zoom === undefined
            ? <ScreenNote>Available in the desktop app. In a browser, use browser zoom (Ctrl + / Ctrl −).</ScreenNote>
            : (
              <FormRow label="Scale">
                <Slider label="Interface scale" min={0.7} max={2} step={0.1} value={zoom.zoom} format={percent} onChange={zoom.setZoom} />
              </FormRow>
            )}
        </Card>
        <Card title="Controls" help="Fields marked by descriptors as ranges or two-state choices can render as sliders or switches.">
          <FormRow label="Sliders for ranges" note="Show bounded numeric fields as sliders instead of number inputs.">
            <Switch label="Use sliders" checked={prefs.sliders} onChange={prefs.setSliders} />
          </FormRow>
          <FormRow label="Switches for on / off" note="Show two-state choices as toggle switches instead of dropdowns.">
            <Switch label="Use switches" checked={prefs.switches} onChange={prefs.setSwitches} />
          </FormRow>
        </Card>
        <Card title="Board profiles" help="The built-in profiles (runIT PCB, the devkits) are locked: unlocking one makes a copy of it to change. With this on, it is unlocked and changed in place instead; Restore (Board profile) takes it back as it ships.">
          <FormRow label="Edit built-in profiles" note="Unlock and change a built-in board profile in place instead of making a copy.">
            <Switch label="Edit built-in profiles" checked={prefs.builtInEdits} onChange={prefs.setBuiltInEdits} />
          </FormRow>
        </Card>
      </CardStack>
    </PageShell>
  )
}
