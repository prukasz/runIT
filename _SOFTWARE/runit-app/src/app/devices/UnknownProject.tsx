import { FilePlus2, Unplug, X } from 'lucide-react'
import { ActionRow, Button, Card, Dialog } from '@ui/components'

/*
 * The board the app connects to runs a project this app does not have (its tag, boardSync.ts): asked before anything is read from
 * it or written to it. The board keeps no copy of that project, only its name and its board profile.
 */
export function UnknownProject({ name, open, onCreate, onKeep, onDisconnect }: {
  /** The project the board runs, and the one open in the app. */
  name: string
  open: string
  onCreate: () => void
  onKeep: () => void
  onDisconnect: () => void
}) {
  return (
    <Dialog label="The board runs another project">
      <Card
        title="The board runs another project"
        subhead={`It was written with "${name}", which this app does not have. The board keeps no copy of it: only its name and board profile. Nothing is read from it or written to it until you choose. If you have the project's file, disconnect and import it.`}
        actions={(
          <ActionRow inline>
            <Button size="sm" variant="primary" title={`A new, empty project "${name}" with the board's profile. The board is not changed until Write.`} onClick={onCreate}>
              <FilePlus2 aria-hidden="true" />Start "{name}" here
            </Button>
            <Button size="sm" title="Stay in the open project. Write would replace what the board runs." onClick={onKeep}>
              <X aria-hidden="true" />Keep "{open}"
            </Button>
            <Button size="sm" title="Leave the board as it is" onClick={onDisconnect}>
              <Unplug aria-hidden="true" />Disconnect
            </Button>
          </ActionRow>
        )}
      />
    </Dialog>
  )
}
