/**
 * The files-previewer context for a remote session, and the Retry path that
 * has only the payload's `remote:` root to work from
 * (inline-files-previewer.md §2.2).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionEnvironmentDescriptor, WorkspaceEntry } from '@superone/shared/environment'
import type { EnvironmentRpcClient } from './environment-rpc-client'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'

const state = vi.hoisted(() => ({ userData: '' }))
// The zone's delivery record: a table that cannot be read protects every zone file (R5).
vi.mock('../db/database', async () => (await import('../../test/fixtures/delivery-db')).deliveryDatabase())
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { resolveRemotePreviewerContext, statPreviewerFileForRoot, type PreviewerHost } from './files-previewer-context'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'previewer-ctx-'))
  state.userData = root
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function fakeHost(opts: {
  project: Record<string, WorkspaceEntry[]>
  zone?: Record<string, Buffer>
  session?: { cwd?: string; projectId?: string } | null
  /** Every project the node lists, keyed by id; `remoteWorkspaceListDir` answers per project. */
  projects?: Record<string, { path: string; dirs: Record<string, WorkspaceEntry[]> }>
}): PreviewerHost {
  const zone = opts.zone ?? {}
  const projects = opts.projects ?? { p1: { path: '/home/node/proj', dirs: opts.project } }
  return {
    getSession: async () => opts.session === undefined ? { cwd: '/home/node/proj', projectId: 'p1' } : opts.session,
    getRemoteProjectPath: async (_c, id) => projects[id]?.path ?? null,
    listProjects: async () => Object.entries(projects).map(([projectId, { path }]) => ({ projectId, path })),
    getSyncZone: () => ({ syncRoot: '/home/node/.superone/node/sync', os: 'linux' }),
    artifactStat: async (_c, _s, rel) => {
      const f = zone[rel]
      return f ? { exists: true, size: f.length, mtimeMs: 1_700_000_000_000 } : { exists: false, size: 0, mtimeMs: 0 }
    },
    artifactGet: async (_c, input) => {
      const f = zone[input.relativePath]!
      const slice = f.subarray(input.offset, input.offset + input.maxBytes)
      return { chunk: slice.toString('base64'), total: f.length, mtimeMs: 1_700_000_000_000, eof: input.offset + slice.length >= f.length }
    },
    remoteWorkspaceListDir: async (_c, p, dir) => projects[p]?.dirs[dir] ?? [],
  }
}

describe('remote previewer context', () => {
  it('previews a session-zone image beyond the descriptor TTL without a hardware refresh', async () => {
    vi.useFakeTimers()
    try {
      const getDescriptor = vi.fn()
      const gateway = new RemoteEnvironmentGateway({ getDescriptor } as unknown as EnvironmentRpcClient)
      gateway.rememberDescriptor({
        environmentId: 'env-1',
        label: 'node',
        platform: { os: 'linux', arch: 'x64' },
        nodeVersion: 'v22.0.0',
        protocolVersion: 1,
        syncRoot: '/home/node/.superone/node/sync',
        capabilities: { methods: ['artifact.put'], harnessIds: ['claude'], coldSessionResume: true, turnReattach: false, hostActionV1: true },
      } satisfies ExecutionEnvironmentDescriptor)
      const host = fakeHost({ project: {}, zone: { 'agent/preview-check.png': Buffer.from('pngdata') } })
      host.getSyncZone = () => gateway.syncZone()
      const path = '/home/node/.superone/node/sync/s1/agent/preview-check.png'
      // Rebuild the context each time: a card created before expiry already captured its zone.
      for (const elapsed of [59_999, 1, 1, 60_000]) {
        vi.advanceTimersByTime(elapsed)
        const ctx = await resolveRemotePreviewerContext('c1', 's1', host)
        expect(await ctx!.resolveOne({ path })).toMatchObject({ kind: 'image', size: 7, absolutePath: path })
        expect(await statPreviewerFileForRoot(ctx!.root!, path, { host, projectIdFor: async () => 'p1' }))
          .toMatchObject({ kind: 'image', size: 7 })
        expect(await ctx!.resolveOne({ path: '/tmp/preview-check.png' }))
          .toMatchObject({ kind: 'unpreviewable', reason: 'outside_readable_roots' })
      }
      expect(getDescriptor).not.toHaveBeenCalled()
      gateway.clearDescriptor()
      const disconnected = await resolveRemotePreviewerContext('c1', 's1', host)
      expect(await disconnected!.resolveOne({ path }))
        .toMatchObject({ kind: 'unpreviewable', reason: 'outside_readable_roots' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keys the payload by the project host path and resolves files where they live', async () => {
    const host = fakeHost({ project: { docs: [{ name: 'plan.md', path: 'docs/plan.md', type: 'file', size: 12 }] } })
    const ctx = await resolveRemotePreviewerContext('c1', 's1', host)
    expect(ctx?.root).toBe('remote:c1:/home/node/proj')
    expect(await ctx!.resolveOne({ path: 'docs/plan.md' })).toMatchObject({ kind: 'markdown', size: 12 })
  })

  it('previews from the worktree when the session works in one the node lists as a project', async () => {
    // A fork into a worktree keeps the parent's projectId but moves cwd
    // outside its root. Node reads are project-relative, so the only way to
    // reach the worktree's files without widening authorisation is through
    // the project the node already has for that path.
    const host = fakeHost({
      project: {},
      session: { cwd: '/home/node/.worktrees/proj/feat-x', projectId: 'p1' },
      projects: {
        p1: { path: '/home/node/proj', dirs: { docs: [{ name: 'plan.md', path: 'docs/plan.md', type: 'file', size: 1 }] } },
        p2: { path: '/home/node/.worktrees/proj/feat-x', dirs: { docs: [{ name: 'plan.md', path: 'docs/plan.md', type: 'file', size: 99 }] } },
      },
    })
    const ctx = await resolveRemotePreviewerContext('c1', 's1', host)
    expect(ctx?.root).toBe('remote:c1:/home/node/.worktrees/proj/feat-x')
    expect(await ctx!.resolveOne({ path: 'docs/plan.md' })).toMatchObject({ kind: 'markdown', size: 99, absolutePath: '/home/node/.worktrees/proj/feat-x/docs/plan.md' })
  })

  it('keeps the registered root when the worktree is not a project the node lists', async () => {
    // Registering it here would add a ghost project on the node for every
    // forked session; that stays the person's call, so the file is reported
    // as outside what the desktop can serve rather than quietly spliced in.
    const host = fakeHost({ project: {}, session: { cwd: '/home/node/.worktrees/proj/feat-x', projectId: 'p1' } })
    const ctx = await resolveRemotePreviewerContext('c1', 's1', host)
    expect(ctx?.root).toBe('remote:c1:/home/node/proj')
    expect(await ctx!.resolveOne({ path: 'docs/plan.md' })).toMatchObject({ kind: 'unpreviewable', reason: 'outside_readable_roots' })
  })

  it('answers nothing for a session the node does not know', async () => {
    expect(await resolveRemotePreviewerContext('c1', 's1', fakeHost({ project: {}, session: null }))).toBeUndefined()
  })
})

describe('re-stat for Retry', () => {
  it('stats a node project file that appeared after the card said missing', async () => {
    // The first build saw no file; the agent wrote it; Retry must find it on the node, not on this disk.
    const host = fakeHost({ project: { reports: [{ name: 'q3.pdf', path: 'reports/q3.pdf', type: 'file', size: 512 }] } })
    const file = await statPreviewerFileForRoot('remote:c1:/home/node/proj', '/home/node/proj/reports/q3.pdf', { host, projectIdFor: async () => 'p1' })
    expect(file).toMatchObject({ kind: 'pdf', size: 512, absolutePath: '/home/node/proj/reports/q3.pdf' })
  })

  it('stats a zone file through the mirror', async () => {
    const host = fakeHost({ project: {}, zone: { 'agent/report.md': Buffer.from('# done') } })
    const file = await statPreviewerFileForRoot('remote:c1:/home/node/proj', '/home/node/.superone/node/sync/s1/agent/report.md', { host, projectIdFor: async () => 'p1' })
    expect(file).toMatchObject({ kind: 'markdown', size: 6 })
  })

  it('leaves a local root to the local resolver', async () => {
    expect(await statPreviewerFileForRoot('/Users/me/proj', '/Users/me/proj/a.md')).toBeUndefined()
  })
})
