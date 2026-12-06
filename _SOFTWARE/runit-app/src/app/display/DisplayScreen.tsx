import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Activity, Play, PlugZap, RotateCcw, Sparkles, Square, Unplug } from 'lucide-react'
import { bundledEnums } from '@backend'
import type { CatalogEntry, FieldValues } from '@backend'
import { ActionRow, Badge, Button, Card, CardStack, ChoiceField, DisclosureSection, EditableField, FormGrid, FormRow, NumberField, PageShell, ScreenNote, Slider, Switch, useErrorToast } from '@ui/components'
import type { Choice } from '@ui/components'
import type { ProjectFile } from '../project/projectFile'
import { FieldsForm } from '../devices/FieldsForm'
import { spiBus, withScreen } from './display'
import { displayOrientation, effectiveRotation, EMPTY_SCREENS, isRotation, setScreenRotation } from '../screens/screens'
import type { ScreenRotation } from '../screens/screens'
import { DEVICE_COMMANDS, baseConfig, showAnswer } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import type { DevicesState } from '../devices/useDevices'
import { useBusy } from '../useBusy'
import { PresetField } from '../devices/PresetField'

/** No device (`SYS_DEVICE_ID_NONE` in enums.json): an empty adapter's display, a screen with no touch. */
const DEVICE_NONE = bundledEnums().device_id!.members.find((m) => m.name === 'SYS_DEVICE_ID_NONE')!.value

/** The field a write of a command of a service or contract takes, as its descriptor gives it (choices, range, default). */
const writeField = (entry: CatalogEntry, command: string, id: string) =>
  entry.commands.get(command)!.write!.args!.fields.find((f) => f.id === id)!

type RenderPhase = 'idle' | 'stopped' | 'running'

/** The screen's panel: its wiring/presets, live Install/Uninstall/Reset, backlight PWM slider and health read. */
function DisplayPanel({ device, devices, onBeforeRemove, tools }: {
  device: DeviceInfo
  devices: DevicesState
  onBeforeRemove?: () => Promise<void>
  /** The engine's seldom-used buttons, with the panel's under Advanced. */
  tools?: ReactNode
}) {
  const { showError } = useErrorToast()
  const type = device.type
  const live = devices.live.get(device.id)
  const present = devices.isPresent(device.id)
  const own = devices.project.devices.find((d) => d.id === device.id)
  const { busy, run: go } = useBusy(devices.explain, devices.probe)
  const backlight = writeField(devices.services.catalog.contract('DISPLAY'), 'BACKLIGHT', 'brightness_duty')
  const [brightness, setBrightness] = useState<number>(typeof device.config.brightness_default === 'number' ? device.config.brightness_default : backlight.max!)
  const [healthText, setHealthText] = useState<string | undefined>()

  useEffect(() => {
    if (!present) {
      setHealthText(undefined)
      return
    }
    let cancelled = false
    devices.services.device(device.id, 'DISPLAY', 'BACKLIGHT', undefined, { side: 'read' })
      .then(({ value }) => {
        if (!cancelled && value && typeof value === 'object' && !Array.isArray(value)) {
          const duty = (value as { brightness_duty?: unknown }).brightness_duty
          if (typeof duty === 'number') setBrightness(duty)
        }
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [present, device.id, devices.services])

  const install = () => own && go(async () => {
    if (present) await onBeforeRemove?.()
    await devices.install(own)
  })

  const uninstall = () => go(async () => {
    await onBeforeRemove?.()
    await devices.uninstall(device.id)
  })
  const reset = () => go(() => devices.services.device(device.id, devices.lifecycle.id, DEVICE_COMMANDS.reset))

  const changeBrightness = (duty: number) => {
    setBrightness(duty)
    if (!present) return
    void devices.services.device(device.id, 'DISPLAY', 'BACKLIGHT', { brightness_duty: duty }, { side: 'write' })
      .catch((failure) => showError(devices.explain(failure)))
  }

  const checkHealth = () => go(async () => {
    const { value } = await devices.services.device(device.id, 'DISPLAY', 'HEALTH', undefined, { side: 'read' })
    const command = devices.services.catalog.contract('DISPLAY').commands.get('HEALTH')
    if (command) setHealthText(showAnswer(command, 'read', value, devices.nameOf, devices.pinName, device.id))
  })

  const context = { devices: devices.devices, own: device, board: devices.board }

  return (
    <>
      {present && (
        <FormGrid>
          <FormRow className="is-wide" label="Backlight">
            <Slider
              label="Backlight"
              disabled={!present || busy}
              value={brightness}
              min={0}
              max={backlight.max!}
              step={64}
              format={(n) => `${Math.round((n / backlight.max!) * 100)}%`}
              onChange={changeBrightness}
            />
          </FormRow>
        </FormGrid>
      )}
      {healthText && <ScreenNote>{healthText}</ScreenNote>}
      {type?.config && (
        <DisclosureSection label="Panel configuration" defaultOpen={!present}>
          {!device.system && (
            <FormGrid>
              <FormRow label="Name">
                <EditableField value={device.name} maxLength={48} aria-label="Display name"
                  onChange={(name) => devices.updateDevice(device.id, (d) => ({ ...d, name }), `device-name:${device.id}`)} />
              </FormRow>
              {type.presets && type.presets.length > 0 && (
                <FormRow label="Preset">
                  <PresetField label="Display preset" devices={devices.devices} presets={type.presets} config={device.config}
                    onApply={(values) => devices.updateDevice(device.id, (d) => ({ ...d, config: { ...d.config, ...values } }))} />
                </FormRow>
              )}
            </FormGrid>
          )}
          <FieldsForm
            layout={type.config}
            values={device.config}
            context={context}
            disabled={device.system}
            onChange={(config: FieldValues) => devices.updateDevice(device.id, (d) => ({ ...d, config }), `device-config:${device.id}`)}
          />
          {!device.system && (
            <ActionRow>
              <Button size="sm" onClick={() => devices.updateDevice(device.id, (d) => ({ ...d, config: baseConfig(type, devices.board, devices.scope) }))}>
                <RotateCcw aria-hidden="true" />Defaults
              </Button>
            </ActionRow>
          )}
        </DisclosureSection>
      )}
      <DisclosureSection label="Advanced">
        <ActionRow>
          {tools}
          {own && (
            <>
              <Button size="sm" disabled={!devices.connected || busy}
                title={present ? 'Reinstall on the board with current settings' : 'Install on the board now'}
                onClick={() => void install()}>
                <PlugZap aria-hidden="true" />{present ? 'Reinstall' : 'Install'}
              </Button>
              {present && (
                <Button size="sm" disabled={!devices.connected || busy} title="Uninstall from the board" onClick={() => void uninstall()}>
                  <Unplug aria-hidden="true" />Uninstall
                </Button>
              )}
            </>
          )}
          <Button size="sm" disabled={!present || busy} title="Reset panel" onClick={() => void reset()}>
            <RotateCcw aria-hidden="true" />Reset
          </Button>
          <Button size="sm" disabled={!present || busy} title="Read panel power mode (RDDPM)" onClick={() => void checkHealth()}>
            <Activity aria-hidden="true" />Health
          </Button>
        </ActionRow>
      </DisclosureSection>
    </>
  )
}

/**
 * Project → Board → Display: manages DISPLAY devices (wiring, presets, backlight, health) and the
 * board's LVGL render adapter (`RENDER`: install, pool size, refresh rate, rotation, start/stop/reset, test screen).
 */
export function DisplayScreen({ devices, owner, profileMode = false, locked = false }: {
  devices: DevicesState
  /** Where the screen turned on is made: the project, or the board profile in its mode. */
  owner: { readonly project: ProjectFile; readonly edit: (change: (p: ProjectFile) => ProjectFile) => void }
  profileMode?: boolean
  locked?: boolean
}) {
  const { showError } = useErrorToast()
  const displays = devices.devices.filter((d) => d.type?.contracts?.includes('DISPLAY'))

  const [displayId, setDisplayId] = useState<number | undefined>(() => displays[0]?.id)
  const pool = writeField(devices.services.catalog.service('RENDER'), 'INSTALL', 'heap_bytes')
  const refresh = writeField(devices.services.catalog.service('RENDER'), 'INSTALL', 'refresh_hz')
  const rotations = writeField(devices.services.catalog.service('RENDER'), 'ROTATION', 'rotation').choices!.map((c): Choice<number> => ({ value: Number(c.value), label: c.label, ...(c.description ? { description: c.description } : {}) }))
  const [poolKb, setPoolKb] = useState<number>(Number(pool.default) / 1024)
  const [refreshHz, setRefreshHz] = useState<number>(Number(refresh.default))
  const [phase, setPhase] = useState<RenderPhase>('idle')
  const [installedDisplay, setInstalledDisplay] = useState<number | undefined>()
  const { busy, run } = useBusy(devices.explain)

  const screen = displays.find((d) => d.id === displayId) ?? displays[0]
  const rotation: ScreenRotation = screen
    ? (profileMode ? displayOrientation(screen) : effectiveRotation(owner.project.screens ?? EMPTY_SCREENS, screen))
    : 0

  // Keep selected display aligned when displays are added or removed.
  const firstDisplayId = displays[0]?.id
  useEffect(() => {
    if (displayId === undefined || !displays.some((d) => d.id === displayId)) {
      setDisplayId(firstDisplayId)
    }
  }, [displayId, firstDisplayId, displays])

  // Sync live RENDER state from the board when connected.
  useEffect(() => {
    if (!devices.connected) {
      setPhase('idle')
      setInstalledDisplay(undefined)
      return
    }
    let cancelled = false
    const sync = async () => {
      try {
        const { value } = await devices.services.call('RENDER', 'INSTALL', undefined, { side: 'read' })
        if (!cancelled && value && typeof value === 'object' && !Array.isArray(value)) {
          const rec = value as { display?: number; heap_bytes?: number; refresh_hz?: number }
          if (typeof rec.display === 'number' && rec.display !== DEVICE_NONE) {
            setInstalledDisplay(rec.display)
            setDisplayId(rec.display)
            if (typeof rec.heap_bytes === 'number' && rec.heap_bytes >= pool.min!) setPoolKb(Math.round(rec.heap_bytes / 1024))
            if (typeof rec.refresh_hz === 'number' && rec.refresh_hz >= refresh.min!) setRefreshHz(rec.refresh_hz)
            setPhase((prev) => (prev === 'idle' ? 'running' : prev))
          } else {
            setInstalledDisplay(undefined)
            setPhase('idle')
          }
        }
      } catch (failure) {
        if (!cancelled) showError(devices.explain(failure))
      }
    }
    void sync()
    return () => { cancelled = true }
  }, [devices.connected, devices.services, devices.explain, showError, pool, refresh])

  const selectedPresent = displayId !== undefined && devices.isPresent(displayId)
  const renderInstalled = installedDisplay !== undefined && phase !== 'idle'

  const installAndStartTest = () => {
    if (displayId === undefined) return
    void run(async () => {
      // The display itself is put on the board first, when it is not there yet.
      const own = devices.project.devices.find((d) => d.id === displayId)
      if (!selectedPresent && own) {
        await devices.install(own)
        void devices.probe()
      }
      await devices.services.call('RENDER', 'RESET', undefined, { side: 'write' })
      await devices.services.call('RENDER', 'INSTALL', {
        display: displayId,
        touch: DEVICE_NONE,
        heap_bytes: poolKb * 1024,
        refresh_hz: refreshHz,
      }, { side: 'write' })
      setInstalledDisplay(displayId)
      await devices.services.call('RENDER', 'ROTATION', { rotation }, { side: 'write' })
      await devices.services.call('RENDER', 'TEST_SCREEN', undefined, { side: 'write' })
      await devices.services.call('RENDER', 'START', undefined, { side: 'write' })
      setPhase('running')
    })
  }

  const startRender = () => run(async () => {
    await devices.services.call('RENDER', 'START', undefined, { side: 'write' })
    setPhase('running')
  })

  const stopRender = () => run(async () => {
    await devices.services.call('RENDER', 'STOP', undefined, { side: 'write' })
    setPhase('stopped')
  })

  const drawTestScreen = () => run(async () => {
    await devices.services.call('RENDER', 'TEST_SCREEN', undefined, { side: 'write' })
  })

  const resetRender = () => run(async () => {
    await devices.services.call('RENDER', 'RESET', undefined, { side: 'write' })
    setInstalledDisplay(undefined)
    setPhase('idle')
  })

  const changeRotation = (next: number | undefined) => {
    if (!isRotation(next)) return
    if (profileMode) {
      if (screen && !locked) {
        devices.updateDevice(screen.id, (d) => ({ ...d, config: { ...d.config, orientation: next } }), `device-config:${screen.id}`)
      }
    } else {
      const base = screen ? displayOrientation(screen) : 0
      owner.edit((p) => {
        const screens = setScreenRotation(p.screens ?? EMPTY_SCREENS, next, base)
        if (screens.objects.length > 0 || screens.rotation !== undefined) return { ...p, screens }
        const { screens: _gone, ...rest } = p
        return rest
      })
    }
    if (!renderInstalled || !devices.connected) return
    void run(async () => {
      await devices.services.call('RENDER', 'ROTATION', { rotation: next }, { side: 'write' })
    })
  }

  const displayChoices: Choice<number>[] = displays.map((d) => ({
    value: d.id,
    label: `#${d.id} · ${d.name}`,
    description: devices.connected ? (devices.isPresent(d.id) ? 'Installed on board' : 'Not installed on board') : undefined,
  }))

  const statusTone = phase === 'running' ? 'success' : phase === 'stopped' ? 'warning' : 'neutral'
  const statusLabel = phase === 'running' ? 'Rendering' : phase === 'stopped' ? 'Paused' : 'Idle'

  const bus = spiBus(devices.devices)
  // A bus with no pin set is refused by the board: its pins are the SPI tab's.
  const busNoPins = bus !== undefined && !Object.values(bus.config).some((v) => v !== null && typeof v === 'object' && 'pin' in v)

  const toggle = (on: boolean) => {
    if (on) return owner.edit((p) => withScreen(p, devices.devices, devices.board, devices.catalog, devices.scope))
    if (!screen) return
    void run(async () => {
      if (installedDisplay === screen.id && devices.connected) await resetEngine()
      devices.removeDevice(screen.id)
    })
  }
  const resetEngine = async () => {
    await devices.services.call('RENDER', 'RESET', undefined, { side: 'write' }).catch(() => undefined)
    setInstalledDisplay(undefined)
    setPhase('idle')
  }
  const switchTitle = locked ? 'The board profile is locked: unlock it to change its screen'
    : screen?.system ? "The board profile's screen: changed in the board profile"
    : screen ? 'Turn off: the display leaves the project' : bus ? 'Turn on: adds an SPI colour display on the SPI bus' : 'Turn an SPI bus on first, in Interfaces → SPI'

  return (
    <PageShell>
      <CardStack>
        <Card
          title="LVGL screen"
          icon={<Sparkles aria-hidden="true" />}
          help="An SPI colour display bound to LVGL: its memory pool, DMA buffers and rendering."
          {...(screen ? {} : { subhead: 'Draws on an SPI colour display.' })}
          actions={(
            <ActionRow inline>
              {screen && devices.connected && <Badge tone={statusTone} size="compact">{statusLabel}</Badge>}
              <span title={switchTitle}><Switch label={screen ? 'On' : 'Off'} checked={screen !== undefined} disabled={locked || busy || screen?.system === true || (!screen && !bus)} onChange={toggle} /></span>
            </ActionRow>
          )}
        >
          {!screen && !bus && <ScreenNote>Needs an SPI bus: turn one on in Interfaces → SPI.</ScreenNote>}
          {screen && (
            <>
              {busNoPins && <ScreenNote>The SPI bus has no pins yet: set them in Interfaces → SPI.</ScreenNote>}
          <FormGrid>
            {displays.length > 1 && <FormRow label="Display">
              <ChoiceField<number>
                aria-label="LVGL display device"
                value={displayId}
                choices={displayChoices}
                placeholder="No display"
                disabled={busy}
                onChange={(id) => id !== undefined && setDisplayId(id)}
              />
            </FormRow>}
            <FormRow label="Rotation">
              <ChoiceField<number>
                aria-label="LVGL screen rotation"
                value={rotation}
                choices={rotations}
                disabled={busy || (profileMode && locked)}
                onChange={changeRotation}
              />
            </FormRow>
            <FormRow label="LVGL pool (KB)" note="32 KB recommended on ESP32 without PSRAM; up to 200 KB with PSRAM.">
              <NumberField
                aria-label="LVGL pool in KB"
                value={poolKb}
                min={pool.min! / 1024}
                max={pool.max! / 1024}
                step={8}
                integer
                disabled={busy}
                onCommit={(v) => setPoolKb(Math.max(pool.min! / 1024, Math.min(pool.max! / 1024, v)))}
              />
            </FormRow>
            <FormRow label="Refresh rate (Hz)">
              <NumberField
                aria-label="LVGL refresh rate in Hz"
                value={refreshHz}
                min={refresh.min}
                max={refresh.max}
                step={1}
                integer
                disabled={busy}
                onCommit={(v) => setRefreshHz(Math.max(refresh.min!, Math.min(refresh.max!, v)))}
              />
            </FormRow>
          </FormGrid>

          <ActionRow>
            <Button size="sm" variant="primary" disabled={!devices.connected || busy || phase === 'running'} title={devices.connected ? 'Put the display on the board and draw on it' : 'Connect the board first'}
              onClick={() => (phase === 'stopped' ? void startRender() : installAndStartTest())}>
              <Play aria-hidden="true" />{phase === 'stopped' ? 'Resume' : 'Start test screen'}
            </Button>
            <Button size="sm" disabled={!devices.connected || busy || phase !== 'running'} onClick={() => void stopRender()}>
              <Square aria-hidden="true" />Stop
            </Button>
          </ActionRow>
              <DisplayPanel
                key={screen.id}
                device={screen}
                devices={devices}
                tools={<>
                  <Button size="sm" disabled={!devices.connected || busy || !renderInstalled} onClick={() => void drawTestScreen()}>
                    <Sparkles aria-hidden="true" />Redraw test
                  </Button>
                  <Button size="sm" disabled={!devices.connected || busy || !renderInstalled} onClick={() => void resetRender()}>
                    <RotateCcw aria-hidden="true" />Reset engine
                  </Button>
                </>}
                onBeforeRemove={async () => { if (installedDisplay === screen.id && devices.connected) await resetEngine() }}
              />
            </>
          )}
        </Card>
      </CardStack>
    </PageShell>
  )
}
