import type { EmbeddedProfile, ProjectFile } from '../project/projectFile'
import { entriesOf, withLoaded } from './profileLibrary'
import type { ProfileEntry, ProfileLibrary } from './profileLibrary'

/*
 * The board profiles a project names (`ProjectFile.profile`, its own and each other board's project's), pure: what Export puts in
 * the file with it (every one but a bundled board's as it ships: another app has those), and what Import does with those the file
 * brings: each is the library's entry that is it, else it is added as the user's own, and the project names it by that id.
 */

/** The ids of the profiles a project names: its board's, then each other board's. */
export const profileIdsOf = (project: ProjectFile): string[] =>
  [project.profile, ...(project.boards ?? []).map((b) => b.project?.profile)].filter((id): id is string => id !== undefined)

/** The profiles Export puts in the file: those the project names that are the user's own or a bundled board changed in place. */
export const embeddedProfiles = (project: ProjectFile, library: ProfileLibrary, bundled: readonly ProfileEntry[]): EmbeddedProfile[] => {
  const entries = entriesOf(library, bundled)
  const ids = [...new Set(profileIdsOf(project))]
  return ids.flatMap((id) => {
    const entry = entries.find((e) => e.id === id)
    const asShipped = entry?.bundled && !library.own.some((e) => e.id === id)
    return entry && !asShipped ? [{ id, project: entry.project }] : []
  })
}

/** The project with every profile id it names mapped by `ids` (an id not in it stays). */
const renamed = (project: ProjectFile, ids: ReadonlyMap<string, string>): ProjectFile => {
  const map = (p: ProjectFile): ProjectFile => (p.profile !== undefined && ids.has(p.profile) ? { ...p, profile: ids.get(p.profile)! } : p)
  const next = map(project)
  return project.boards ? { ...next, boards: project.boards.map((b) => (b.project ? { ...b, project: map(b.project) } : b)) } : next
}

/**
 * Import: the library with the profiles a file brings (each the entry that is it, else added as the user's own under a free
 * name), and the project naming them by their ids there.
 */
export const adoptProfiles = (
  project: ProjectFile,
  profiles: readonly EmbeddedProfile[],
  library: ProfileLibrary,
  bundled: readonly ProfileEntry[],
): { readonly project: ProjectFile; readonly library: ProfileLibrary } => {
  const ids = new Map<string, string>()
  let next = library
  for (const profile of profiles) {
    const loaded = withLoaded(next, bundled, profile.project)
    next = loaded.library
    ids.set(profile.id, loaded.id)
  }
  return { project: renamed(project, ids), library: next }
}
