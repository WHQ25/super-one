import { describe, expect, it } from 'vitest'
import {
  parseGlobalSearchQuery,
  resolveEffectiveFilters,
  resolveQueryFlags,
  syncFlagInQuery,
} from './query-flags'
import {
  commitCompletionSuggestion,
  extractCommittedFlags,
  toggleEnvironmentSelection,
  toggleProjectSelection,
} from './query-flag-commit'
import {
  applyCompletionSuggestion,
  buildCompletionSuggestions,
  detectCompletionContext,
} from './query-completion'
import {
  resolveTargetFileProjects,
  resolveTargetSessionEnvs,
} from './search-scope-helpers'
import type {
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
} from './types'

const environments: GlobalSearchEnvironmentOption[] = [
  { connectionId: 'local', label: 'This Mac', kind: 'local', connected: true },
  { connectionId: 'env1', label: 'env1', kind: 'cli-node', connected: true },
  { connectionId: 'env2', label: 'env2', kind: 'remote-desktop', connected: true },
  { connectionId: 'offline', label: 'offline-box', kind: 'cli-node', connected: false },
]

const projects: GlobalSearchProjectOption[] = [
  {
    pathKey: '/work/super-one',
    hostPath: '/work/super-one',
    name: 'super-one',
    connectionId: 'local',
    environmentLabel: 'This Mac',
  },
  {
    pathKey: '/work/super-one-test',
    hostPath: '/work/super-one-test',
    name: 'super-one-test',
    connectionId: 'local',
    environmentLabel: 'This Mac',
  },
  {
    pathKey: 'remote:env1:/srv/super-one',
    hostPath: '/srv/super-one',
    name: 'super-one',
    connectionId: 'env1',
    environmentLabel: 'env1',
  },
  {
    pathKey: 'remote:env2:/srv/api-gateway',
    hostPath: '/srv/api-gateway',
    name: 'api-gateway',
    connectionId: 'env2',
    environmentLabel: 'env2',
  },
]

describe('query-flags', () => {
  it('parses -e, --env, -p, --project flags with comma-separated multi-select and quotes', () => {
    const parsed = parseGlobalSearchQuery('-e env1,env2 -p super-one,super-one-test auth token')
    expect(parsed.textQuery).toBe('auth token')
    expect(parsed.envValues).toEqual(['env1', 'env2'])
    expect(parsed.projectValues).toEqual(['super-one', 'super-one-test'])

    const longForm = parseGlobalSearchQuery('hello --env="This Mac",env1 --project=super-one world')
    expect(longForm.textQuery).toBe('hello world')
    expect(longForm.envValues).toEqual(['This Mac', 'env1'])
    expect(longForm.projectValues).toEqual(['super-one'])
  })

  it('resolves multi-select flags and scopes project lookup by selected environments', () => {
    const parsed = parseGlobalSearchQuery('-e env1 -p super-one search')
    const resolved = resolveQueryFlags(parsed, environments, projects, 'all')
    expect(resolved.environmentIds).toEqual(['env1'])
    expect(resolved.projectPathKeys).toEqual(['remote:env1:/srv/super-one'])
    expect(resolved.envUnmatched).toBe(false)
    expect(resolved.projectUnmatched).toBe(false)

    const multi = resolveEffectiveFilters(
      '--env local,env1 --project super-one,super-one-test query',
      'all',
      'default',
      environments,
      projects,
    )
    expect(multi.textQuery).toBe('query')
    expect(multi.environmentId).toEqual(['local', 'env1'])
    expect(multi.projectPath).toEqual([
      '/work/super-one',
      'remote:env1:/srv/super-one',
      '/work/super-one-test',
    ])
  })

  it('syncs dropdown updates back into query flags only when flag exists', () => {
    expect(syncFlagInQuery('plain query', 'env', ['env1'])).toBe('plain query')
    expect(syncFlagInQuery('-e env1,env2 foo', 'env', ['This Mac'])).toBe('-e "This Mac" foo')
    expect(syncFlagInQuery('-e env1 -p super-one foo', 'env', [])).toBe('-p super-one foo')
    expect(syncFlagInQuery('--project=super-one foo', 'project', ['super-one', 'super-one-test']))
      .toBe('--project=super-one,super-one-test foo')
  })
})

describe('query-completion', () => {
  it('completes flags, environments, and comma-separated multi-select values', () => {
    const flagCtx = detectCompletionContext('-', 1)
    expect(flagCtx?.kind).toBe('flag')
    const flagSuggestions = buildCompletionSuggestions(flagCtx, environments, projects, 'all')
    expect(flagSuggestions.map((s) => s.insertText)).toEqual(['-e ', '-p '])

    const envCtx = detectCompletionContext('-e env1,', 8)
    expect(envCtx?.kind).toBe('env')
    const envSuggestions = buildCompletionSuggestions(envCtx, environments, projects, 'all')
    expect(envSuggestions.map((s) => (s.kind === 'env' ? s.env.connectionId : ''))).toEqual(['env2', 'local'])

    const applied = applyCompletionSuggestion('-e env1,', envCtx!, envSuggestions[0]!)
    expect(applied.nextQuery).toBe('-e env1,env2')
    expect(applied.nextCursor).toBe(12)
  })

  it('completes projects scoped to active environments and excludes already selected projects', () => {
    const ctx = detectCompletionContext('-e local -p super-one,super', 27)
    expect(ctx?.kind).toBe('project')
    const suggestions = buildCompletionSuggestions(ctx, environments, projects, ['local'])
    expect(suggestions.map((s) => (s.kind === 'project' ? s.project.name : ''))).toEqual(['super-one-test'])

    const applied = applyCompletionSuggestion('-e local -p super-one,super', ctx!, suggestions[0]!)
    expect(applied.nextQuery).toBe('-e local -p super-one,super-one-test')
  })
})

describe('search-scope-helpers multi-select', () => {
  it('resolves multiple environments and multiple projects for sessions and files', () => {
    const sessionTargets = resolveTargetSessionEnvs(
      environments,
      ['local', 'env1'],
      ['/work/super-one', '/work/super-one-test', 'remote:env1:/srv/super-one'],
      projects[0]!,
    )
    expect(sessionTargets).toEqual([
      { env: environments[0], hostPaths: ['/work/super-one', '/work/super-one-test'] },
      { env: environments[1], hostPaths: ['/srv/super-one'] },
    ])

    const fileProjects = resolveTargetFileProjects(
      environments,
      projects,
      ['local', 'env2'],
      ['/work/super-one', 'remote:env2:/srv/api-gateway'],
      projects[0]!,
    )
    expect(fileProjects.map((p) => p.pathKey)).toEqual([
      '/work/super-one',
      'remote:env2:/srv/api-gateway',
    ])

    expect(resolveTargetSessionEnvs(environments, 'all', 'default', null, true)).toEqual([])
    expect(resolveTargetFileProjects(environments, projects, 'all', 'default', null, true)).toEqual([])
  })
})

describe('query-flag-commit', () => {
  it('commits whitespace-terminated valid flags, removes them from query, and merges filters', () => {
    const first = extractCommittedFlags('-e env1,env2 ', 13, 'all', 'default', environments, projects)
    expect(first.committed).toBe(true)
    expect(first.nextQuery).toBe('')
    expect(first.nextCursor).toBe(0)
    expect(first.nextEnvironmentId).toEqual(['env1', 'env2'])

    const second = extractCommittedFlags(
      'auth -e local ',
      14,
      first.nextEnvironmentId,
      'default',
      environments,
      projects,
    )
    expect(second.committed).toBe(true)
    expect(second.nextQuery).toBe('auth ')
    expect(second.nextCursor).toBe(5)
    expect(second.nextEnvironmentId).toEqual(['env1', 'env2', 'local'])

    const incomplete = extractCommittedFlags('-e env1,env2', 12, 'all', 'default', environments, projects)
    expect(incomplete.committed).toBe(false)

    const unmatched = extractCommittedFlags('-e nonexistent ', 15, 'all', 'default', environments, projects)
    expect(unmatched.committed).toBe(false)
  })

  it('toggles environments and projects cleanly while pruning incompatible projects', () => {
    const added = toggleEnvironmentSelection('env1', ['local'], ['/work/super-one'], projects, projects[0]!)
    expect(added.nextEnvironmentId).toEqual(['local', 'env1'])
    expect(added.nextProjectPath).toEqual(['/work/super-one'])

    const removed = toggleEnvironmentSelection(
      'local',
      ['local', 'env1'],
      ['/work/super-one', 'remote:env1:/srv/super-one'],
      projects,
      projects[0]!,
    )
    expect(removed.nextEnvironmentId).toEqual(['env1'])
    expect(removed.nextProjectPath).toEqual(['remote:env1:/srv/super-one'])

    expect(toggleProjectSelection('/work/super-one-test', ['/work/super-one'], projects[0]!))
      .toEqual(['/work/super-one', '/work/super-one-test'])
    expect(toggleProjectSelection('/work/super-one', ['/work/super-one'], projects[0]!))
      .toBe('default')
  })

  it('commits env and project completions directly into filters and strips the flag from query', () => {
    const envCtx = detectCompletionContext('auth -e en', 10)!
    const envSuggestions = buildCompletionSuggestions(envCtx, environments, projects, 'all')
    const envCommitted = commitCompletionSuggestion(
      'auth -e en',
      envCtx,
      envSuggestions[0]!,
      'all',
      'default',
      environments,
      projects,
    )
    expect(envCommitted.committed).toBe(true)
    expect(envCommitted.nextQuery).toBe('auth')
    expect(envCommitted.nextCursor).toBe(4)
    expect(envCommitted.nextEnvironmentId).toEqual(['env1'])

    const multiCtx = detectCompletionContext('-e env1,en', 10)!
    const multiSuggestions = buildCompletionSuggestions(multiCtx, environments, projects, 'all')
    const multiCommitted = commitCompletionSuggestion(
      '-e env1,en',
      multiCtx,
      multiSuggestions[0]!,
      'all',
      'default',
      environments,
      projects,
    )
    expect(multiCommitted.committed).toBe(true)
    expect(multiCommitted.nextQuery).toBe('')
    expect(multiCommitted.nextEnvironmentId).toEqual(['env1', 'env2'])

    const projCtx = detectCompletionContext('-p sup', 6)!
    const projSuggestions = buildCompletionSuggestions(projCtx, environments, projects, ['local'])
    const projCommitted = commitCompletionSuggestion(
      '-p sup',
      projCtx,
      projSuggestions[0]!,
      ['local'],
      'default',
      environments,
      projects,
    )
    expect(projCommitted.committed).toBe(true)
    expect(projCommitted.nextQuery).toBe('')
    expect(projCommitted.nextProjectPath).toEqual(['/work/super-one'])
  })
})
