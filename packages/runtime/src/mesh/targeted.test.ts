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
  invocationDigest,
  NamedInvocations,
  providerConfirmation,
  routeWorkspaceTool,
  runMemberTool,
  runTargetedTool,
  sendsInvocationWakeOn,
} from './target'
import { bindMeshClient, resetMeshPeerLinksForTests, resolveMeshTarget } from './peer-links'
import { rawPublicKeyFromPem } from './sign'
import { addMeshMember, createMesh } from './store'
import { loadOrCreateIdentity } from '../server/identity'
import { admitPeerArtifact, createMemoryPeerArtifacts, isCreateOnlyConflict, meshProviderTag, openPeerArtifacts, providerArtifactPath } from './peer-artifact'

const dbs: Database.Database[] = []
const channels: HostActionChannel[] = []
const dirs: string[] = []

afterEach(() => {
  for (const channel of channels.splice(0)) channel.shutdown('test')
  resetMeshPeerLinksForTests()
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
  it('names a provider\'s file where the session host takes it, whatever the provider called it', () => {
    const tag = meshProviderTag('0123456789abcdef'.repeat(4))
    expect(tag).toBe('0123456789abcdef')
    const takes = (relativePath: string) => admitPeerArtifact({ op: 'put', relativePath, providerTag: tag, claimedPaths: [], removed: false })
    // A plain name keeps its name.
    expect(providerArtifactPath('browser/shot.png', tag)).toBe(`browser/${tag}/shot.png`)
    // A name the host does not take, and a file in a directory of its own, get one made of the path.
    const named = [
      'download/报告 final.pdf', 'download/总结 final.pdf', 'download/.hidden', 'download/a b/c d.tar.gz',
      'recording/run-1/clip.mp4', 'recording/run-2/clip.mp4', 'ios-simulator/UDID-1/shots/1.png',
    ].map((path) => providerArtifactPath(path, tag))
    for (const path of [providerArtifactPath('browser/shot.png', tag), ...named]) expect(takes(path)).toEqual({ ok: true })
    expect(new Set(named).size).toBe(named.length)
    expect(named[0]).toMatch(new RegExp(`^download/${tag}/[A-Za-z0-9][A-Za-z0-9._-]*\\.pdf$`))
    expect(named[4]).toMatch(new RegExp(`^recording/${tag}/run-1_clip-[0-9a-f]{8}\\.mp4$`))
    // What the provider wrote it as is refused there: the name is the host's rule, not a convention.
    expect(takes('browser/shot.png')).toEqual({ ok: false, reason: 'outside provider directory' })
    expect(takes(providerArtifactPath('browser/shot.png', 'another-provider'))).toEqual({ ok: false, reason: 'outside provider directory' })
  })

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

    // A member that also controls the session: its tools write as a provider, its own writes with the lease.
    peers.notePair({ sessionId: 's3', clientSessionId: 'exec-c', fingerprint: 'node-c', tag: 'node-c' })
    const both = {
      ...ctx,
      client: { ...ctx.client, clientSessionId: 'exec-c', meshFingerprint: 'node-c' },
      identity: { environmentId: 'env-host' },
      leases: { assertValid({ leaseId }: { leaseId: string }) { if (leaseId !== 'held') throw Object.assign(new Error('stale'), { code: 'failed_precondition' }) } },
      sessions: { ...ctx.sessions, get: () => ({ controllerClientSessionId: 'exec-c' }) },
    } as unknown as typeof ctx
    const write = (relativePath: string, lease?: string) => put({ sessionId: 's3', relativePath, transferId: `both-${relativePath.replaceAll('/', '-')}`, offset: 0, total: body.length,
      sha256: sha(body), chunk: body.toString('base64'), final: true, ...(lease ? { leaseId: lease, generation: '1' } : {}) }, both, ARTIFACT_RPC_METHODS.put)
    expect((await write('browser/node-c/shot.png')).result).toMatchObject({ ok: true })
    expect((await write('browser/shot.png')).error?.message).toBe('outside provider directory')
    expect(await write('browser/shot.png', 'held')).toMatchObject({ result: { ok: true } })
    expect((await write('browser/other.png', 'old')).error?.code).toBe('failed_precondition')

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

describe('a member that is not connected to the session host', () => {
  function channelTo(resolved: { wake?: (capability: string, actionId: string) => Promise<{ renew: boolean } | void> }, renewMs?: number) {
    const actions = store()
    const channel = new HostActionChannel({
      store: actions,
      session: () => ({ controllerClientSessionId: 'desktop', hostActionCapabilityVersion: 1, hostActionToolGroups: ['browser'], closed: false, streaming: true }),
      consumerLive: () => false,
      meshTargets: {
        sessionHostId: 'host-a',
        resolve: () => ({ clientSessionId: 'exec-b', providerDirectory: 'download/node-b', tag: 'node-b', ...resolved }),
        members: () => [{ id: 'node-b', offers: ['browser'], grantsCaller: ['browser'] }],
        ...(renewMs ? { renewMs } : {}),
      },
    })
    channels.push(channel)
    const request = () => channel.request({ sessionId: 's1', toolName: 'browser_snapshot', toolGroup: 'browser', args: { environmentId: 'node-b' } })
    return { actions, channel, request }
  }
  const outstanding = (actions: ReturnType<typeof store>) => actions.listOutstanding('exec-b').length

  it('is asked again for an action it keeps only a while, until the action is claimed or the request is refused', async () => {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const coded = (code: string) => Object.assign(new Error(code), { code })
    const asked: string[] = []
    let answer = (): Promise<{ renew: boolean } | void> => Promise.resolve({ renew: true })
    const wake = (_capability: string, actionId: string) => { asked.push(actionId); return answer() }

    // Waiting unclaimed, it is asked for again and again, under the one id, also while the member cannot be reached.
    const refused = channelTo({ wake }, 20)
    void refused.request()
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(3))
    answer = () => Promise.reject(coded('unavailable'))
    const away = asked.length
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(away + 2))
    expect(new Set(asked).size).toBe(1)
    // Refused once, it is asked for no more.
    answer = () => Promise.reject(coded('forbidden'))
    const before = asked.length
    await pause(150)
    expect(asked.length).toBeLessThanOrEqual(before + 1)
    expect(outstanding(refused.actions)).toBe(1)

    // Claimed, it is the run's, and is asked for no more.
    asked.length = 0
    answer = () => Promise.resolve({ renew: true })
    const claimed = channelTo({ wake }, 20)
    void claimed.request()
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(2))
    const [row] = claimed.actions.listOutstanding('exec-b')
    claimed.channel.claim({ actionId: row!.actionId, expectedVersion: row!.version, controllerClientSessionId: 'exec-b' })
    const atClaim = asked.length
    await pause(150)
    expect(asked).toHaveLength(atClaim)

    // A member asked only to connect is asked once.
    asked.length = 0
    answer = () => Promise.resolve()
    void channelTo({ wake }, 20).request()
    await pause(150)
    expect(asked).toHaveLength(1)
  })

  it('is asked to connect for the capability before the action exists, and then finds it', async () => {
    let asked: string[] = []
    let named: string[] = []
    let answer: () => void = () => {}
    const { actions, request } = channelTo({ wake: (capability, actionId) => { asked = [...asked, capability]; named = [...named, actionId]; return new Promise((resolve) => { answer = resolve }) } })
    const pending = request()
    await Promise.resolve()
    expect(asked).toEqual(['browser'])
    // Nothing to claim until the member said it connects.
    expect(outstanding(actions)).toBe(0)
    answer()
    await vi.waitFor(() => expect(outstanding(actions)).toBe(1))
    // The member was told the id the action then got.
    expect(actions.listOutstanding('exec-b').map((row) => row.actionId)).toEqual(named)
    void pending.catch(() => {})
  })

  it('fails the call at once, naming the member, when it does not take the call', async () => {
    const { actions, request } = channelTo({ wake: () => Promise.reject(new Error('not granted: browser')) })
    await expect(request()).rejects.toMatchObject({ code: 'unavailable', message: 'node-b did not connect: not granted: browser' })
    expect(outstanding(actions)).toBe(0)
  })

  it('is not asked when its consumer is connected', async () => {
    const { actions, request } = channelTo({})
    void request().catch(() => {})
    expect(outstanding(actions)).toBe(1)
  })

  it('is addressed by its bound session while it is paired, else by its member session with a way to ask', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mesh-target-'))
    const other = mkdtempSync(join(tmpdir(), 'mesh-target-b-'))
    dirs.push(home, other)
    createMesh(home, { name: 'host' })
    const member = loadOrCreateIdentity(other)
    addMeshMember(home, { key: member.publicKeyFingerprint, publicKey: Buffer.from(rawPublicKeyFromPem(member.publicKeyPem)).toString('hex'), environmentId: member.environmentId, name: 'desktop', kind: 'desktop' })
    const hold = { suspended: false, paused: false }
    const wake = vi.fn(async () => {})
    let connected = false
    const resolve = (ask = true) => resolveMeshTarget({
      nodeHome: home,
      selfKey: loadOrCreateIdentity(home).publicKeyFingerprint,
      member: member.environmentId,
      auth: { meshSessionHold: () => hold, upsertMeshSession: () => ({ clientSessionId: 'mesh-session' }) },
      connected: () => connected,
      ...(ask ? { wake } : {}),
    })

    const away = resolve()
    expect(away).toMatchObject({ clientSessionId: 'mesh-session', fingerprint: member.publicKeyFingerprint, tag: member.publicKeyFingerprint.slice(0, 16) })
    await away!.wake!('browser', 'action-1')
    expect(wake).toHaveBeenCalledWith({ key: member.publicKeyFingerprint, environmentId: member.environmentId }, 'browser', { connected: false, actionId: 'action-1' })
    // A host with no link of its own to members cannot ask.
    await expect(resolve(false)!.wake!('browser', 'action-2')).rejects.toThrow('cannot ask a member that is not connected')

    connected = true
    expect(resolve()!.wake).toBeUndefined()
    connected = false
    bindMeshClient(home, 'paired-session', member.publicKeyFingerprint)
    expect(resolve()).toMatchObject({ clientSessionId: 'paired-session' })
    expect(resolve()!.wake).toBeUndefined()

    hold.suspended = true
    expect(resolve()).toBeNull()
    hold.suspended = false
    expect(resolveMeshTarget({ nodeHome: home, selfKey: 'self', member: 'env-elsewhere', auth: { meshSessionHold: () => null, upsertMeshSession: () => ({ clientSessionId: 'x' }) }, connected: () => false })).toBeNull()
  })
})

describe('a member that connected because it was asked', () => {
  it('is served by the session host\'s own dispatch with no grant from it: poll, claim, renew, confirm, write its file, respond', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dial-back-'))
    dirs.push(root)
    const zone = new ArtifactZoneService(join(root, 'sync'))
    const peers = createMemoryPeerArtifacts()
    const actions = store()
    const asked: string[] = []
    const channel = new HostActionChannel({
      store: actions,
      session: () => ({ controllerClientSessionId: 'desktop', hostActionCapabilityVersion: 1, hostActionToolGroups: ['browser'], closed: false, streaming: true }),
      consumerLive: () => false,
      peers,
      raiseSessionInteraction: async () => ({ approved: true }),
      meshTargets: {
        sessionHostId: 'host-a',
        resolve: () => ({
          clientSessionId: 'mesh-session', providerDirectory: 'download/node-b', tag: 'node-b', fingerprint: 'node-b',
          wake: async (capability) => { asked.push(capability) },
        }),
        members: () => [{ id: 'node-b', offers: ['browser'], grantsCaller: ['browser'] }],
      },
    })
    channels.push(channel)
    // The provider as the session host sees it once it dialed back: a member on a mesh channel that this host grants nothing.
    const ctx = {
      client: { clientSessionId: 'mesh-session', scopes: ['session:read', 'session:operate', 'environment:read'], mesh: true, meshFingerprint: 'node-b', devicePublicKeyFingerprint: 'fp', devicePublicKeyPem: 'pem' },
      identity: { environmentId: 'host-a', label: 'node', publicKeyFingerprint: 'fp' },
      hooks: { experimentalMeshEnabled: () => true },
      capabilities: {},
      startedAt: 0,
      idempotencyKey: 'key',
      idempotency: { payloadHash: () => 'hash', runExclusive: (_client: string, _method: string, _key: string, _hash: string, run: () => Promise<unknown>) => run() },
      artifacts: zone,
      projects: {},
      leases: { assertValid() { throw new Error('a provider holds no lease') } },
      mesh: { grantsFor: () => [], peers },
      sessions: {
        get: () => ({ controllerClientSessionId: 'desktop', harnessId: 'claude' }),
        pollHostActions: (input: Parameters<HostActionChannel['poll']>[0]) => channel.poll(input),
        claimHostAction: (input: Parameters<HostActionChannel['claim']>[0]) => channel.claim(input),
        renewHostActionClaim: (input: Parameters<HostActionChannel['renew']>[0]) => channel.renew(input),
        respondHostAction: (input: Parameters<HostActionChannel['respond']>[0]) => channel.respond(input),
        raiseHostActionConfirmation: (input: Parameters<HostActionChannel['raiseConfirmation']>[0]) => channel.raiseConfirmation(input),
      },
    } as unknown as RpcContext
    const call = async (method: string, payload: unknown) => {
      const reply = await dispatchRpc(method, payload, ctx)
      expect(reply.error, `${method}: ${reply.error?.message}`).toBeUndefined()
      return reply.result as Record<string, unknown>
    }

    const pending = channel.request({ sessionId: 's1', toolName: 'browser_snapshot', toolGroup: 'browser', args: { environmentId: 'node-b' } })
    await vi.waitFor(() => expect(actions.listOutstanding('mesh-session')).toHaveLength(1))
    expect(asked).toEqual(['browser'])

    const polled = await call('session.hostActionsPoll', { waitMs: 0, limit: 10 }) as { outstanding: Array<{ actionId: string; version: number }> }
    const [action] = polled.outstanding
    const claim = await call('session.claimHostAction', { actionId: action!.actionId, expectedVersion: action!.version }) as { claimToken: string; toolName: string; meshGrants: unknown }
    expect(claim).toMatchObject({ toolName: 'browser_snapshot', meshGrants: [{ capability: 'browser' }] })
    await call('session.renewHostActionClaim', { actionId: action!.actionId, claimToken: claim.claimToken })
    expect(await call('invocation.raiseInteraction', { actionId: action!.actionId, question: 'Open the page?' })).toEqual({ approved: true })
    const body = Buffer.from('png')
    await call(ARTIFACT_RPC_METHODS.put, {
      sessionId: 's1', relativePath: 'browser/node-b/shot.png', transferId: 't1', offset: 0, total: body.length, sha256: sha(body), chunk: body.toString('base64'), final: true,
    })
    await call('session.respondHostAction', { actionId: action!.actionId, claimToken: claim.claimToken, outcome: 'succeeded', result: { ok: true } })
    await expect(pending).resolves.toMatchObject({ state: 'succeeded', result: { ok: true } })
    await call('environment.health', {})

    // It reaches nothing else of the host: no session call, and no file outside its own directory.
    expect((await dispatchRpc('session.list', {}, ctx)).error).toMatchObject({ code: 'forbidden' })
    const outside = await dispatchRpc(ARTIFACT_RPC_METHODS.put, {
      sessionId: 's1', relativePath: 'browser/shot.png', transferId: 't2', offset: 0, total: body.length, sha256: sha(body), chunk: body.toString('base64'), final: true,
    }, ctx)
    expect(outside.error).toMatchObject({ code: 'forbidden', message: 'outside provider directory' })
  })
})

describe('invocation.wake', () => {
  const wake = (overrides: { capability?: string; client?: Record<string, unknown>; grants?: Array<{ capability: string; scope?: Record<string, unknown> }>; connect?: (input: unknown) => unknown; cancel?: (input: unknown) => number; body?: Record<string, unknown>; reported?: string[] } = {}) => dispatchRpc('invocation.wake', { capability: overrides.capability ?? 'browser', ...overrides.body }, {
    ...(overrides.reported ? { reportedChain: overrides.reported } : {}),
    client: { clientSessionId: 'exec-b', scopes: ['session:operate'], meshFingerprint: 'node-b', devicePublicKeyFingerprint: 'fp', devicePublicKeyPem: 'pem', ...overrides.client },
    identity: { environmentId: 'env', label: 'node', publicKeyFingerprint: 'fp' },
    hooks: { experimentalMeshEnabled: () => true, ...('connect' in overrides ? { connectInvocation: overrides.connect } : {}), ...(overrides.cancel ? { cancelInvocations: overrides.cancel } : {}) },
    mesh: {
      grantsFor: () => overrides.grants ?? [{ capability: 'browser' }],
      roster: () => ({ members: [{ key: 'fp', kind: 'desktop' }, { key: 'node-b', kind: 'node' }, { key: 'node-c', kind: 'node' }, { key: 'host-m', kind: 'desktop' }, { key: 'phone-p', kind: 'phone' }] }),
    },
    capabilities: {},
    startedAt: 0,
  } as unknown as RpcContext)

  it('connects to the member that asked, and to no caller that is not one', async () => {
    const connect = vi.fn()
    expect((await wake({ connect })).result).toEqual({ connected: true, capability: 'browser' })
    expect(connect).toHaveBeenCalledWith({ capability: 'browser', host: 'node-b', connect: true })
    // A paired client that bound no member key names no session host to connect to.
    expect((await wake({ connect, client: { meshFingerprint: undefined } })).error).toMatchObject({ code: 'failed_precondition' })
    // The grant is checked for a paired member as for one on a mesh channel.
    expect((await wake({ connect, grants: [] })).error).toMatchObject({ code: 'forbidden' })
    expect((await wake({ connect, capability: 'device', grants: [{ capability: 'device', scope: { deviceKind: 'phone' } }] })).error).toMatchObject({ code: 'forbidden' })
    // An `agent` grant narrowed to some harnesses still covers the terminal tools, so the member connects for it.
    expect((await wake({ connect, capability: 'agent', grants: [{ capability: 'agent', scope: { harness: 'codex' } }] })).result).toEqual({ connected: true, capability: 'agent' })
    expect(connect).toHaveBeenCalledTimes(2)
  })

  it('takes a call another member sends on as a request for one action of the member that asked first', async () => {
    const connect = vi.fn()
    const sent = { reported: ['host-m'], body: { actionId: 'action-1' } }
    expect((await wake({ connect, ...sent })).result).toEqual({ connected: true, capability: 'browser' })
    expect(connect).toHaveBeenLastCalledWith({ capability: 'browser', host: 'host-m', connect: true, named: { actionId: 'action-1', via: 'node-b', reported: ['host-m'] } })
    // Through more members, the first of them is still the session host.
    await wake({ connect, reported: ['host-m', 'node-c'], body: { actionId: 'action-2', connect: false } })
    expect(connect).toHaveBeenLastCalledWith({ capability: 'browser', host: 'host-m', connect: false, named: { actionId: 'action-2', via: 'node-b', reported: ['host-m', 'node-c'] } })
    // It is decided by what this device grants the member that calls it, whoever that member says asked.
    expect((await wake({ connect, ...sent, grants: [] })).error).toMatchObject({ code: 'forbidden' })
    // Sent on, it names an action; and a chain too long to say who asked first names no host.
    expect((await wake({ connect, reported: ['host-m'] })).error).toMatchObject({ code: 'invalid_argument' })
    expect((await wake({ connect, reported: ['host-m'], body: { actionId: 'not an id' } })).error).toMatchObject({ code: 'invalid_argument' })
    expect((await wake({ connect, reported: Array.from({ length: 16 }, (_, index) => `member-${index}`), body: { actionId: 'action-3' } })).error).toMatchObject({ code: 'unavailable' })
    // The member it names is one of this mesh that can host a session, and not this device.
    for (const named of ['host-gone', 'phone-p', 'fp']) {
      expect((await wake({ connect, reported: [named], body: { actionId: 'action-3' } })).error).toMatchObject({ code: 'invalid_argument', message: 'the session host is no member of this mesh that hosts sessions' })
    }
    expect(connect).toHaveBeenCalledTimes(2)
    // A member that asks for itself is its own session host, with or without an action id.
    await wake({ connect, body: { actionId: 'action-4' } })
    expect(connect).toHaveBeenLastCalledWith({ capability: 'browser', host: 'node-b', connect: true })
  })

  it('lets a member take back what it asked for, and connects to nobody for that', async () => {
    const connect = vi.fn()
    const cancel = vi.fn(() => 2)
    expect((await wake({ connect, cancel, body: { cancel: 'Host-M' } })).result).toEqual({ cancelled: 2 })
    expect(cancel).toHaveBeenCalledWith({ via: 'node-b', through: 'host-m', route: [] })
    // Only a member this device grants the capability, as for the request itself; a device that keeps nothing drops nothing.
    expect((await wake({ connect, cancel, grants: [], body: { cancel: 'host-m' } })).error).toMatchObject({ code: 'forbidden' })
    expect((await wake({ connect, body: { cancel: 'host-m' } })).result).toEqual({ cancelled: 0 })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(connect).not.toHaveBeenCalled()
  })

  it('runs a tool for a session host on its own grant, else only the action a member it grants the capability asked for', () => {
    const named = { capability: 'browser', via: 'between', reported: ['host'] }
    const granted = (grants: Record<string, Array<{ capability: string; scope?: Record<string, unknown> }>>) => (member: string) => grants[member] ?? []
    const run = (tool: string, input: { own?: Array<{ capability: string }>; named?: typeof named | null; between?: Array<{ capability: string; scope?: Record<string, unknown> }> }) =>
      runMemberTool({ tool, grants: input.own ?? [], named: input.named === undefined ? named : input.named, grantsOf: granted({ between: input.between ?? [{ capability: 'browser' }] }) })
    expect(run('browser_snapshot', { own: [{ capability: 'browser' }] })).toEqual({ ok: true, capability: 'browser', via: null })
    expect(run('browser_snapshot', {})).toEqual({ ok: true, capability: 'browser', via: 'between' })
    // No member asked for this action.
    expect(run('browser_snapshot', { named: null })).toEqual({ ok: false, message: 'not granted: browser' })
    // The member that asked is granted the capability no longer, or only part of it.
    expect(run('browser_snapshot', { between: [] }).ok).toBe(false)
    expect(run('device_list', { named: { ...named, capability: 'device' }, between: [{ capability: 'device', scope: { deviceKind: 'phone' } }] }).ok).toBe(false)
    // A member granted `agent` narrowed to some harnesses asked for a terminal tool, and for no other tool of `agent`.
    const byHarness = { named: { ...named, capability: 'agent' }, between: [{ capability: 'agent', scope: { harness: 'codex' } }] }
    expect(run('terminal_tabs', byHarness)).toEqual({ ok: true, capability: 'agent', via: 'between' })
    expect(run('miniapp_call', byHarness).ok).toBe(false)
    expect(run('files_read', byHarness).ok).toBe(false)
    // An action asked for one capability runs no tool of another, whatever that member is granted.
    expect(run('computer_click', { between: [{ capability: '*' }] })).toEqual({ ok: false, message: 'not granted: computer' })
    expect(run('browser_snapshot', { between: [{ capability: '*' }] }).ok).toBe(true)
  })

  it('keeps an action a member asked for a short time to be claimed, and then for the one action it was claimed as', () => {
    let now = 1_000
    const kept = new NamedInvocations({ unclaimedMs: 30_000, runningMs: 600_000, perHost: 2, now: () => now })
    const asked = { capability: 'browser', via: 'Between', reported: ['host-m'] }
    const snapshot = invocationDigest({ sessionId: 's1', toolName: 'browser_snapshot', args: { environmentId: 'env-s' } })
    const other = invocationDigest({ sessionId: 's1', toolName: 'browser_snapshot', args: { environmentId: 'env-s', url: 'https://example.com' } })
    expect(other).not.toBe(snapshot)

    // Claimed in time, by the session host it was asked for and no other.
    kept.name('Host-M', 'action-1', asked)
    now += 29_000
    expect(kept.claim('host-x', 'action-1', snapshot)).toBeNull()
    expect(kept.claim('host-m', 'action-2', snapshot)).toBeNull()
    expect(kept.claim('host-m', 'action-1', snapshot)).toEqual({ capability: 'browser', via: 'between', reported: ['host-m'] })
    // Claimed, it outlives the time it had to be claimed in, as that action only: the same id with other arguments is another action.
    now += 60_000
    expect(kept.claim('host-m', 'action-1', snapshot)).not.toBeNull()
    expect(kept.claim('host-m', 'action-1', other)).toBeNull()
    // Asked for again while it runs, it stays what it was claimed as.
    kept.name('host-m', 'action-1', asked)
    expect(kept.claim('host-m', 'action-1', other)).toBeNull()
    // Its run ended, however it ended: the id is asked for again before anything runs under it, same arguments or not.
    kept.forget('host-m', 'action-1')
    expect(kept.claim('host-m', 'action-1', snapshot)).toBeNull()
    expect(kept.claim('host-m', 'action-1', other)).toBeNull()

    // Not claimed in time, it is gone.
    kept.name('host-m', 'action-3', asked)
    now += 30_000
    expect(kept.claim('host-m', 'action-3', snapshot)).toBeNull()
  })

  it('keeps one member\'s requests for one session host up to a limit, and lets that member take back what no run claimed', () => {
    const kept = new NamedInvocations({ perHost: 2 })
    const digest = invocationDigest({ toolName: 'browser_snapshot' })
    const held = (host: string, ids: string[]) => ids.map((id) => kept.claim(host, id, digest) !== null)
    // More than the limit pushes out that member's oldest for that host, and nobody else's.
    kept.name('host-n', 'n1', { capability: 'browser', via: 'between' })
    kept.name('host-m', 'other', { capability: 'browser', via: 'elsewhere' })
    for (const id of ['a', 'b', 'c']) kept.name('host-m', id, { capability: 'browser', via: 'between' })
    expect(held('host-m', ['a', 'b', 'c', 'other'])).toEqual([false, true, true, true])
    expect(held('host-n', ['n1'])).toEqual([true])

    // A member takes back what it asked for, for the member a call came through; what a run claimed stays.
    const fresh = new NamedInvocations()
    fresh.name('host-m', 'm1', { capability: 'browser', via: 'between', reported: ['host-m'] })
    fresh.name('host-m', 'm2', { capability: 'browser', via: 'between', reported: ['host-m'] })
    fresh.name('host-n', 'n1', { capability: 'browser', via: 'between', reported: ['host-n', 'middle'] })
    fresh.name('host-m', 'e1', { capability: 'browser', via: 'elsewhere', reported: ['host-m'] })
    expect(fresh.claim('host-m', 'm2', digest)).not.toBeNull()
    expect(fresh.drop('elsewhere', 'host-n')).toBe(0)
    expect(fresh.drop('Between', 'Host-M')).toBe(1)
    expect(fresh.claim('host-m', 'm1', digest)).toBeNull()
    expect(fresh.claim('host-m', 'm2', digest)).not.toBeNull()
    expect(fresh.claim('host-m', 'e1', digest)).not.toBeNull()
    // By a member its reported chain names, and by itself for everything it asked.
    expect(fresh.drop('between', 'middle')).toBe(1)
    fresh.name('host-n', 'n2', { capability: 'browser', via: 'between' })
    expect(fresh.drop('between', 'between')).toBe(1)

    // Sent on for another member, it reaches only what was asked through the members it came through.
    const routed = new NamedInvocations()
    const ask = (id: string, reported: string[]) => routed.name(reported[0]!, id, { capability: 'browser', via: 'between', reported })
    ask('m1', ['host-m'])
    ask('n1', ['host-n'])
    ask('p1', ['host-p', 'middle'])
    ask('q1', ['host-q', 'other'])
    // One session host takes back nothing of another, by its name or by the member they both ask through.
    expect(routed.drop('between', 'host-m', ['host-n'])).toBe(0)
    expect(routed.drop('between', 'between', ['Host-N'])).toBe(1)
    expect(routed.claim('host-n', 'n1', digest)).toBeNull()
    // A member in between takes back for a host that asked through it, and for none that asked another way.
    expect(routed.drop('between', 'host-q', ['middle'])).toBe(0)
    expect(routed.drop('between', 'host-p', ['host-p'])).toBe(0)
    expect(routed.drop('between', 'host-p', ['middle'])).toBe(1)
    expect(['m1', 'q1'].map((id, at) => routed.claim(['host-m', 'host-q'][at]!, id, digest) !== null)).toEqual([true, true])
  })

  it('answers unavailable where nothing runs tools for other members, or the session host cannot be reached', async () => {
    expect((await wake()).error).toMatchObject({ code: 'unavailable', message: 'this device runs no tools for other members' })
    const unreachable = await wake({ connect: () => Promise.reject(new Error('the member names no way to reach it')) })
    expect(unreachable.error).toMatchObject({ code: 'unavailable', message: 'the member names no way to reach it' })
  })

  it('takes a grant narrowed to part of a capability as no grant for a tool that part limits', () => {
    const narrowed = [{ capability: 'device', scope: { deviceKind: 'phone' } }, { capability: 'agent', scope: { harness: 'codex' } }]
    expect(runTargetedTool({ tool: 'device_list', grants: narrowed })).toEqual({ ok: false, message: 'not granted: device' })
    expect(acceptInvocationWake({ capability: 'device', grants: narrowed })).toEqual({ connect: false, reason: 'not_granted' })
    // A terminal belongs to no harness: an `agent` grant narrowed to some harnesses covers the terminal tools.
    expect(runTargetedTool({ tool: 'terminal_tabs', grants: narrowed })).toEqual({ ok: true, capability: 'agent' })
    expect(runTargetedTool({ tool: 'terminal_act', grants: [{ capability: '*', scope: { harness: 'codex' } }] })).toEqual({ ok: true, capability: 'agent' })
    expect(acceptInvocationWake({ capability: 'agent', grants: narrowed })).toEqual({ connect: true })
    // That request names no tool, so a member sends it on for another member over a whole step only.
    expect(sendsInvocationWakeOn({ capability: 'agent', grants: narrowed })).toBe(false)
    expect(sendsInvocationWakeOn({ capability: 'device', grants: narrowed })).toBe(false)
    expect(sendsInvocationWakeOn({ capability: 'agent', grants: [...narrowed, { capability: 'agent' }] })).toBe(true)
    // Other tools of the capability stay refused under it.
    for (const tool of ['files_read', 'files_write', 'miniapp_call', 'session_rename']) {
      expect(runTargetedTool({ tool, grants: narrowed })).toEqual({ ok: false, message: 'not granted: agent' })
    }
    // Another grant of the whole capability covers it.
    expect(runTargetedTool({ tool: 'device_list', grants: [...narrowed, { capability: 'device' }] })).toEqual({ ok: true, capability: 'device' })
    expect(runTargetedTool({ tool: 'device_list', grants: [...narrowed, { capability: '*' }] })).toEqual({ ok: true, capability: 'device' })
    expect(acceptInvocationWake({ capability: 'access', grants: [{ capability: '*' }] })).toEqual({ connect: false, reason: 'not_granted' })
  })

  it('takes a grant whose scope it cannot enforce as no grant', () => {
    const unknown = [{ capability: 'browser', scope: { profile: 'work' } }]
    expect(runTargetedTool({ tool: 'browser_snapshot', grants: unknown })).toEqual({ ok: false, message: 'not granted: browser' })
    expect(acceptInvocationWake({ capability: 'browser', grants: unknown })).toEqual({ connect: false, reason: 'not_granted' })
    expect(runTargetedTool({ tool: 'browser_snapshot', grants: [...unknown, { capability: 'browser' }] }).ok).toBe(true)
  })
})

