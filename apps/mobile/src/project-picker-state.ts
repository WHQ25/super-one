import { fuzzyMatch } from '@superone/shared/fuzzy-match'
import {
  isBucketUnreachable,
  partitionEnvironmentBuckets,
  type MobileEnvironmentBucket,
  type MobileEnvironmentProject,
  type ProjectSummary,
} from './multi-device-state'

export const ALL_ENVIRONMENTS_FILTER = 'all'

export interface ProjectPickerSelection {
  project: ProjectSummary
  environmentId: string
  connectionId: string
  key: string
}

export interface ProjectPickerSection {
  bucket: MobileEnvironmentBucket
  offline: boolean
  projects: MobileEnvironmentProject[]
}

export function filterProjects<T extends { name: string }>(
  projects: readonly T[],
  query: string,
): T[] {
  const filter = query.trim().toLowerCase()
  if (!filter) return [...projects]
  return projects
    .map((project) => ({ project, match: fuzzyMatch(filter, project.name) }))
    .filter(({ match }) => match.match)
    .sort((a, b) => b.match.score - a.match.score)
    .map(({ project }) => project)
}

export function filterEnvironmentProjects(
  items: readonly MobileEnvironmentProject[],
  query: string,
): MobileEnvironmentProject[] {
  const filter = query.trim().toLowerCase()
  if (!filter) return [...items]
  return items
    .map((item) => ({ item, match: fuzzyMatch(filter, item.project.name) }))
    .filter(({ match }) => match.match)
    .sort((a, b) => b.match.score - a.match.score)
    .map(({ item }) => item)
}

export function buildProjectPickerSections(
  buckets: readonly MobileEnvironmentBucket[],
  selectedEnvironmentId: string,
  query: string,
): ProjectPickerSection[] {
  const { live, offline } = partitionEnvironmentBuckets(buckets)
  const ordered = [...live, ...offline]
  const scoped = selectedEnvironmentId === ALL_ENVIRONMENTS_FILTER
    ? ordered
    : ordered.filter((bucket) => bucket.environmentId === selectedEnvironmentId)

  const hasQuery = query.trim().length > 0
  const sections: ProjectPickerSection[] = []

  for (const bucket of scoped) {
    const isOffline = bucket.connection === 'offline' || isBucketUnreachable(bucket)
    const projects = isOffline ? [] : filterEnvironmentProjects(bucket.projects, query)
    if (hasQuery && selectedEnvironmentId === ALL_ENVIRONMENTS_FILTER && projects.length === 0) {
      continue
    }
    sections.push({ bucket, offline: isOffline, projects })
  }

  return sections
}
