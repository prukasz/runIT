import { Cpu, FolderOpen, HardDriveDownload, HardDriveUpload, Save } from 'lucide-react'
import { ActionRow, Badge, Button, Card, CardStack, ChoiceField, FormGrid, FormRow, PageShell, TreeAction, TreeSlab } from '@ui/components'
import { isBuiltinType } from './devices'
import type { BoardProfileState } from './useBoardProfile'
import type { DevicesState } from './useDevices'

/*
 * The page of the Project view's Board profile tab while no device of it is chosen: the board's profile as one file
 * (`.runit-board.json`, a project file whose devices are the board's: devices/boardEditor.ts), with its devices and their Board
 * boot, its I2C buses and UART ports. Presets load the bundled runIT PCB (rev 1, all 15 chips) or ESP32-S3 DevKit directly; Open
 * replaces from a file; Write stores it on the board and restarts. A device in its list opens that device's page in the tab.
 */
export function BoardProfileScreen({ profile, editor }: { profile: BoardProfileState; editor?: DevicesState }) {
  const p = profile.project
  const boot = p.devices.reduce((n, d) => n + (d.defaults?.length ?? 0), 0)
  const rails = p.power?.rails ?? []
  const connected = editor?.connected ?? false
  const busy = Boolean(editor?.busy)

  return (
    <PageShell
      title="Board profile"
      actions={editor && (
        <ActionRow inline>
          <Button size="sm" disabled={!connected || busy} title={connected ? 'Read the profile stored on the board' : 'Connect the board first'} onClick={editor.read}>
            <HardDriveDownload aria-hidden="true" />Read
          </Button>
          <Button size="sm" variant="primary" disabled={!connected || busy} title={connected ? 'Write this profile to the board and restart' : 'Connect the board first'} onClick={editor.write}>
            <HardDriveUpload aria-hidden="true" />Write
          </Button>
        </ActionRow>
      )}
    >
      <CardStack>
        <Card
          title={p.name}
          help="Defines onboard devices, power rails and boot commands. On connect the board's profile loads here; Write saves changes to the board and restarts."
          actions={(
            <ActionRow inline>
              <Button size="sm" title="Load bundled runIT PCB rev 1 profile" onClick={() => profile.loadPreset('pcb')}>
                <Cpu aria-hidden="true" />runIT PCB (r1)
              </Button>
              <Button size="sm" title="Load bundled ESP32-S3 DevKit profile" onClick={() => profile.loadPreset('devkit')}>
                ESP32-S3 DevKit
              </Button>
              <Button size="sm" title="Load bundled ESP32 WROOM / WROVER DevKit profile (GPIO only, all pins free)" onClick={() => profile.loadPreset('esp32_devkit')}>
                ESP32 WROOM
              </Button>
              <Button size="sm" title="Open a board profile file" onClick={profile.open}>
                <FolderOpen aria-hidden="true" />Open…
              </Button>
              <Button size="sm" title="Save board profile to file" onClick={profile.save}>
                <Save aria-hidden="true" />Save
              </Button>
            </ActionRow>
          )}
        >
          <FormGrid>
            <FormRow label="MCU platform">
              <ChoiceField<string>
                aria-label="MCU platform"
                value={p.platform ?? profile.board.platform}
                disabled={profile.platforms.length <= 1}
                choices={profile.platforms.map((id) => ({ value: id, label: id.toUpperCase() }))}
                onChange={(next) => next && profile.setPlatform(next)}
              />
            </FormRow>
            <FormRow label="Devices"><span>{p.devices.length}</span></FormRow>
            <FormRow label="Boot commands"><span>{boot}</span></FormRow>
            <FormRow label="Power rails"><span>{rails.length > 0 ? rails.map((r) => r.name).join(', ') : 'None'}</span></FormRow>
          </FormGrid>
        </Card>
        <Card title={`Onboard devices (${profile.board.devices.length})`} help="Created in dependency order when the board boots.">
          <div className="project-list">
            {profile.board.devices.map((d) => {
              const live = editor?.live.get(d.id)
              const edDev = editor?.devices.find((x) => x.id === d.id)
              const canRemove = Boolean(editor && !isBuiltinType(edDev?.type))
              const addr = d.i2c ? `I2C #${d.i2c.bus} · 0x${d.i2c.address.toString(16).toUpperCase().padStart(2, '0')}` : undefined
              return (
                <TreeSlab
                  key={d.id}
                  label={`#${d.id} · ${d.name}`}
                  icon={<Cpu aria-hidden="true" />}
                  {...(editor ? { onClick: () => editor.select({ kind: 'device', id: d.id }) } : {})}
                  actions={canRemove ? <TreeAction label={`Remove ${d.name} from profile`} onClick={() => editor!.removeDevice(d.id)} /> : undefined}
                  badges={(
                    <>
                      <Badge tone="neutral" size="compact">{d.descriptor.replace(/^device_/, '')}</Badge>
                      {addr && <Badge tone="neutral" size="compact">{addr}</Badge>}
                      {live?.state === 'present' && <Badge tone="success" size="compact">on board</Badge>}
                      {live?.state === 'missing' && <Badge tone="warning" size="compact">not installed</Badge>}
                    </>
                  )}
                />
              )
            })}
          </div>
        </Card>
      </CardStack>
    </PageShell>
  )
}
