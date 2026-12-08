import { useState } from 'react'
import type { ReactNode } from 'react'
import { FolderOpen, Lock, LockOpen, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { ActionRow, Button, Card, CardStack, ChoiceField, EditableField, FormRow, PageShell } from '@ui/components'
import type { BoardProfileState } from './useBoardProfile'
import { useAppPrefs } from '../appSettings/AppPrefs'

/*
 * The Project view's landing page in the board profile mode (App.tsx): which profile of the library is the board's
 * (useBoardProfile.ts, profileLibrary.ts), chosen in the title; Rename turns the title into its name's field (its chip beside it); its lock (unlocking a built-in one makes a copy of it,
 * unless App settings: Edit built-in profiles), New profile (from one of the profiles, chosen), Open… (a `.runit-board.json` file), and
 * Delete (one of the user's) or Restore (a built-in one changed in place). Every change is kept at once. Its devices are the mode's Devices view; the toolbar's Read and Write act on it.
 */
/** A profile's chip, inside its name's frame and on hover in the lists. */
const tagOf = (chip: string | undefined) => (chip ? { tag: chip } : {})
const descriptionOf = (chip: string | undefined) => (chip ? { description: `Chip: ${chip}` } : {})

/** `notice`: what the page shows first (the board holds another profile than the project's). */
export function BoardProfileScreen({ profile, notice }: { profile: BoardProfileState; notice?: ReactNode }) {
  const { current } = profile
  const locked = current.locked
  const { builtInEdits } = useAppPrefs()
  /** New profile: the profile it starts from, while it is being chosen. */
  const [from, setFrom] = useState<string | undefined>()
  /** The name being typed while it is refused (empty or another profile's); the profile keeps its own. */
  const [draft, setDraft] = useState<string | undefined>()
  /** Rename: the title is the name's field instead of the profile picker. */
  const [renaming, setRenaming] = useState(false)
  const choices = profile.entries.map((e) => ({ value: e.id, label: e.project.name || 'Untitled', group: e.bundled ? 'Built-in' : 'Yours', ...descriptionOf(profile.chipOf(e.project)) }))

  return (
    <PageShell>
      <CardStack>
        {notice}
        <Card
          title={renaming
            ? <EditableField className="devices-title" value={draft ?? profile.project.name} maxLength={48} aria-label="Profile name" autoFocus {...tagOf(profile.chipOf(profile.project))}
                error={draft !== undefined} {...(draft !== undefined ? { title: draft.trim() ? `Another profile is named ${draft.trim()}` : 'A profile needs a name' } : {})}
                onChange={(name) => setDraft(profile.rename(name) ? undefined : name)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur() }}
                onBlur={() => { setDraft(undefined); setRenaming(false) }} />
            : <ChoiceField<string> className="devices-title" aria-label="Profile" showGroup={false} value={current.id} choices={choices} onChange={(id) => id && profile.select(id)} />}
          help="The board's devices, power rails and boot commands. A locked profile takes no change; a built-in one stays as it ships: unlocking it makes a copy to change (App settings: Edit built-in profiles changes it in place, Restore takes it back). Changes are kept at once. On connect the board's profile is chosen here; the toolbar's Write puts the chosen one on the board and restarts it."
          actions={(
            <ActionRow inline>
              <Button size="sm" disabled={locked} title={locked ? 'Unlock the profile to rename it' : 'Rename this profile'} onClick={() => setRenaming(true)}>
                <Pencil aria-hidden="true" />Rename
              </Button>
              <Button size="sm" aria-pressed={locked} title={current.bundled && !builtInEdits ? 'Unlock: a copy of this built-in profile to change (App settings: Edit built-in profiles changes it in place)' : locked ? 'Unlock to change this profile' : 'Lock this profile against changes'} onClick={() => profile.setLocked(!locked)}>
                {locked ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}{locked ? 'Locked' : 'Unlocked'}
              </Button>
            </ActionRow>
          )}
        >
          <ActionRow>
            <Button size="sm" aria-pressed={from !== undefined} title="A new profile, made from one of the profiles" onClick={() => setFrom(from === undefined ? current.id : undefined)}>
              <Plus aria-hidden="true" />New profile
            </Button>
            <Button size="sm" title="Open a board profile file" onClick={profile.open}>
              <FolderOpen aria-hidden="true" />Open…
            </Button>
            {current.bundled
              ? <Button size="sm" disabled={locked || !profile.changed} title={!profile.changed ? 'The profile is as it ships' : locked ? 'Unlock it first' : 'Take back the changes: the profile as it ships'} onClick={profile.remove}>
                  <RotateCcw aria-hidden="true" />Restore
                </Button>
              : <Button size="sm" disabled={locked} title={locked ? 'Unlock it first' : 'Delete this profile'} onClick={profile.remove}>
                  <Trash2 aria-hidden="true" />Delete
                </Button>}
          </ActionRow>
          {from !== undefined && (
            <FormRow label="New profile from">
              <ActionRow inline>
                <ChoiceField<string> aria-label="New profile from" value={from} showGroup={false} onChange={(id) => id && setFrom(id)}
                  choices={choices} />
                <Button size="sm" variant="primary" onClick={() => { profile.create(from); setFrom(undefined) }}>Create</Button>
                <Button size="sm" onClick={() => setFrom(undefined)}>Cancel</Button>
              </ActionRow>
            </FormRow>
          )}
        </Card>
      </CardStack>
    </PageShell>
  )
}
