import { useState } from 'react'
import { Cable, Cpu, Network } from 'lucide-react'
import { DeviceTile, PaletteSectionHeader, TreeSlab } from '@ui/components'

/*
 * The tabs of the Project view's left panel, under the project (its landing page, App.tsx `ProjectSummary`): what the board is
 * made of and linked to; under them the project's settings, the board's services' and the app's (settings/SettingsTabs.tsx).
 */

/** The tab id of the project itself: the landing page. */
export const PROJECT_TAB = 'project'

/** The tab of the project's other boards (wired over UART or over Bluetooth, boards/BoardsScreen.tsx). */
export const BOARDS_TAB = 'boards'

/**
 * The tab of the board's profile, the board editor: the profile as a file (devices/BoardProfileScreen.tsx) while no device is
 * chosen, else the chosen device (devices/DevicesScreen.tsx over the profile); the left panel lists the profile and its devices.
 */
export const BOARD_TAB = 'board'

/** The tab of a setting (settings/SettingsTabs.tsx): which one is App.tsx's settings tab. */
export const SETTINGS_TAB = 'settings'

/** The tab of the board's connections: its providers, what they carry, their sessions and dead-man (routing/ConnectionsScreen.tsx). */
export const CONNECTIONS_TAB = 'connections'

export function ProjectTabs({ tab, onTab }: { tab: string; onTab: (tab: string) => void }) {
  const [boardOpen, setBoardOpen] = useState(true)
  return (
    <div className="settings-tabs">
      <PaletteSectionHeader label="Board" count={3} open={boardOpen} onToggle={() => setBoardOpen(!boardOpen)} />
      {boardOpen && (
        <>
          <TreeSlab icon={<DeviceTile size="small" icon={Cpu} />} label="Board profile" title="The board's profile: its devices, their settings and what they do at every start; open, save, read and write it" selected={tab === BOARD_TAB} onClick={() => onTab(BOARD_TAB)} />
          <TreeSlab icon={<DeviceTile size="small" icon={Cable} />} label="Connections" title="Providers (Bluetooth, UART, the console), what each carries, their sessions and the dead-man" selected={tab === CONNECTIONS_TAB} onClick={() => onTab(CONNECTIONS_TAB)} />
          <TreeSlab icon={<DeviceTile size="small" icon={Network} />} label="Boards" title="Other boards of the project: wired over UART or over Bluetooth, their ids and devices" selected={tab === BOARDS_TAB} onClick={() => onTab(BOARDS_TAB)} />
        </>
      )}
    </div>
  )
}
