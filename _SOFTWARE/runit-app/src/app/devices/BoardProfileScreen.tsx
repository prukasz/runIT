import { CopyPlus, FolderOpen, HardDriveDownload, HardDriveUpload, Lock, LockOpen, Save, Trash2 } from 'lucide-react'
import { ActionRow, Button, Card, CardStack, ChoiceField, FormGrid, FormRow, PageShell, TextField } from '@ui/components'
import type { BoardProfileState } from './useBoardProfile'
import type { DevicesState } from './useDevices'

/*
 * The page of the Project view's Board profile tab while no device of it is chosen: which profile of the library is the board's
 * (useBoardProfile.ts, profileLibrary.ts), whether it is locked, Create profile (a copy to change), its name, Delete, and Open… and
 * Save as a `.runit-board.json` file. Its devices are in the left panel; Write stores the profile on the board and restarts it.
 */
export function BoardProfileScreen({ profile, editor }: { profile: BoardProfileState; editor?: DevicesState }) {
  const { current } = profile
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
          title="Profile"
          help="The board's devices, power rails and boot commands. A bundled profile is locked: Create profile makes a copy to change. On connect the board's profile is chosen here; Write puts the chosen one on the board and restarts it."
          actions={(
            <ActionRow inline>
              <Button size="sm" disabled={current.bundled} aria-pressed={current.locked}
                title={current.bundled ? 'A bundled profile stays locked: Create profile makes a copy to change' : current.locked ? 'Unlock to change this profile' : 'Lock this profile against changes'}
                onClick={() => profile.setLocked(!current.locked)}>
                {current.locked ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}{current.locked ? 'Locked' : 'Unlocked'}
              </Button>
              <Button size="sm" title="A copy of this profile to change" onClick={profile.create}>
                <CopyPlus aria-hidden="true" />Create profile
              </Button>
              <Button size="sm" title="Open a board profile file" onClick={profile.open}>
                <FolderOpen aria-hidden="true" />Open…
              </Button>
              <Button size="sm" title="Save this profile as a file" onClick={profile.save}>
                <Save aria-hidden="true" />Save
              </Button>
              <Button size="sm" disabled={current.bundled || current.locked} title={current.bundled ? 'A bundled profile is not deleted' : current.locked ? 'Unlock it first' : 'Delete this profile'} onClick={profile.remove}>
                <Trash2 aria-hidden="true" />Delete
              </Button>
            </ActionRow>
          )}
        >
          <FormGrid>
            <FormRow label="Profile">
              <ChoiceField<string>
                aria-label="Profile"
                value={current.id}
                choices={profile.entries.map((e) => ({ value: e.id, label: e.project.name || 'Untitled', group: e.bundled ? 'Bundled' : 'Yours' }))}
                onChange={(id) => id && profile.select(id)}
              />
            </FormRow>
            <FormRow label="Name">
              <TextField aria-label="Profile name" value={profile.project.name} disabled={current.locked} onChange={(event) => profile.rename(event.target.value)} />
            </FormRow>
          </FormGrid>
        </Card>
      </CardStack>
    </PageShell>
  )
}
