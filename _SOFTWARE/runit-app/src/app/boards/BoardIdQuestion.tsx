import { Check, X } from 'lucide-react'
import { ActionRow, Button, Card, Dialog } from '@ui/components'
import type { IdQuestion } from './useBoards'

/* A board needs an id while a program runs: asked first, as the linked boards' sessions with it start over. */
export function BoardIdQuestion({ question }: { question: IdQuestion }) {
  return (
    <Dialog label="Give the board its number">
      <Card
        title="Give the board its number"
        subhead={`The board gets number ${question.id}. It does not restart and the program keeps running, but its links to the other boards drop for a moment.`}
        actions={(
          <ActionRow inline>
            <Button size="sm" variant="primary" onClick={question.give}><Check aria-hidden="true" />Do it now</Button>
            <Button size="sm" onClick={question.later}><X aria-hidden="true" />Later</Button>
          </ActionRow>
        )}
      />
    </Dialog>
  )
}
