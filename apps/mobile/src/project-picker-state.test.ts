import { describe, expect, it } from 'vitest'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from './multi-device-state'
import {
  ALL_ENVIRONMENTS_FILTER,
  buildProjectPickerSections,
  filterEnvironmentProjects,
  filterProjects,
} from './project-picker-state'

const projects = [
  { path: '/w/super-one', name: 'super-one' },
  { path: '/w/design-system', name: 'design-system' },
  { path: '/w/superb-notes', name: 'superb-notes' },
]

function makeEnvProject(envId: string, connId: string, path: string, name: string): MobileEnvironmentProject {
  const isLocalHost = connId === 'local'
  return {
    key: isLocalHost ? path : `remote:${connId}:${path}`,
    environmentId: envId,
    connectionId: connId,
    isLocalHost,
    project: { path, name },
  }
}

describe('filterProjects', () => {
  it('keeps the given order when nothing is typed', () => {
    expect(filterProjects(projects, '  ').map((p) => p.name))
      .toEqual(['super-one', 'design-system', 'superb-notes'])
  })

  it('drops the misses and ranks the rest', () => {
    expect(filterProjects(projects, 'design').map((p) => p.name)).toEqual(['design-system'])
    expect(filterProjects(projects, 'zzz')).toEqual([])
  })

  it('ranks a contiguous prefix above a scattered subsequence', () => {
    expect(filterProjects(projects, 'superb')[0]!.name).toBe('superb-notes')
  })

  it('returns a copy, never the caller array', () => {
    expect(filterProjects(projects, '')).not.toBe(projects)
  })
})

describe('buildProjectPickerSections', () => {
  const buckets: MobileEnvironmentBucket[] = [
    {
      environmentId: 'env-offline',
      connectionId: 'conn-off',
      label: 'Offline Box',
      kind: 'cli-node',
      connection: 'offline',
      activePath: null,
      isLocalHost: false,
      projectsStatus: 'idle',
      projects: [makeEnvProject('env-offline', 'conn-off', '/x/hidden', 'hidden')],
    },
    {
      environmentId: 'env-local',
      connectionId: 'local',
      label: 'Mac Studio',
      kind: 'local',
      connection: 'connected',
      activePath: null,
      isLocalHost: true,
      projectsStatus: 'ready',
      projects: [
        makeEnvProject('env-local', 'local', '/w/super-one', 'super-one'),
        makeEnvProject('env-local', 'local', '/w/notes', 'notes'),
      ],
    },
    {
      environmentId: 'env-linux',
      connectionId: 'conn-linux',
      label: 'Linux Node',
      kind: 'cli-node',
      connection: 'connected',
      activePath: 'lan',
      isLocalHost: false,
      projectsStatus: 'ready',
      projects: [
        makeEnvProject('env-linux', 'conn-linux', '/srv/api-server', 'api-server'),
        makeEnvProject('env-linux', 'conn-linux', '/srv/super-one', 'super-one'),
      ],
    },
  ]

  it('orders local first, then live remotes, then offline buckets with empty project lists', () => {
    const sections = buildProjectPickerSections(buckets, ALL_ENVIRONMENTS_FILTER, '')
    expect(sections.map((s) => [s.bucket.environmentId, s.offline, s.projects.length])).toEqual([
      ['env-local', false, 2],
      ['env-linux', false, 2],
      ['env-offline', true, 0],
    ])
  })

  it('filters across all devices by query and omits empty sections', () => {
    const sections = buildProjectPickerSections(buckets, ALL_ENVIRONMENTS_FILTER, 'api')
    expect(sections.map((s) => s.bucket.environmentId)).toEqual(['env-linux'])
    expect(sections[0]!.projects.map((p) => p.project.name)).toEqual(['api-server'])
  })

  it('scopes to a single device when selectedEnvironmentId is set', () => {
    const sections = buildProjectPickerSections(buckets, 'env-offline', '')
    expect(sections).toHaveLength(1)
    expect(sections[0]!.offline).toBe(true)
    expect(sections[0]!.projects).toEqual([])
  })

  it('fuzzy filters environment projects without mutating input', () => {
    const items = buckets[1]!.projects
    const matched = filterEnvironmentProjects(items, 'sup')
    expect(matched.map((item) => item.project.name)).toEqual(['super-one'])
    expect(matched).not.toBe(items)
  })
})
