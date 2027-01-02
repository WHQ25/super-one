import { describe, expect, it } from 'vitest'
import type { DraftListEntry } from '@superone/shared/environment/draft-rpc'
import type { MobileEnvironmentBucket } from './multi-device-state'
import {
  claimsSwipeBack,
  commitsSwipeBack,
  draftScopeForFocus,
  draftsForFocus,
  environmentFolderMark,
  environmentInputAttentionCount,
  focusBack,
  focusContextKey,
  focusEnvironment,
  focusProject,
  focusSession,
  inputPathsFromActivity,
  isFocusTargetEqual,
  pinnedSessionsForFocus,
  projectHasInputAttention,
  sidebarFocusAncestorCrumbs,
  sidebarFocusCrumbs,
  summarizeEnvironmentCounts,
} from './sidebar-focus-state'
import type { SessionListRow } from './session-list-state'

const localBucket: MobileEnvironmentBucket = {
  connectionId: 'local',
  environmentId: 'env-local',
  label: 'Mac Studio',
  kind: 'local',
  connection: 'connected',
  activePath: null,
  isLocalHost: true,
  projectsStatus: 'ready',
  projects: [
    {
      key: '/work/app',
      environmentId: 'env-local',
      connectionId: 'local',
      isLocalHost: true,
      project: { path: '/work/app', name: 'app', repoIdentity: 'git:git@github.com:org/app.git' },
    },
    {
      key: '/work/docs',
      environmentId: 'env-local',
      connectionId: 'local',
      isLocalHost: true,
      project: { path: '/work/docs', name: 'docs' },
    },
  ],
}

const remoteBucket: MobileEnvironmentBucket = {
  connectionId: 'node-1',
  environmentId: 'env-remote',
  label: 'Linux Box',
  kind: 'cli-node',
  connection: 'connected',
  activePath: 'lan',
  isLocalHost: false,
  projectsStatus: 'ready',
  projects: [
    {
      key: 'remote:node-1:/srv/app',
      environmentId: 'env-remote',
      connectionId: 'node-1',
      isLocalHost: false,
      project: { path: '/srv/app', name: 'app', repoIdentity: 'git:https://github.com/org/app.git' },
    },
  ],
}

const offlineBucket: MobileEnvironmentBucket = {
  connectionId: 'node-2',
  environmentId: 'env-offline',
  label: 'GPU Server',
  kind: 'cli-node',
  connection: 'offline',
  activePath: null,
  isLocalHost: false,
  projectsStatus: 'idle',
  projects: [],
}

const buckets = [localBucket, remoteBucket, offlineBucket]

function makeDraft(id: string, projectPath: string | null, environmentId?: string | null): DraftListEntry {
  return {
    id,
    title: id,
    text: id,
    docJson: null,
    attachments: [],
    projectPath,
    harness: 'codex',
    model: null,
    permissionMode: null,
    settings: environmentId !== undefined ? { environmentId } : {},
    originSessionId: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

describe('sidebar-focus-state transitions', () => {
  it('drills into environment, project, and session while inheriting environmentId', () => {
    const env = focusEnvironment('env-remote')
    expect(env).toEqual({ kind: 'environment', environmentId: 'env-remote' })

    const proj = focusProject(env, '/srv/app', undefined, 'remote:node-1:/srv/app')
    expect(proj).toEqual({
      kind: 'project',
      folderPath: '/srv/app',
      environmentId: 'env-remote',
      projectKey: 'remote:node-1:/srv/app',
    })

    const sess = focusSession(proj, '/srv/app', 'sess-1', undefined, 'remote:node-1:/srv/app')
    expect(sess).toEqual({
      kind: 'session',
      folderPath: '/srv/app',
      sessionId: 'sess-1',
      environmentId: 'env-remote',
      projectKey: 'remote:node-1:/srv/app',
    })

    expect(focusBack(sess)).toEqual(proj)
    expect(focusBack(proj)).toEqual(env)
    expect(focusBack(env)).toBeNull()
    expect(focusBack(null)).toBeNull()
  })

  it('exits focus directly from project when environmentId is null', () => {
    const proj = focusProject(null, '/work/app', null)
    expect(focusBack(proj)).toBeNull()
  })

  it('builds crumbs and orders ancestors nearest-parent-first with root last', () => {
    const target = focusSession(null, '/srv/app', 'sess-1', 'env-remote', 'remote:node-1:/srv/app')
    const crumbs = sidebarFocusCrumbs(target, {
      root: 'Exit Focus',
      environment: 'Linux Box',
      project: 'app',
      session: 'Refactor sidebar',
    })
    expect(crumbs.map((c) => [c.id, c.label, c.current])).toEqual([
      ['root', 'Exit Focus', false],
      ['environment', 'Linux Box', false],
      ['project', 'app', false],
      ['session', 'Refactor sidebar', true],
    ])
    const ancestors = sidebarFocusAncestorCrumbs(crumbs)
    expect(ancestors.map((c) => c.id)).toEqual(['project', 'environment', 'root'])
  })

  it('produces stable focus context keys and equality checks', () => {
    const env = focusEnvironment('env-local')
    const proj = focusProject(env, '/work/app', 'env-local', '/work/app')
    const sess = focusSession(proj, '/work/app', 's1')
    expect(focusContextKey(null)).toBeNull()
    expect(focusContextKey(env)).toBe('environment:env-local')
    expect(focusContextKey(proj)).toBe('project:/work/app')
    expect(focusContextKey(sess)).toBeNull()
    expect(isFocusTargetEqual(proj, { kind: 'project', folderPath: '/work/app', environmentId: 'env-local', projectKey: '/work/app' })).toBe(true)
    expect(isFocusTargetEqual(proj, env)).toBe(false)
  })
})

describe('pinnedSessionsForFocus and draftsForFocus', () => {
  const pinned: SessionListRow[] = [
    { sessionId: 'p1', title: 'Local app', projectPath: '/work/app', isPinned: true },
    { sessionId: 'p2', title: 'Local docs', projectPath: '/work/docs', isPinned: true },
    { sessionId: 'p3', title: 'Remote app', projectPath: 'remote:node-1:/srv/app', isPinned: true },
  ]

  it('filters pinned sessions for environment focus', () => {
    expect(pinnedSessionsForFocus(pinned, focusEnvironment('env-local'), buckets).map((s) => s.sessionId))
      .toEqual(['p1', 'p2'])
    expect(pinnedSessionsForFocus(pinned, focusEnvironment('env-remote'), buckets).map((s) => s.sessionId))
      .toEqual(['p3'])
  })

  it('aggregates pinned sessions across devices for project focus with matching repo origin', () => {
    const proj = focusProject(null, '/work/app', 'env-local', '/work/app')
    expect(pinnedSessionsForFocus(pinned, proj, buckets).map((s) => s.sessionId))
      .toEqual(['p1', 'p3'])
  })

  it('returns empty pinned list and null draft scope for session focus', () => {
    const sess = focusSession(null, '/work/app', 'p1', 'env-local', '/work/app')
    expect(pinnedSessionsForFocus(pinned, sess, buckets)).toEqual([])
    expect(draftScopeForFocus(sess, buckets)).toBeNull()
  })

  it('computes draft scope and filters drafts across environment and project focus', () => {
    const drafts = [
      makeDraft('d1', '/work/app', 'env-local'),
      makeDraft('d2', '/work/docs', 'env-local'),
      makeDraft('d3', '/srv/app', 'env-remote'),
    ]
    const envScope = draftScopeForFocus(focusEnvironment('env-offline'), buckets)
    expect(envScope).toEqual({
      environmentIds: ['env-offline'],
      connectionIds: ['node-2'],
      offlineConnectionIds: ['node-2'],
    })

    const projFocus = focusProject(null, '/work/app', 'env-local', '/work/app')
    expect(draftScopeForFocus(projFocus, buckets)).toEqual({
      environmentIds: ['env-local', 'env-remote'],
      connectionIds: ['local', 'node-1'],
      projectKeys: ['/work/app', 'remote:node-1:/srv/app'],
      offlineConnectionIds: [],
    })
    expect(draftsForFocus(drafts, projFocus, buckets).map((d) => d.id)).toEqual(['d1', 'd3'])
    expect(draftsForFocus(drafts, focusEnvironment('env-local'), buckets).map((d) => d.id)).toEqual(['d1', 'd2'])
    expect(draftsForFocus(drafts, focusEnvironment('env-remote'), buckets).map((d) => d.id)).toEqual(['d3'])
  })
})

describe('attention and environment summaries', () => {
  it('counts collapsed environment input attention and matches project piercing', () => {
    const inputPaths = new Set(['/work/app', 'remote:node-1:/srv/app'])
    expect(projectHasInputAttention(localBucket.projects[0]!, inputPaths)).toBe(true)
    expect(projectHasInputAttention(localBucket.projects[1]!, inputPaths)).toBe(false)
    expect(environmentInputAttentionCount(localBucket, inputPaths)).toBe(1)
    expect(environmentInputAttentionCount(remoteBucket, inputPaths)).toBe(1)
  })

  it('derives input paths strictly from pending user input and computes environment corner marks', () => {
    const activity = {
      s1: { sessionId: 's1', projectPath: '/work/app', status: 'idle', provider: 'codex' as const, pendingCount: 1, pendingReason: { en: null, zh: null } },
      s2: { sessionId: 's2', projectPath: '/work/docs', status: 'streaming', provider: 'codex' as const, pendingCount: 0, pendingReason: { en: null, zh: null } },
      s3: { sessionId: 's3', projectPath: 'remote:node-1:/srv/app', status: 'idle', provider: 'codex' as const, pendingCount: 0, isUnseen: true, pendingReason: { en: null, zh: null } },
    }
    const paths = inputPathsFromActivity(activity)
    expect(paths.has('/work/app')).toBe(true)
    expect(paths.has('/work/docs')).toBe(false)
    expect(paths.has('remote:node-1:/srv/app')).toBe(false)
    expect(environmentFolderMark(localBucket, { s2: activity.s2 })).toBe('running')
    expect(environmentFolderMark(localBucket, activity)).toBe('attention')
    expect(environmentFolderMark(remoteBucket, activity)).toBe('attention')
    expect(environmentFolderMark(offlineBucket, activity)).toBeNull()
    expect(summarizeEnvironmentCounts(buckets)).toEqual({ total: 3, online: 2, offline: 1 })
  })
})

describe('swipe back in focus', () => {
  const drag = { dx: 40, dy: 4, startX: 120, rowRevealed: false }

  it('claims a rightward drag in the bubble phase, where rows have answered first', () => {
    expect(claimsSwipeBack({ ...drag, phase: 'bubble' })).toBe(true)
  })

  it('claims over a row only when the drag starts at the left edge', () => {
    expect(claimsSwipeBack({ ...drag, phase: 'capture' })).toBe(false)
    expect(claimsSwipeBack({ ...drag, startX: 12, phase: 'capture' })).toBe(true)
  })

  it('leaves leftward, vertical and open-row drags alone', () => {
    expect(claimsSwipeBack({ ...drag, dx: -40, phase: 'bubble' })).toBe(false)
    expect(claimsSwipeBack({ ...drag, dx: 20, dy: 30, phase: 'bubble' })).toBe(false)
    expect(claimsSwipeBack({ ...drag, startX: 4, rowRevealed: true, phase: 'capture' })).toBe(false)
  })

  it('goes back once the drag travelled far enough or was flicked', () => {
    expect(commitsSwipeBack({ dx: 30, vx: 0.1 })).toBe(false)
    expect(commitsSwipeBack({ dx: 60, vx: 0.1 })).toBe(true)
    expect(commitsSwipeBack({ dx: 30, vx: 0.8 })).toBe(true)
  })
})
