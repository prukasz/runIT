import { useState } from 'react'
import { ChevronDown, ChevronRight, Download, FilePlus2, FileUp, FolderOpen, Trash2 } from 'lucide-react'
import { Button, Card, CardStack, EditableField, FieldError, FormGrid, FormRow, PanelHeader, TreeSlab } from '@ui/components'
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
      <FormRow label="Other boards"><span>{boards.length ? boards.map((b) => `${b.name} (id ${b.id})`).join(', ') : 'None'}</span></FormRow>
    </FormGrid>
  )
}

/**
 * The Project screen: the open project (its name, Export, its details) and the projects the app keeps (projectStore.ts): a click
 * opens one, New makes one, Import adds one from a file. A project is deleted with a second click.
 */
export function ProjectScreen({ project }: { project: ProjectState }) {
  const [details, setDetails] = useState(false)
  const [deleting, setDeleting] = useState<string>()
  const { note } = project
  const projects = [...project.projects].sort((a, b) => b.changed - a.changed)
  return (
    <div className="project-screen">
      <PanelHeader title={project.project.name} />
      <CardStack>
        <Card title="Open project">
          <FormRow label="Name">
            <EditableField value={project.project.name} maxLength={64} aria-label="Project name" onChange={(value) => project.rename(value)} />
          </FormRow>
          <div className="project-actions">
            <Button onClick={project.exportFile}><Download aria-hidden="true" />Export</Button>
            <Button onClick={() => setDetails(!details)}>
              {details ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}Details
            </Button>
          </div>
          {details && <Details project={project} />}
        </Card>
        <Card title="Projects" actions={(
          <span className="project-actions is-inline">
            <Button size="sm" onClick={project.newProject}><FilePlus2 aria-hidden="true" />New</Button>
            <Button size="sm" onClick={project.importFile}><FileUp aria-hidden="true" />Import…</Button>
          </span>
        )}>
          <div className="project-list">
            {projects.map((entry) => {
              const open = entry.id === project.current
              return (
                <TreeSlab key={entry.id} icon={<FolderOpen aria-hidden="true" />} label={entry.name} selected={open}
                  title={open ? 'The open project' : `Open ${entry.name}`} badges={<span className="project-changed">{changedLabel(entry.changed)}</span>}
                  onClick={() => { setDeleting(undefined); project.switchTo(entry.id) }}
                  actions={deleting === entry.id
                    ? <Button size="sm" variant="danger" onClick={(e) => { e.stopPropagation(); setDeleting(undefined); project.remove(entry.id) }}>Delete {entry.name}</Button>
                    : <Button size="icon-sm" aria-label={`Delete ${entry.name}`} onClick={(e) => { e.stopPropagation(); setDeleting(entry.id) }}><Trash2 aria-hidden="true" /></Button>} />
              )
            })}
          </div>
          {note && (note.tone === 'error'
            ? <FieldError>{note.text}</FieldError>
            : <p className="project-note">{note.text}</p>)}
          {note?.problems && <ul className="project-problems">{note.problems.map((problem, i) => <li key={i}>{problem}</li>)}</ul>}
        </Card>
      </CardStack>
    </div>
  )
}
