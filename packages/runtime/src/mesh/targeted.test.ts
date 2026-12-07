import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { ARTIFACT_RPC_METHODS } from '@superone/shared/environment'
import { ArtifactZoneService } from '../workspace/artifact-zone'
import { createSqliteHostActionStore } from '../session/host-action-store'
import { HostActionChannel } from '../session/host-action-channel'
import { ARTIFACT_HANDLERS } from '../server/rpc-artifacts'
import { dispatchRpc } from '../server/rpc-dispatch'
import type { RpcContext } from '../server/rpc-context'
import {
  acceptInvocationWake,
  advertiseMeshTool,
  providerConfirmation,
  routeWorkspaceTool,
  runTargetedTool,
} from './target'
import { createMemoryPeerArtifacts, isCreateOnlyConflict, openPeerArtifacts } from './peer-artifact'

const dbs: Database.Database[] = []
const channels: HostActionChannel[] = []
const dirs: string[] = []

afterEach(() => {
  for (const channel of channels.splice(0)) channel.shutdown('test')
  while (dbs.length) dbs.pop()?.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function store() {
  const db = new Database(':memory:')
  dbs.push(db)
  return createSqliteHostActionStore(db)
}

function sha(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

describe('targeted host actions', () => {
  it('admits only the target, skips rebind, and fails an unanswered wake as unavailable', () => {
    const actions = store()
    const targeted = actions.create({
      sessionId: 's1',
      controllerClientSessionId: 'desktop',
      toolName: 'browser_snapshot',
      toolGroup: 'browser',
      args: { relativePath: 'browser/node-b/shot.png' },
      replayPolicy: 'safe',
      now: 1_000,
      deadlineMs: 1_000,
      target: { member: 'node-b', clientSessionId: 'exec-b', zonePaths: ['browser/node-b/shot.png'] },
    })
    const local = actions.create({
      sessionId: 's1',
      controllerClientSessionId: 'desktop',
      toolName: 'browser_snapshot',
      toolGroup: 'browser',
      args: {},
      replayPolicy: 'safe',
      now: 1_000,
      deadlineMs: 50_000,
    })
    expect(actions.listOutstanding('desktop').map((row) => row.actionId)).toEqual([local.actionId])
    expect(actions.listOutstanding('exec-b').map((row) => row.actionId)).toEqual([targeted.actionId])
    expect(actions.listChangesAfter('desktop', '0', 20).map((row) => row.actionId)).not.toContain(targeted.actionId)
    expect(actions.listChangesAfter('exec-b', '0', 20).map((row) => row.actionId)).toContain(targeted.actionId)
    expect(() => actions.claim({ actionId: targeted.actionId, expectedVersion: 1, controllerClientSessionId: 'desktop', now: 1_100 })).toThrow(/controller/)
    const claimed = actions.claim({ actionId: targeted.actionId, expectedVersion: 1, controllerClientSessionId: 'exec-b', now: 1_100 })
    expect(claimed.row.controllerClientSessionId).toBe('exec-b')
    actions.respond({
      actionId: targeted.actionId,
      claimToken: claimed.claimToken,
      controllerClientSessionId: 'exec-b',
      outcome: 'succeeded',
      result: { ok: true },
    })

    const waiting = actions.create({
      sessionId: 's1',
      controllerClientSessionId: 'desktop',
      toolName: 'browser_snapshot',
      toolGroup: 'browser',
      args: {},
      replayPolicy: 'safe',
      now: 1_000,
      deadlineMs: 1_000,
      target: { member: 'node-b', clientSessionId: 'exec-b', zonePaths: ['browser/node-b/shot.png'] },
    })
    const rebound = actions.rebindSessionController({ sessionId: 's1', toControllerClientSessionId: 'desktop-2', now: 1_200 })
    expect(rebound.migrated.map((row) => row.actionId)).toContain(local.actionId)
    expect(rebound.migrated.map((row) => row.actionId)).not.toContain(waiting.actionId)
    expect(actions.get(waiting.actionId)?.controllerClientSessionId).toBe('exec-b')
    expect(actions.targetMember(waiting.actionId)?.zonePaths).toEqual(['browser/node-b/shot.png'])

    actions.pauseConfirmation(waiting.actionId, 1_500)
    expect(providerConfirmation({ hasRoute: false })).toEqual({ ok: false, reason: 'closed' })
    expect(providerConfirmation({ hasRoute: true }).ok).toBe(true)
    actions.reconcileExpired(9_000)
    expect(actions.get(waiting.actionId)?.state).toBe('pending')
    const resumed = actions.resumeConfirmation(waiting.actionId, 5_000)
    expect(resumed?.state).toBe('pending')
    const failed = actions.reconcileExpired((resumed?.deadline ?? 0) + 1)
    const unanswered = failed.find((row) => row.actionId === waiting.actionId)
    expect(unanswered?.state).toBe('failed')
    expect(JSON.parse(unanswered?.errorJson ?? '{}')).toEqual({ code: 'unavailable', member: 'node-b' })
  })

  it('routes a targeted call, refuses an agent output directory, and names who would accept it', async () => {
    const actions = store()
    const channel = new HostActionChannel({
      store: actions,
      session: () => ({
        controllerClientSessionId: 'desktop',
        hostActionCapabilityVersion: 1,
        hostActionToolGroups: ['browser', 'terminal', 'fs'],
        closed: false,
        streaming: true,
      }),
      consumerLive: () => false,
      meshTargets: {
        sessionHostId: 'host-a',
        resolve: (member) => member === 'node-b'
          ? { clientSessionId: 'exec-b', providerDirectory: 'browser/node-b', tag: 'node-b' }
          : null,
        members: () => [{ id: 'node-b', offers: ['browser', 'agent'], grantsCaller: ['browser', 'agent'] }],
      },
    })
    channels.push(channel)
    const members = [{ id: 'node-b', offers: ['browser', 'agent'], grantsCaller: ['browser', 'agent'] }]
    expect(routeWorkspaceTool({ tool: 'terminal_exec', environmentId: 'node-b', sessionHostId: 'host-a', members })).toMatchObject({
      ok: true, member: 'node-b', capability: 'agent', cap: 'terminal:operate',
    })
    expect(routeWorkspaceTool({ tool: 'files_read', environmentId: null, sessionHostId: 'host-a', members })).toMatchObject({
      ok: true, member: 'host-a', capability: 'agent', cap: 'workspace:read',
    })
    expect(routeWorkspaceTool({ tool: 'files_write', environmentId: 'host-a', sessionHostId: 'host-a', members })).toMatchObject({
      ok: true, member: 'host-a', cap: 'workspace:write',
    })
    const omitted = channel.request({
      sessionId: 's1',
      toolName: 'browser_snapshot',
      toolGroup: 'browser',
      args: {},
      deadlineMs: 60_000,
    })
    await expect(omitted).rejects.toThrow(/no live executor/)
    expect(actions.listOutstanding('desktop')).toHaveLength(0)
    const output = channel.request({
      sessionId: 's1',
      toolName: 'browser_snapshot',
      toolGroup: 'browser',
      args: { environmentId: 'node-b', outputDir: '/tmp/agent-picked', relativePath: 'browser/node-b/shot.png' },
      deadlineMs: 60_000,
    })
    await expect(output).rejects.toThrow(/outputs land in browser\/node-b/)
    const computer = channel.request({
      sessionId: 's1',
      toolName: 'computer_act',
      toolGroup: 'computer',
      args: { environmentId: 'node-b' },
      deadlineMs: 60_000,
    })
    await expect(computer).rejects.toThrow(/would accept: none/)
    const read = channel.request({
      sessionId: 's1',
      toolName: 'files_read',
      toolGroup: 'fs',
      args: { environmentId: 'node-b', path: 'notes/log.txt' },
      deadlineMs: 60_000,
    })
    read.catch(() => undefined)
    expect(actions.listOutstanding('exec-b')).toHaveLength(1)
    expect(actions.listOutstanding('desktop')).toHaveLength(0)
    expect(actions.targetMember(actions.listOutstanding('exec-b')[0]!.actionId)?.zonePaths).toEqual(['notes/log.txt'])
    const term = channel.request({
      sessionId: 's1',
      toolName: 'terminal_exec',
      toolGroup: 'terminal',
      args: { environmentId: 'node-b', command: 'echo hi' },
      deadlineMs: 60_000,
    })
    term.catch(() => undefined)
    const outstanding = actions.listOutstanding('exec-b')
    expect(outstanding.map((row) => actions.get(row.actionId)?.toolName).sort()).toEqual(['files_read', 'terminal_exec'])
    const claimed = channel.claim({
      actionId: outstanding.find((row) => actions.get(row.actionId)?.toolName === 'files_read')!.actionId,
      expectedVersion: 1,
      controllerClientSessionId: 'exec-b',
    })
    expect(claimed.toolName).toBe('files_read')
    expect(claimed.meshGrants).toEqual([
      { capability: 'browser' },
      { capability: 'agent' },
    ])
    expect(() => channel.claim({
      actionId: claimed.actionId,
      expectedVersion: 1,
      controllerClientSessionId: 'desktop',
    })).toThrow(/controller|pending/)
  })
})

describe('peer artifacts', () => {
  it('limits a peer to its directory, abandons a create-only conflict, and wakes once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'peer-artifact-'))
    dirs.push(root)
    const zone = new ArtifactZoneService(join(root, 'sync'))
    const peers = createMemoryPeerArtifacts()
    peers.notePair({ sessionId: 's1', clientSessionId: 'exec-b', fingerprint: 'node-b', tag: 'node-b' })
    const ctx = {
      client: {
        clientSessionId: 'exec-b',
        scopes: ['session:read', 'session:operate'],
        mesh: true,
        meshFingerprint: 'node-b',
        devicePublicKeyFingerprint: 'fp',
        devicePublicKeyPem: 'pem',
      },
      artifacts: zone,
      projects: {},
      leases: { assertValid() { throw new Error('lease should not be required') } },
      mesh: { peers },
      sessions: {
        get: (id: string) => (id === 's1' || id === 's2' ? { controllerClientSessionId: 'desktop' } : null),
        notifyArtifactsCompleted: async () => ({ delivered: true }),
      },
    } as unknown as RpcContext & Required<Pick<RpcContext, 'artifacts' | 'sessions'>>
    const put = ARTIFACT_HANDLERS[ARTIFACT_RPC_METHODS.put]!
    const stat = ARTIFACT_HANDLERS[ARTIFACT_RPC_METHODS.stat]!
    const del = ARTIFACT_HANDLERS[ARTIFACT_RPC_METHODS.delete]!
    const list = ARTIFACT_HANDLERS[ARTIFACT_RPC_METHODS.list]!
    const get = ARTIFACT_HANDLERS[ARTIFACT_RPC_METHODS.get]!
    const body = Buffer.from('png')
    const ok = await put({
      sessionId: 's1',
      relativePath: 'browser/node-b/shot.png',
      transferId: 't1',
      offset: 0,
      total: body.length,
      sha256: sha(body),
      chunk: body.toString('base64'),
      final: true,
    }, ctx, ARTIFACT_RPC_METHODS.put)
    expect(ok.result).toMatchObject({ ok: true })
    expect(peers.lookup('s1', 'node-b')?.claimed).toEqual(['browser/node-b/shot.png'])
    expect((await list({ sessionId: 's1', relativePath: 'browser/node-b' }, ctx, ARTIFACT_RPC_METHODS.list)).error).toBeUndefined()
    expect((await get({ sessionId: 's1', relativePath: 'browser/node-b/shot.png', offset: 0, maxBytes: 16 }, ctx, ARTIFACT_RPC_METHODS.get)).error).toBeUndefined()
    expect((await stat({ sessionId: 's1', relativePath: 'browser/someone-else/shot.png' }, ctx, ARTIFACT_RPC_METHODS.stat)).error?.message).toBe('outside provider directory')
    expect((await get({ sessionId: 's1', relativePath: 'browser/node-b/../shot.png' }, ctx, ARTIFACT_RPC_METHODS.get)).error?.message).toBe('reserved')
    const uncommitted = await dispatchRpc('session.notifyArtifactCompleted', {
      sessionId: 's1',
      notificationId: 'n0',
      relativePaths: ['browser/node-b/missing.png'],
    }, ctx)
    expect(uncommitted.error?.message).toBe('not committed')
    const woke = await dispatchRpc('session.notifyArtifactCompleted', {
      sessionId: 's1',
      notificationId: 'n1',
      relativePaths: ['browser/node-b/shot.png'],
    }, ctx)
    expect(woke.result).toMatchObject({ delivered: true })
    const again = await dispatchRpc('session.notifyArtifactCompleted', {
      sessionId: 's1',
      notificationId: 'n2',
      relativePaths: ['browser/node-b/shot.png'],
    }, ctx)
    expect(again.error?.message).toBe('already woken')
    const outside = await put({
      sessionId: 's1',
      relativePath: 'browser/other/shot.png',
      transferId: 't2',
      offset: 0,
      total: 1,
      sha256: sha(Buffer.from('x')),
      chunk: Buffer.from('x').toString('base64'),
      final: true,
    }, ctx, ARTIFACT_RPC_METHODS.put)
    expect(outside.error?.message).toBe('outside provider directory')
    expect((await stat({ sessionId: 's2', relativePath: 'browser/node-b/shot.png' }, ctx, ARTIFACT_RPC_METHODS.stat)).error?.message).toBe('not the session controller')
    expect((await stat({ sessionId: 's1', relativePath: 'attachment/original.png' }, ctx, ARTIFACT_RPC_METHODS.stat)).error?.message).toBe('attachment original')
    expect((await stat({ sessionId: 's1', relativePath: 'browser/node-b/.owner' }, ctx, ARTIFACT_RPC_METHODS.stat)).error?.message).toBe('reserved')
    expect((await del({ sessionId: 's1', relativePath: 'browser/node-b/shot.png' }, ctx, ARTIFACT_RPC_METHODS.delete)).error?.message).toBe('delete refused')
    peers.commit('s1', 'node-b', 'browser/other/handed.png')
    expect((await stat({ sessionId: 's1', relativePath: 'browser/other/handed.png' }, ctx, ARTIFACT_RPC_METHODS.stat)).result).toMatchObject({ exists: false })
    let conflict: unknown
    try {
      zone.put({
        sessionId: 's1',
        relativePath: 'browser/node-b/shot.png',
        transferId: 'again',
        offset: 0,
        total: body.length,
        sha256: sha(body),
        chunk: body.toString('base64'),
        final: true,
        createOnly: true,
      })
    } catch (err) {
      conflict = err
    }
    expect(isCreateOnlyConflict(conflict)).toBe(true)
    expect((conflict as Error).message).toBe('nothing was committed')
    peers.markRemoved('node-b')
    const next = await put({
      sessionId: 's1',
      relativePath: 'browser/node-b/next.png',
      transferId: 't3',
      offset: 0,
      total: 1,
      sha256: sha(Buffer.from('n')),
      chunk: Buffer.from('n').toString('base64'),
      final: true,
    }, ctx, ARTIFACT_RPC_METHODS.put)
    expect(next.error?.message).toBe('removed')

    const home = mkdtempSync(join(tmpdir(), 'peer-sqlite-'))
    dirs.push(home)
    const disk = openPeerArtifacts(home)
    disk.notePair({ sessionId: 's1', clientSessionId: 'exec-b', fingerprint: 'node-b', tag: 'node-b' })
    disk.commit('s1', 'node-b', 'browser/node-b/shot.png')
    expect(disk.wake('s1', 'node-b', 'browser/node-b/shot.png')).toEqual({ ok: true })
    expect(disk.wake('s1', 'node-b', 'browser/node-b/shot.png')).toEqual({ ok: false, reason: 'already woken' })
  })
})

describe('invocation and tool grants', () => {
  it('opens no connection without the grant, and runs browser but not computer', async () => {
    const connect = vi.fn()
    const ctx = (grants: { capability: string }[]) => ({
      client: {
        clientSessionId: 'exec-b',
        scopes: ['session:operate'],
        mesh: true,
        meshFingerprint: 'node-b',
        devicePublicKeyFingerprint: 'fp',
        devicePublicKeyPem: 'pem',
      },
      identity: { environmentId: 'env', label: 'node', publicKeyFingerprint: 'fp' },
      hooks: { experimentalMeshEnabled: () => true, connectInvocation: connect },
      mesh: { grantsFor: () => grants },
      capabilities: {},
      startedAt: 0,
    }) as unknown as RpcContext
    const denied = await dispatchRpc('invocation.wake', { capability: 'browser' }, ctx([]))
    expect(denied.error?.message).toMatch(/not granted/)
    expect(connect).not.toHaveBeenCalled()
    const allowed = await dispatchRpc('invocation.wake', { capability: 'browser' }, ctx([{ capability: 'browser' }]))
    expect(allowed.result).toMatchObject({ connected: true, capability: 'browser' })
    expect(connect).toHaveBeenCalledTimes(1)
    const computer = await dispatchRpc('invocation.wake', { capability: 'computer' }, ctx([{ capability: 'browser' }]))
    expect(computer.error?.message).toMatch(/not granted: computer/)
    expect(connect).toHaveBeenCalledTimes(1)
    const grants = [{ capability: 'browser' }]
    expect(runTargetedTool({ tool: 'browser_snapshot', grants }).ok).toBe(true)
    expect(runTargetedTool({ tool: 'computer_click', grants })).toEqual({ ok: false, message: 'not granted: computer' })
    const hidden = advertiseMeshTool({
      tool: 'browser_snapshot',
      description: 'Take a screenshot.',
      hostOffers: false,
      members: [{ id: 'node-b', offers: ['browser'], grantsHost: false }],
    })
    expect(hidden.advertise).toBe(false)
    const shown = advertiseMeshTool({
      tool: 'browser_snapshot',
      description: 'Take a screenshot.',
      hostOffers: false,
      members: [{ id: 'node-b', offers: ['browser'], grantsHost: true }],
    })
    expect(shown.environmentIdRequired).toBe(true)
    expect(shown.description).toMatch(/environmentId is required/)
  })
})

describe('a grant narrowed to part of a capability', () => {
  it('is no grant for a tool run for another member', () => {
    const narrowed = [{ capability: 'device', scope: { deviceKind: 'phone' } }, { capability: 'agent', scope: { harness: 'codex' } }]
    expect(runTargetedTool({ tool: 'device_list', grants: narrowed })).toEqual({ ok: false, message: 'not granted: device' })
    expect(runTargetedTool({ tool: 'terminal_tabs', grants: narrowed })).toEqual({ ok: false, message: 'not granted: agent' })
    expect(acceptInvocationWake({ capability: 'device', grants: narrowed })).toEqual({ connect: false, reason: 'not_granted' })
    // Another grant of the whole capability covers it.
    expect(runTargetedTool({ tool: 'device_list', grants: [...narrowed, { capability: 'device' }] })).toEqual({ ok: true, capability: 'device' })
    expect(runTargetedTool({ tool: 'device_list', grants: [...narrowed, { capability: '*' }] })).toEqual({ ok: true, capability: 'device' })
    expect(acceptInvocationWake({ capability: 'access', grants: [{ capability: '*' }] })).toEqual({ connect: false, reason: 'not_granted' })
  })
})
