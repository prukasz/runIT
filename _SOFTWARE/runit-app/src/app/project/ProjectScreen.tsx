import { useState } from 'react'
import type { ReactNode } from 'react'
import { Download, FilePlus2, FileUp, FolderOpen, Trash2, X } from 'lucide-react'
import { ActionRow, Button, Card, CardStack, DisclosureSection, EditableField, FormGrid, FormRow, PageShell, Switch, TreeSlab } from '@ui/components'
import { projectCounts } from './projectFile'
import { projectBytes } from './projectStore'
import type { useProject } from './useProject'

type ProjectState = ReturnType<typeof useProject>

const sizeLabel = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`)
const changedLabel = (at: number): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** What the open project holds: its size as stored, its parts and its other boards. */
function Details({ project }: { project: ProjectState }) {
  const counts = projectCounts(project.project)
  const boards = project.project.boards ?? []
  return (
    <FormGrid>
      <FormRow label="Size"><span>{sizeLabel(projectBytes(project.text))}</span></FormRow>
      <FormRow label="Variables"><span>{counts.variables}</span></FormRow>
      <FormRow label="Blocks"><span>{counts.blocks}</span></FormRow>
      <FormRow label="Devices"><span>{counts.devices}</span></FormRow>
      <FormRow label="Actions"><span>{counts.actions}</span></FormRow>
      <FormRow label="Other boards"><span>{boards.length ? boards.map((b) => `${b.name} (ID ${b.id})`).join(', ') : 'None'}</span></FormRow>
    </FormGrid>
  )
}

/**
 * The Project screen: the open project (its name, Export, its details) and the projects the app keeps (projectStore.ts): a click
 * opens one, New makes one, Import adds one from a file. Deleting asks for a second click without shifting row layout.
 */
/** `notice`: what the page shows first (the board holds another profile than the project's). */
export function ProjectScreen({ project, notice }: { project: ProjectState; notice?: ReactNode }) {
  const [deleting, setDeleting] = useState<string>()
  const projects = [...project.projects].sort((a, b) => b.changed - a.changed)
  return (
    <PageShell title={project.project.name}>
      <CardStack>
        {notice}
        <Card title="Open project" actions={<Button size="sm" onClick={project.exportFile}><Download aria-hidden="true" />Export</Button>}>
          <FormRow label="Name">
            <EditableField value={project.project.name} maxLength={64} aria-label="Project name" onChange={(value) => project.rename(value)} />
          </FormRow>
          <FormRow label="Run at boot" note="Start the program automatically when the board powers on (saved by Write).">
            <Switch label="Run program at boot" checked={project.project.autorun !== false}
              onChange={(checked) => project.edit((p) => ({ ...p, autorun: checked }))} />
          </FormRow>
          <DisclosureSection label="Details">
            <Details project={project} />
          </DisclosureSection>
        </Card>
        <Card title="Projects" actions={(
          <ActionRow inline>
            <Button size="sm" onClick={project.newProject}><FilePlus2 aria-hidden="true" />New</Button>
            <Button size="sm" onClick={project.importFile}><FileUp aria-hidden="true" />Import…</Button>
          </ActionRow>
        )}>
          <div className="project-list">
            {projects.map((entry) => {
              const open = entry.id === project.current
              return (
                <TreeSlab key={entry.id} icon={<FolderOpen aria-hidden="true" />} label={entry.name} selected={open}
                  title={open ? 'Current project' : `Open ${entry.name}`} badges={<span className="project-changed">{changedLabel(entry.changed)}</span>}
                  onClick={() => { setDeleting(undefined); project.switchTo(entry.id) }}
                  actions={deleting === entry.id
                    ? (
                      <ActionRow inline>
                        <Button size="sm" variant="danger" onClick={(e) => { e.stopPropagation(); setDeleting(undefined); project.remove(entry.id) }}>Delete</Button>
                        <Button size="icon-sm" aria-label="Cancel delete" onClick={(e) => { e.stopPropagation(); setDeleting(undefined) }}><X aria-hidden="true" /></Button>
                      </ActionRow>
                    )
                    : <Button size="icon-sm" aria-label={`Delete ${entry.name}`} onClick={(e) => { e.stopPropagation(); setDeleting(entry.id) }}><Trash2 aria-hidden="true" /></Button>} />
              )
            })}
          </div>
        </Card>
      </CardStack>
    </PageShell>
  )
}
