import { CopyPlus, FolderOpen, Lock, LockOpen, RotateCcw, Save, Trash2 } from 'lucide-react'
import { ActionRow, Button, Card, CardStack, ChoiceField, EditableField, FormRow, PageShell } from '@ui/components'
import type { BoardProfileState } from './useBoardProfile'

/*
 * The page of the Project view's Board profile tab while no device of it is chosen: which profile of the library is the board's
 * (useBoardProfile.ts, profileLibrary.ts), its name (edited in the title), its lock, Create profile (a copy to change), Delete
 * (one of the user's) or Reset (a changed bundled one), and Open… and Save as a `.runit-board.json` file. Its devices are in the
 * left panel; the toolbar's Read and Write act on it.
 */
export function BoardProfileScreen({ profile }: { profile: BoardProfileState }) {
  const { current } = profile
  const locked = current.locked

  return (
    <PageShell title="Board profile">
      <CardStack>
        <Card
          title={<EditableField className="devices-title" value={profile.project.name} maxLength={48} aria-label="Profile name" disabled={locked}
            {...(locked ? { iconTitle: 'Unlock the profile to rename it' } : {})} onChange={(name) => profile.rename(name)} />}
          help="The board's devices, power rails and boot commands. A locked profile takes no change; a bundled one changed is kept over it until Reset. On connect the board's profile is chosen here; the toolbar's Write puts the chosen one on the board and restarts it."
          actions={(
            <ActionRow inline>
              <Button size="sm" aria-pressed={locked} title={locked ? 'Unlock to change this profile' : 'Lock this profile against changes'} onClick={() => profile.setLocked(!locked)}>
                {locked ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}{locked ? 'Locked' : 'Unlocked'}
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
              {current.bundled
                ? <Button size="sm" disabled={locked || !profile.changed} title={!profile.changed ? 'The profile is as it ships' : locked ? 'Unlock it first' : 'Take back the changes of this bundled profile'} onClick={profile.remove}>
                    <RotateCcw aria-hidden="true" />Reset
                  </Button>
                : <Button size="sm" disabled={locked} title={locked ? 'Unlock it first' : 'Delete this profile'} onClick={profile.remove}>
                    <Trash2 aria-hidden="true" />Delete
                  </Button>}
            </ActionRow>
          )}
        >
          <FormRow label="Profile">
            <ChoiceField<string>
              aria-label="Profile"
              value={current.id}
              choices={profile.entries.map((e) => ({ value: e.id, label: e.project.name || 'Untitled', group: e.bundled ? 'Bundled' : 'Yours' }))}
              onChange={(id) => id && profile.select(id)}
            />
          </FormRow>
        </Card>
      </CardStack>
    </PageShell>
  )
}
