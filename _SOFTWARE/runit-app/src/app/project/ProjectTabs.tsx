import { useState } from 'react'
import { Cable, CircuitBoard, Cpu, Monitor, Network, Radar, ScrollText, SlidersHorizontal, Waypoints, Zap } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Badge, DeviceTile, PaletteSectionHeader, TreeSlab } from '@ui/components'
import type { SettingSection } from '../settings/settings'
import type { BoardSettingsState } from '../settings/useBoardSettings'
import { useErrors } from '../console/useConsole'

/*
 * The tabs of the Project view's left panel, under the project (its landing page, App.tsx `ProjectSummary`), one list: what the
 * board is made of, linked to and set to. The services' settings (settings/settings.ts) are tabs of it: a section that belongs to
 * another tab is shown on it (`MERGED_INTO`: the Bluetooth ways' on Connections, the power manager's on Power), every other one
 * is a tab of its own. The sessions' one setting, this board's id, is the Boards tab's own field. Then the Interfaces
 * group, a tab per kind of controller with how many are free; under it the app's own settings. In the board profile mode
 * (`profile`, App.tsx; Board profile, first under Board, enters it and leaves it) only what the board is made of: Connections,
 * Power, Display and the Interfaces.
 */

/** The tab id of the project itself: the landing page. */
export const PROJECT_TAB = 'project'

/** The tab of the project's other boards (boards/BoardsScreen.tsx). */
export const BOARDS_TAB = 'boards'

/** The tab of the board's connections: its providers, what they carry, their sessions (routing/ConnectionsScreen.tsx) and the Bluetooth ways. */
export const CONNECTIONS_TAB = 'connections'

/** The tabs of the chip's interface controllers, one per kind (interfaces/InterfacesScreen.tsx), in the Interfaces group. */
export const UART_TAB = 'interfaces:uart'
export const I2C_TAB = 'interfaces:i2c'
export const SPI_TAB = 'interfaces:spi'

/** The tab of the board's power: the Live power display (power/PowerDisplayScreen.tsx) and the power manager's settings. */
export const POWER_TAB = 'power'

/** The tab of the board's display panels and LVGL render engine (display/DisplayScreen.tsx). */
export const DISPLAY_TAB = 'display'

/** The tab of the app's own settings (appSettings/AppSettingsScreen.tsx). */
export const APP_TAB = 'app-settings'

/** The settings sections shown on another tab, by their service's id. */
const MERGED_INTO: Readonly<Record<string, string>> = { BLE: CONNECTIONS_TAB, POWER_MANAGER: POWER_TAB }

/** The sections not shown as generic settings: SESSION is on Boards. */
const NOT_SETTINGS = new Set(['SESSION'])

/** The tab a settings section is on: the one it belongs to, else its own. */
export const sectionTab = (section: SettingSection): string => MERGED_INTO[section.service.id] ?? `settings:${section.service.id}`

/** The sections with settings the project shows. */
export const projectSections = (sections: readonly SettingSection[], projectKey: number | undefined): SettingSection[] =>
  sections.filter((s) => s.service.key !== projectKey && !NOT_SETTINGS.has(s.service.id))

/** The sections tab `tab` shows. */
export const sectionsOn = (sections: readonly SettingSection[], tab: string): SettingSection[] => sections.filter((s) => sectionTab(s) === tab)

/** The section's settings say something the board does not have. */
const differs = (section: SettingSection, state: BoardSettingsState): boolean =>
  section.groups.some((g) => g.recordId !== undefined && state.formDiffers(g)) || section.tables.some((t) => state.tableDiffers(t))
  || (section.record?.editor === 'ble' && state.gattDiffers())

/** How many controllers of a kind are free, of how many. */
export interface FreeCount { readonly free: number; readonly total: number }

/** The Interfaces group: a tab per kind of controller with how many are free. The Project list's, and the board profile's (its left panel). */
export function InterfaceTabs({ tab, onTab, free }: { tab: string | undefined; onTab: (tab: string) => void; free: { readonly uart: FreeCount; readonly i2c: FreeCount; readonly spi: FreeCount } }) {
  const [open, setOpen] = useState(true)
  const slab = (id: string, Icon: LucideIcon, label: string, title: string, count: FreeCount) => (
    <TreeSlab key={id} icon={<DeviceTile size="small" icon={Icon} />} label={label} title={title} selected={tab === id}
      badges={<Badge tone="count" size="compact" title={`${count.free} of ${count.total} free`}>{count.free}/{count.total}</Badge>}
      onClick={() => onTab(id)} />
  )
  return (
    <>
      <PaletteSectionHeader label="Interfaces" count={3} open={open} onToggle={() => setOpen(!open)} />
      {open && (
        <>
          {slab(UART_TAB, Cable, 'UART', 'The UART controllers: a port with its terminal, or the link to another board', free.uart)}
          {slab(I2C_TAB, Radar, 'I2C', 'The I2C buses: their pins, the devices on them, a scan', free.i2c)}
          {slab(SPI_TAB, CircuitBoard, 'SPI', 'The SPI buses: their pins, transfer size and devices on them', free.spi)}
        </>
      )}
    </>
  )
}

export function ProjectTabs({ tab, onTab, sections, state, free, profile = false, onProfile }: {
  tab: string; onTab: (tab: string) => void; sections: readonly SettingSection[]; state: BoardSettingsState
  free: { readonly uart: FreeCount; readonly i2c: FreeCount; readonly spi: FreeCount }
  /** The board profile mode: the board's tabs alone. */
  profile?: boolean
  /** Board profile (first under Board): into the board profile mode, and in it back to the project. */
  onProfile: () => void
}) {
  const [boardOpen, setBoardOpen] = useState(true)
  const [appOpen, setAppOpen] = useState(true)
  // The board's errors of a tab's commands (its sections' router keys), not read yet.
  const errors = useErrors()
  const own = sections.filter((s) => !(s.service.id in MERGED_INTO))
  const slab = (id: string, Icon: LucideIcon, label: string, title?: string, count?: FreeCount) => {
    const on = sectionsOn(sections, id)
    const unread = on.reduce((n, s) => n + (s.service.key === undefined || !errors ? 0 : errors.console.unread(`router_key:${s.service.key}`)), 0)
    const changed = on.some((s) => differs(s, state))
    return (
      <TreeSlab key={id} icon={<DeviceTile size="small" icon={Icon} />} label={label} {...(title ? { title } : {})} selected={tab === id} isError={unread > 0}
        badges={<>
          {count && <Badge tone="count" size="compact" title={`${count.free} of ${count.total} free`}>{count.free}/{count.total}</Badge>}
          {changed && <Badge tone="warning" size="compact" title="Not on the board yet">changed</Badge>}
          {unread > 0 && <Badge tone="danger" size="compact" title={`${unread} errors not read (Console)`}>{unread}</Badge>}
        </>}
        onClick={() => onTab(id)} />
    )
  }
  return (
    <div className="settings-tabs">
      <PaletteSectionHeader label="Board" count={profile ? 4 : 5 + own.length} open={boardOpen} onToggle={() => setBoardOpen(!boardOpen)} />
      {boardOpen && (
        <>
          <TreeSlab icon={<DeviceTile size="small" icon={Cpu} />} label="Board profile" selected={profile && tab === PROJECT_TAB} onClick={onProfile}
            title={profile ? (tab === PROJECT_TAB ? 'Back to the project' : 'The profile as a file: open, save, read and write it') : "The board profile mode: what the board is (its devices, interfaces, display, power and connections), apart from the project"} />
          {!profile && slab(BOARDS_TAB, Network, 'Boards', "This board's id and the board wired to it: its UART, its id and devices")}
          {slab(CONNECTIONS_TAB, Waypoints, 'Connections', 'Providers (Bluetooth, UART, the console), what each carries, their sessions and the Bluetooth ways')}
          {slab(POWER_TAB, Zap, 'Power', "The power manager's settings and what the right panel shows of the board's power")}
          {slab(DISPLAY_TAB, Monitor, 'Display', 'SPI/colour displays, backlight, health and LVGL render engine')}
          {!profile && own.map((s) => slab(sectionTab(s), s.service.id === 'LOG' ? ScrollText : SlidersHorizontal, s.title, s.service.description))}
        </>
      )}
      <InterfaceTabs tab={tab} onTab={onTab} free={free} />
      {!profile && <PaletteSectionHeader label="App" count={1} open={appOpen} onToggle={() => setAppOpen(!appOpen)} />}
      {!profile && appOpen && slab(APP_TAB, Monitor, 'App settings', 'What belongs to the app on this computer: its look')}
    </div>
  )
}
