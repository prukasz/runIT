import { CopyPlus, FolderOpen, Lock, LockOpen, Trash2 } from 'lucide-react'
import { ActionRow, Button, Card, CardStack, ChoiceField, EditableField, FormRow, PageShell } from '@ui/components'
import type { BoardProfileState } from './useBoardProfile'

/*
 * The page of the Project view's Board profile tab while no device of it is chosen: which profile of the library is the board's
 * (useBoardProfile.ts, profileLibrary.ts), its name (edited in the title), its lock (unlocking a bundled one makes a copy of it),
 * Create profile (a copy to change), Open… (a `.runit-board.json` file) and Delete (one of the user's). Every change is kept at
 * once. Its devices are in the left panel; the toolbar's Read and Write act on it.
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
          help="The board's devices, power rails and boot commands. A locked profile takes no change; a bundled one stays as it ships: unlocking it makes a copy to change. Changes are kept at once. On connect the board's profile is chosen here; the toolbar's Write puts the chosen one on the board and restarts it."
          actions={(
            <ActionRow inline>
              <Button size="sm" aria-pressed={locked} title={current.bundled ? 'Unlock: a copy of this bundled profile to change' : locked ? 'Unlock to change this profile' : 'Lock this profile against changes'} onClick={() => profile.setLocked(!locked)}>
                {locked ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}{locked ? 'Locked' : 'Unlocked'}
              </Button>
              <Button size="sm" title="A copy of this profile to change" onClick={profile.create}>
                <CopyPlus aria-hidden="true" />Create profile
              </Button>
              <Button size="sm" title="Open a board profile file" onClick={profile.open}>
                <FolderOpen aria-hidden="true" />Open…
              </Button>
              <Button size="sm" disabled={locked} title={current.bundled ? 'A bundled profile is not deleted' : locked ? 'Unlock it first' : 'Delete this profile'} onClick={profile.remove}>
                <Trash2 aria-hidden="true" />Delete
              </Button>
            </ActionRow>
          )}
        >
          <FormRow label="Profile">
            <ChoiceField<string>
              aria-label="Profile"
              showGroup={false}
              value={current.id}
              choices={profile.entries.map((e) => ({ value: e.id, label: e.project.name || 'Untitled', group: e.bundled ? 'Built-in' : 'Yours' }))}
              onChange={(id) => id && profile.select(id)}
            />
          </FormRow>
        </Card>
      </CardStack>
    </PageShell>
  )
}
