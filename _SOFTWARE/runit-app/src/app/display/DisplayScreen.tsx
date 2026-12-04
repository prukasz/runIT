import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Activity, Monitor, Play, PlugZap, RotateCcw, Sparkles, Square, Unplug } from 'lucide-react'
import type { FieldValues } from '@backend'
import { ActionRow, Badge, Button, Card, CardStack, ChoiceField, DisclosureSection, EditableField, FormGrid, FormRow, NumberField, PageShell, ScreenNote, Slider, Switch, useErrorToast } from '@ui/components'
import type { Choice } from '@ui/components'
import type { ProjectFile } from '../project/projectFile'
import { FieldsForm } from '../devices/FieldsForm'
import { spiBus, withScreen } from './display'
import { DEVICE_COMMANDS, baseConfig } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import type { DevicesState } from '../devices/useDevices'

const DEVICE_NONE = 0xff

const ROTATION_CHOICES: readonly Choice<number>[] = [
  { value: 0, label: '0° (Portrait)' },
  { value: 1, label: '90° (Landscape)' },
  { value: 2, label: '180° (Portrait flip)' },
  { value: 3, label: '270° (Landscape flip)' },
]

const HEALTH_LABELS: Readonly<Record<number, string>> = {
  0: 'Unknown (SDO not wired)',
  1: 'OK',
  2: 'Restarted',
  3: 'No answer',
}

type RenderPhase = 'idle' | 'stopped' | 'running'

const sameVal = (a: unknown, b: unknown): boolean =>
  a === b || (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b))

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
  const present = devices.connected && live?.state === 'present'
  const own = devices.project.devices.find((d) => d.id === device.id)
  const [busy, setBusy] = useState(false)
  const [brightness, setBrightness] = useState<number>(typeof device.config.brightness_default === 'number' ? device.config.brightness_default : 4095)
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

  const go = async (work: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await work()
    } catch (failure) {
      showError(devices.explain(failure))
    } finally {
      setBusy(false)
      void devices.probe()
    }
  }

  const install = () => own && go(async () => {
    if (present) {
      await onBeforeRemove?.()
      await devices.services.device(device.id, devices.lifecycle.id, DEVICE_COMMANDS.remove)
    }
    await devices.services.create(own.id, own.type, own.config)
  })

  const uninstall = () => go(async () => {
    await onBeforeRemove?.()
    await devices.services.device(device.id, devices.lifecycle.id, DEVICE_COMMANDS.remove)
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
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const rec = value as { health?: number; power_mode?: number }
      const label = HEALTH_LABELS[rec.health ?? 0] ?? String(rec.health ?? '?')
      const hex = typeof rec.power_mode === 'number' ? ` (RDDPM 0x${rec.power_mode.toString(16).toUpperCase().padStart(2, '0')})` : ''
      setHealthText(`${label}${hex}`)
    }
  })

  const presets = (type?.presets ?? []).map((p): Choice<string> => ({ value: p.id, label: p.label, ...(p.description ? { description: p.description } : {}) }))
  const activePreset = (type?.presets ?? []).find((p) => Object.entries(p.values).every(([k, v]) => sameVal(device.config[k], v)))?.id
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
              max={4095}
              step={64}
              format={(n) => `${Math.round((n / 4095) * 100)}%`}
              onChange={changeBrightness}
            />
          </FormRow>
        </FormGrid>
      )}
      {healthText && <ScreenNote>Panel health: {healthText}</ScreenNote>}
      {type?.config && (
        <DisclosureSection label="Panel configuration" defaultOpen={!present}>
          {!device.system && (
            <FormGrid>
              <FormRow label="Name">
                <EditableField value={device.name} maxLength={48} aria-label="Display name"
                  onChange={(name) => devices.updateDevice(device.id, (d) => ({ ...d, name }), `device-name:${device.id}`)} />
              </FormRow>
              {presets.length > 0 && (
                <FormRow label="Preset">
                  <ChoiceField<string>
                    aria-label="Display preset"
                    value={activePreset}
                    choices={presets}
                    placeholder="Apply a preset…"
                    onChange={(id) => {
                      const preset = type.presets?.find((p) => p.id === id)
                      if (preset) devices.updateDevice(device.id, (d) => ({ ...d, config: { ...d.config, ...preset.values } }))
                    }}
                  />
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
export function DisplayScreen({ devices, owner, locked = false }: {
  devices: DevicesState
  /** Where the screen turned on is made: the project, or the board profile in its mode. */
  owner: { readonly project: ProjectFile; readonly edit: (change: (p: ProjectFile) => ProjectFile) => void }
  locked?: boolean
}) {
  const { showError } = useErrorToast()
  const displays = devices.devices.filter((d) => d.type?.contracts?.includes('DISPLAY'))

  const [displayId, setDisplayId] = useState<number | undefined>(() => displays[0]?.id)
  const [poolKb, setPoolKb] = useState<number>(32)
  const [refreshHz, setRefreshHz] = useState<number>(30)
  const [rotation, setRotation] = useState<number>(0)
  const [phase, setPhase] = useState<RenderPhase>('idle')
  const [installedDisplay, setInstalledDisplay] = useState<number | undefined>()
  const [busy, setBusy] = useState(false)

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
            if (typeof rec.heap_bytes === 'number' && rec.heap_bytes >= 32768) setPoolKb(Math.round(rec.heap_bytes / 1024))
            if (typeof rec.refresh_hz === 'number' && rec.refresh_hz >= 1) setRefreshHz(rec.refresh_hz)
            setPhase((prev) => (prev === 'idle' ? 'running' : prev))
            const rotRes = await devices.services.call('RENDER', 'ROTATION', undefined, { side: 'read' })
            if (!cancelled && rotRes.value && typeof rotRes.value === 'object' && !Array.isArray(rotRes.value)) {
              const rot = (rotRes.value as { rotation?: number }).rotation
              if (typeof rot === 'number') setRotation(rot)
            }
          } else {
            setInstalledDisplay(undefined)
            setPhase('idle')
          }
        }
      } catch {
        // Ignore if connected firmware has no RENDER service
      }
    }
    void sync()
    return () => { cancelled = true }
  }, [devices.connected, devices.services])

  const selectedPresent = displayId !== undefined && devices.connected && devices.live.get(displayId)?.state === 'present'
  const renderInstalled = installedDisplay !== undefined && phase !== 'idle'

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    try {
      await work()
    } catch (failure) {
      showError(devices.explain(failure))
    } finally {
      setBusy(false)
    }
  }

  const installAndStartTest = () => {
    if (displayId === undefined) return
    void run(async () => {
      // The display itself is put on the board first, when it is not there yet.
      const own = devices.project.devices.find((d) => d.id === displayId)
      if (!selectedPresent && own) {
        await devices.services.create(own.id, own.type, own.config)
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
      if (rotation !== 0) {
        await devices.services.call('RENDER', 'ROTATION', { rotation }, { side: 'write' })
      }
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
    if (next === undefined) return
    setRotation(next)
    if (!renderInstalled || !devices.connected) return
    void run(async () => {
      await devices.services.call('RENDER', 'ROTATION', { rotation: next }, { side: 'write' })
    })
  }

  const displayChoices: Choice<number>[] = displays.map((d) => ({
    value: d.id,
    label: `#${d.id} · ${d.name}`,
    description: devices.connected ? (devices.live.get(d.id)?.state === 'present' ? 'Installed on board' : 'Not installed on board') : undefined,
  }))

  const statusTone = phase === 'running' ? 'success' : phase === 'stopped' ? 'warning' : 'neutral'
  const statusLabel = phase === 'running' ? 'Rendering' : phase === 'stopped' ? 'Paused' : 'Idle'

  const screen = displays.find((d) => d.id === displayId) ?? displays[0]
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
                choices={ROTATION_CHOICES}
                disabled={busy}
                onChange={changeRotation}
              />
            </FormRow>
            <FormRow label="LVGL pool (KB)" note="32 KB recommended on ESP32 without PSRAM; up to 200 KB with PSRAM.">
              <NumberField
                aria-label="LVGL pool in KB"
                value={poolKb}
                min={32}
                max={200}
                step={8}
                integer
                disabled={busy}
                onCommit={(v) => setPoolKb(Math.max(32, Math.min(200, v)))}
              />
            </FormRow>
            <FormRow label="Refresh rate (Hz)">
              <NumberField
                aria-label="LVGL refresh rate in Hz"
                value={refreshHz}
                min={1}
                max={60}
                step={1}
                integer
                disabled={busy}
                onCommit={(v) => setRefreshHz(Math.max(1, Math.min(60, v)))}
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
