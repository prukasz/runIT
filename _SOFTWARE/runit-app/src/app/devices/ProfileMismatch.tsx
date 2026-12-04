import { HardDriveDownload, HardDriveUpload, TriangleAlert } from 'lucide-react'
import { ActionRow, Button, Card, DisclosureSection, FormGrid, FormRow } from '@ui/components'
import type { ProfileChange } from './profileDiff'

/*
 * The board holds another profile than the one its project runs (useDevices.ts `mismatch`): what differs (profileDiff.ts), the
 * project's side and the board's, and the two ways out: Write puts the project's on the board (it restarts), Use the board's makes
 * the board's the project's. Shown on the Project view's landing page and on the board profile page.
 */

/** Changes shown before the rest folds under More. */
const SHOWN = 6

const Change = ({ change }: { change: ProfileChange }) => (
  <FormRow label={change.subject}>
    <span>Project: {change.project} · Board: {change.board}</span>
  </FormRow>
)

export function ProfileMismatch({ projectName, boardName, changes, connected, onWrite, onTake }: {
  /** The profile the project runs, and the one the board holds. */
  projectName: string
  boardName: string
  changes: readonly ProfileChange[]
  connected: boolean
  onWrite: () => void
  onTake: () => void
}) {
  return (
    <Card
      className="profile-mismatch"
      icon={<TriangleAlert aria-hidden="true" />}
      title="The board holds another profile"
      subhead={`${projectName === boardName ? `The board holds another version of ${projectName}` : `The project runs ${projectName}; the board holds ${boardName}`}. ${changes.length} ${changes.length === 1 ? 'difference' : 'differences'}.`}
      help="The project says which profile its board runs. Write puts the project's profile on the board, which restarts to create its devices. Use the board's makes the profile the board holds the project's (the library's entry that is it, else a new one of yours)."
      actions={(
        <ActionRow inline>
          <Button size="sm" variant="primary" disabled={!connected} title="Put the project's profile on the board: it restarts" onClick={onWrite}>
            <HardDriveUpload aria-hidden="true" />Write the project's
          </Button>
          <Button size="sm" title="Make the board's profile the project's" onClick={onTake}>
            <HardDriveDownload aria-hidden="true" />Use the board's
          </Button>
        </ActionRow>
      )}
    >
      <FormGrid>{changes.slice(0, SHOWN).map((c) => <Change key={`${c.subject}:${c.project}:${c.board}`} change={c} />)}</FormGrid>
      {changes.length > SHOWN && (
        <DisclosureSection label={`${changes.length - SHOWN} more`}>
          <FormGrid>{changes.slice(SHOWN).map((c) => <Change key={`${c.subject}:${c.project}:${c.board}`} change={c} />)}</FormGrid>
        </DisclosureSection>
      )}
    </Card>
  )
}
