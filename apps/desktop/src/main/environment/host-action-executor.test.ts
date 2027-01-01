/**
 * Production Host Action executor + consumer smoke with real executeSuperoneMcpTool path.
 * Browser layer is mocked — proves sessionId flows into the tool surface without inventing
 * a desktop SessionManager entry.
 *
 * session_rename, session_tag, and session_cleanup are routed to EnvironmentHost (node RPC) instead of the desktop archive.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ArtifactPutRequest } from '@superone/shared/environment'

const zoneState = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => zoneState.userData } }))
vi.mock('../db/database', async () => (await import('../../test/fixtures/delivery-db')).deliveryDatabase())

const browser = vi.hoisted(() => ({
  executeBrowserTool: vi.fn(async (sessionId: string, toolName: string, args: unknown) => ({
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ sessionId, toolName, args }),
      },
    ],
  })),
  isBrowserToolName: (name: string) => name.startsWith('browser_'),
  getBrowserToolDescriptors: () => [],
  clearBrowserToolHandlers: vi.fn(),
}))

/** What a node with a sync zone looks like from the executor: a zone, artifact RPCs, a transfer service. */
const node = vi.hoisted(() => {
  const refusal = { current: null as { code: string; message: string } | null }
  const files = new Map<string, Buffer>()
  const parts = new Map<string, Buffer[]>()
  let wakes = 0
  return {
    files,
    parts,
    wakes: () => wakes,
    wake: () => { wakes++ },
    zone: null as { syncRoot: string; os: 'linux' } | null,
    /** What the node answers a put with instead of taking it. */
    refusal,
    put: async (_c: string, req: ArtifactPutRequest) => {
      if (refusal.current) throw Object.assign(new Error(refusal.current.message), { code: refusal.current.code })
      const chunks = parts.get(req.transferId) ?? []
      chunks.push(Buffer.from(req.chunk, 'base64'))
      parts.set(req.transferId, chunks)
      const written = chunks.reduce((n, c) => n + c.length, 0)
      if (!req.final) return { ok: true as const, bytesWritten: written }
      const whole = Buffer.concat(chunks)
      if (createHash('sha256').update(whole).digest('hex') !== req.sha256) throw new Error('sha mismatch')
      files.set(req.relativePath, whole)
      return { ok: true as const, bytesWritten: written, mtimeMs: 1_700_000_000_000 }
    },
  }
})

const envHost = vi.hoisted(() => ({
  environmentIdOf: (connectionId: string) => (connectionId === 'conn-1' || connectionId === 'member:env-1' || connectionId === 'mesh-node' ? 'env-1' : null),
  meshMemberLink: vi.fn(),
  claimMemberInvocation: vi.fn((_host: string, _actionId: string, _digest: string) => null as { capability: string; via: string; reported: string[] } | null),
  forgetMemberInvocation: vi.fn(),
  renameSession: vi.fn(async (_connectionId: string, _sessionId: string, title: string) => ({
    title,
  })),
  setSessionTags: vi.fn(async (_connectionId: string, _sessionId: string, _op: { set?: unknown }) => ({
    tags: [] as string[],
  })),
  cleanupSession: vi.fn(async () => ({ status: 'ok', action: 'settle', affected: [] as unknown[] })),
  renewHostActionClaim: vi.fn(async () => Date.now() + 60_000),
  getSyncZone: () => node.zone,
  artifactPut: (c: string, req: ArtifactPutRequest) => node.put(c, req),
  artifactGet: async (_c: string, req: { relativePath: string; offset: number; maxBytes: number }) => {
    const f = node.files.get(req.relativePath)!
    const slice = f.subarray(req.offset, req.offset + req.maxBytes)
    return { chunk: slice.toString('base64'), total: f.length, mtimeMs: 1_700_000_000_000, eof: req.offset + slice.length >= f.length }
  },
  artifactStat: async (_c: string, _s: string, relativePath: string) => {
    const f = node.files.get(relativePath)
    return f ? { exists: true, size: f.length, mtimeMs: 1_700_000_000_000 } : { exists: false, size: 0, mtimeMs: 0 }
  },
  artifactTransfers: {
    throughputBytesPerMs: () => 1024,
    recordThroughput: () => {},
    wake: () => node.wake(),
  },
}))

/** Registered refs the fake tool surface hands back with its result. */
const registry = vi.hoisted(() => ({ artifacts: [] as { path: string; producer: 'browser'; final: boolean; deliveryId?: string }[] }))

const mcpSurface = vi.hoisted(() => ({
  executeSuperoneMcpTool: vi.fn(async (sessionId: string, toolName: string, args: unknown) => {
    if (toolName.startsWith('browser_')) {
      return browser.executeBrowserTool(sessionId, toolName, args)
    }
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ status: 'ok', tags: ['oauth'] }) }],
    }
  }),
  executeSuperoneMcpToolCollecting: async (sessionId: string, toolName: string, args: unknown) => ({
    result: await mcpSurface.executeSuperoneMcpTool(sessionId, toolName, args),
    artifacts: registry.artifacts.splice(0),
    held: new Map(),
  }),
}))

const renameTags = vi.hoisted(() => ({
  applyRenameTags: vi.fn(() => ['oauth'] as string[] | { error: string }),
}))

vi.mock('../mcp/browser-mcp-tools', () => browser)
vi.mock('../computer-use/tools', () => ({
  executeComputerUseTool: vi.fn(),
  getComputerUseToolDescriptors: () => [],
  isComputerUseEnabled: () => false,
  isComputerUseToolName: () => false,
}))
const routedTerminal = vi.hoisted(() => ({
  ROUTED_TERMINAL_DEADLINE_MS: 150_000,
  runRoutedTerminalTool: vi.fn(async () => ({ content: [{ type: 'text', text: '{"status":"ok"}' }] })),
}))
vi.mock('@superone/runtime/terminal/routed', () => routedTerminal)
const recentFolders = vi.hoisted(() => ({ getRecentFolders: vi.fn((): Array<{ id: string; path: string; name: string; lastOpened: string }> => []) }))
vi.mock('../recent-folders', () => recentFolders)
vi.mock('../mcp/superone-mcp-server', () => ({
  getTerminalToolDeps: () => ({ manager: { routed: true } }),
  dispatchAppToolCall: vi.fn(),
  getAppToolDefs: () => new Map(),
  getSessionHost: () => nodeCollab.sessionHost,
  getAppSettingsApplier: () => () => {},
  notifyDevAppReady: vi.fn(),
}))
vi.mock('../mcp/superone-mcp-builtins', () => ({
  BUILT_IN_SUPERONE_TOOL_DEFS: [],
  BUILT_IN_SUPERONE_TOOL_NAMES: [],
  executeBuiltInSuperoneTool: vi.fn(),
}))
vi.mock('../app-settings-service', () => ({
  readAppSettings: () => ({}),
}))
vi.mock('./environment-host', () => ({
  getEnvironmentHost: () => envHost,
}))
vi.mock('../mcp/superone-mcp-tool-surface', () => mcpSurface)
vi.mock('../mcp/session-tag-tools', () => renameTags)
const collab = vi.hoisted(() => ({
  runRemoteChildMailboxTool: vi.fn(async (..._args: unknown[]) => ({
    reply: { content: [{ type: 'text', text: '{"status":"sent"}' }] } as { content: Array<{ type: 'text'; text: string }>; isError?: boolean },
  } as { reply: { content: Array<{ type: 'text'; text: string }>; isError?: boolean }; onResponded?: () => void })),
}))
vi.mock('../session/session-collaboration', () => collab)
const nodeCollab = vi.hoisted(() => ({
  sessionHost: null as object | null,
  runNodeSessionCollabTool: vi.fn(async (..._args: unknown[]) => ({ content: [{ type: 'text', text: '{"status":"approved"}' }] }) as { content: Array<{ type: 'text'; text: string }>; isError?: boolean }),
}))
vi.mock('../session/collaboration-node-session', () => nodeCollab)
const botNotify = vi.hoisted(() => ({
  notifyUserFromNode: vi.fn((..._args: unknown[]) => ({ content: [{ type: 'text', text: '{"status":"ok"}' }] }) as { content: Array<{ type: 'text'; text: string }>; isError?: boolean }),
}))
vi.mock('../mcp/bot-notify-tools', () => botNotify)
const botRooms = vi.hoisted(() => ({
  roomToolFromNode: vi.fn(async (..._args: unknown[]) => ({ content: [{ type: 'text', text: '{"status":"ok"}' }] }) as { content: Array<{ type: 'text'; text: string }>; isError?: boolean }),
}))
vi.mock('../mcp/bot-room-tools', () => botRooms)
const botHomeTools = vi.hoisted(() => ({
  botHomeToolFromNode: vi.fn(async (..._args: unknown[]) => ({ content: [{ type: 'text', text: '{"entryId":"e1"}' }] }) as { content: Array<{ type: 'text'; text: string }>; isError?: boolean }),
}))
vi.mock('../mcp/bot-home-tools', () => botHomeTools)

import { desktopHostActionExecutor } from './host-action-executor'
import { remoteListObserver } from './remote-list-observer'
import type { ClaimHostActionResult, EnvironmentEventEnvelope } from '@superone/shared/environment'
import { SESSION_DURABLE_EVENT } from '@superone/shared/environment'
import { applySessionTagOp, parseSessionTagOp } from '@superone/shared/session-tags'
import { runSessionCleanup } from '@superone/runtime/session/session-cleanup'
import {
  createSimulatedTurnRunner,
  SessionRuntime,
  type LeaseGuard,
  type NodeSessionRecord,
  type SessionEventLog,
  type SessionStore,
} from '@superone/runtime/session'
import { createNodeSessionListNotices } from '../../../../cli/src/session/session-list-notices'
import { nodeSessionListRow } from '@superone/runtime/server/session-list-row'
import { resetDeliveryDatabase } from '../../test/fixtures/delivery-db'
import { _resetHoldersForTests } from './delivery-holders'
import { sealZoneFile } from './zone-delivery'
import { findDeliveryByPath } from '../db/db-session-deliveries'
import { noteAcpTaskLifecycle, PARENT_CALL_WAIT_MS, _resetMainThreadSessionGuardForTests } from '../mcp/main-thread-session-guard'

function nodeRuntime() {
  const rows = new Map<string, NodeSessionRecord>()
  const appended: Array<{ sessionId: string; eventType: string; payload: unknown }> = []
  const store: SessionStore = {
    loadAll: () => [...rows.values()],
    save: (session) => {
      rows.set(session.sessionId, { ...session, transcript: session.transcript.map((block) => ({ ...block })), tags: [...(session.tags ?? [])] })
    },
    delete: (id) => { rows.delete(id) },
  }
  const events: SessionEventLog = {
    epoch: 'test',
    headSequence: () => '0',
    listAfter: () => [],
    streamingAfter: () => [],
    streaming: () => [],
    onAppend: () => () => {},
    appendSession: (input) => {
      appended.push({ sessionId: input.sessionId, eventType: input.eventType, payload: input.payload })
      return appended.length
    },
  }
  const leases: LeaseGuard = { assertValid: () => {} }
  const runtime = new SessionRuntime(store, events, leases, 'env-1', createSimulatedTurnRunner({ delayMs: 0 }), {
    runtimeReaperIntervalMs: 0,
  })
  return { runtime, rows, appended }
}

/** Stand in for the node RPC client: session.setTags / session.rename on the owning runtime. */
function bindNodeRpc(runtime: SessionRuntime) {
  envHost.setSessionTags.mockImplementation(async (_connectionId: string, sessionId: string, op: { add?: unknown; remove?: unknown; set?: unknown }) => {
    const parsed = parseSessionTagOp(op)
    if ('error' in parsed) throw Object.assign(new Error(parsed.error), { code: 'invalid_argument' })
    const session = runtime.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    const next = applySessionTagOp(session.tags ?? [], parsed)
    if ('error' in next) throw Object.assign(new Error(next.error), { code: 'failed_precondition' })
    return runtime.setTags(sessionId, next)
  })
  envHost.renameSession.mockImplementation(async (_connectionId: string, sessionId: string, title: string, source?: 'user' | 'agent') => (
    runtime.rename(sessionId, title, source ?? 'user')
  ))
  envHost.cleanupSession.mockImplementation(async (_connectionId: string, input: {
    action: unknown
    sessionIds: unknown
    sourceSessionId: string
    includePinned?: boolean
    maxDelete?: unknown
  }) => runSessionCleanup(runtime, input))
}

function listFramesFor(runtime: SessionRuntime, appended: Array<{ sessionId: string; eventType: string; payload: unknown }>) {
  const notices = createNodeSessionListNotices({
    environmentId: 'env-1',
    listSessions: () => [...runtime.list()],
    getSession: (sessionId) => runtime.get(sessionId),
    listRow: (session) => nodeSessionListRow(session, runtime.messageCount(session.sessionId)),
    projectPath: (projectId) => (projectId === 'p1' ? '/work/app' : null),
  })
  const frames: Array<{ events: Array<{ type: string; projectPath?: string }> }> = []
  notices.topicNotices.open({
    topics: [{ kind: 'sessionList', environmentId: 'env-1' }],
    cursors: {},
    snapshot: () => ({ sessions: [] }),
    push: (frame) => frames.push(frame as { events: Array<{ type: string; projectPath?: string }> }),
  })
  frames.length = 0
  for (const event of appended) {
    const envelope: EnvironmentEventEnvelope = {
      eventId: event.eventType,
      sequence: '1',
      timestamp: 1,
      aggregateType: 'session',
      aggregateId: event.sessionId,
      eventType: event.eventType,
      eventVersion: 1,
      payload: event.payload as EnvironmentEventEnvelope['payload'],
      environmentId: 'env-1',
    }
    notices.onSessionEvent(envelope)
  }
  return frames
}

function claimed(partial: Partial<ClaimHostActionResult> & Pick<ClaimHostActionResult, 'toolName' | 'sessionId'>): ClaimHostActionResult {
  return {
    actionId: 'a1',
    version: 2,
    claimToken: 'tok',
    claimExpiresAt: Date.now() + 60_000,
    toolGroup: 'session',
    args: {},
    replayPolicy: 'safe',
    turnId: null,
    ...partial,
  }
}

/** This desktop in a mesh whose roster holds the member behind `conn-1` and `member:env-1`, granting it these capabilities. */
async function inMeshWith(grants: Array<{ capability: string; scope?: Record<string, unknown> }>, homes: string[]) {
  const { addMeshMember, createMesh, meshRpcPort } = await import('@superone/runtime/mesh')
  const { generateEd25519KeyPair } = await import('@superone/runtime/crypto/crypto-util')
  const { setActiveMeshDomain } = await import('../node-host/mesh-domain-ref')
  const home = mkdtempSync(join(tmpdir(), 'superone-executor-mesh-'))
  homes.push(home)
  createMesh(home, { name: 'desktop', kind: 'desktop' })
  const node = generateEd25519KeyPair()
  addMeshMember(home, { key: node.fingerprint, publicKey: node.publicKeyRaw.toString('hex'), environmentId: 'env-1', name: 'node', kind: 'node' })
  if (grants.length > 0) meshRpcPort(home).setGrants({ memberFingerprint: node.fingerprint, grants })
  setActiveMeshDomain({ nodeHome: home, memberFingerprint: 'self', experimentalMeshEnabled: () => true, inMesh: () => true })
}

describe('a tool run for another member', () => {
  const homes: string[] = []
  afterEach(async () => {
    const { setActiveMeshDomain } = await import('../node-host/mesh-domain-ref')
    setActiveMeshDomain(null)
    browser.executeBrowserTool.mockClear()
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
  })
  const run = (toolName: string, connectionId: string, meshGrants?: ClaimHostActionResult['meshGrants']) => desktopHostActionExecutor(
    claimed({ toolName, toolGroup: toolName.split('_')[0]!, sessionId: 'node-session', ...(meshGrants ? { meshGrants } : {}) }),
    new AbortController().signal,
    connectionId,
  )
  const refusal = (message: string) => ({ outcome: 'failed', error: { code: 'forbidden', message } })

  it('runs a granted browser tool and refuses an ungranted computer tool', async () => {
    await inMeshWith([{ capability: 'browser' }], homes)
    expect((await run('browser_snapshot', 'conn-1', [{ capability: 'browser' }])).outcome).toBe('succeeded')
    expect(browser.executeBrowserTool).toHaveBeenCalled()
    browser.executeBrowserTool.mockClear()
    expect(await run('computer_click', 'conn-1', [{ capability: 'browser' }])).toEqual(refusal('not granted: computer'))
    // What the session host says this desktop grants does not stand in for what it does grant.
    expect(await run('computer_click', 'conn-1', [{ capability: 'computer' }])).toEqual(refusal('not granted: computer'))
    expect(browser.executeBrowserTool).not.toHaveBeenCalled()
  })

  it('refuses when this desktop cannot place the caller in its mesh', async () => {
    // In no mesh.
    expect(await run('browser_snapshot', 'conn-1', [{ capability: 'browser' }])).toEqual(refusal('this device takes no calls from mesh members'))
    // In a mesh, on a connection to an environment that is no member of it.
    await inMeshWith([{ capability: 'browser' }], homes)
    expect(await run('browser_snapshot', 'conn-2', [{ capability: 'browser' }])).toEqual(refusal('the caller is no member of this mesh'))
    expect(browser.executeBrowserTool).not.toHaveBeenCalled()
  })

  it('runs for a session host it grants nothing the action a member it grants the capability asked for, once', async () => {
    await inMeshWith([], homes)
    const { addMeshMember, meshRpcPort } = await import('@superone/runtime/mesh')
    const { generateEd25519KeyPair } = await import('@superone/runtime/crypto/crypto-util')
    const between = generateEd25519KeyPair()
    addMeshMember(homes.at(-1)!, { key: between.fingerprint, publicKey: between.publicKeyRaw.toString('hex'), environmentId: 'env-between', name: 'between', kind: 'node' })
    meshRpcPort(homes.at(-1)!).setGrants({ memberFingerprint: between.fingerprint, grants: [{ capability: 'browser' }] })
    try {
      // Nobody asked for this action: the session host itself is granted nothing.
      expect(await run('browser_snapshot', 'member:env-1')).toEqual(refusal('not granted: browser'))
      expect(browser.executeBrowserTool).not.toHaveBeenCalled()
      // The member that passes the browser on asked for it: it runs, and is then no longer kept.
      envHost.claimMemberInvocation.mockReturnValue({ capability: 'browser', via: between.fingerprint, reported: [] })
      envHost.forgetMemberInvocation.mockClear()
      expect((await run('browser_snapshot', 'member:env-1')).outcome).toBe('succeeded')
      expect(browser.executeBrowserTool).toHaveBeenCalledTimes(1)
      expect(envHost.forgetMemberInvocation).toHaveBeenCalledTimes(1)
      // Asked for the browser, it runs no computer tool; a run that is refused ends what was asked for as well.
      expect(await run('computer_snapshot', 'member:env-1')).toEqual(refusal('not granted: computer'))
      expect(envHost.forgetMemberInvocation).toHaveBeenCalledTimes(2)
      // And so does one given up before it ran.
      const gone = new AbortController()
      gone.abort()
      await desktopHostActionExecutor(claimed({ toolName: 'browser_snapshot', toolGroup: 'browser', sessionId: 'node-session' }), gone.signal, 'member:env-1')
      expect(envHost.forgetMemberInvocation).toHaveBeenCalledTimes(3)
    } finally {
      envHost.claimMemberInvocation.mockReturnValue(null)
    }
  })

  it('runs an action a member asked for as the one action it was first claimed as', async () => {
    await inMeshWith([], homes)
    const { addMeshMember, meshRpcPort } = await import('@superone/runtime/mesh')
    const { generateEd25519KeyPair } = await import('@superone/runtime/crypto/crypto-util')
    const { NamedInvocations, invocationDigest } = await import('@superone/runtime/mesh/target')
    const between = generateEd25519KeyPair()
    addMeshMember(homes.at(-1)!, { key: between.fingerprint, publicKey: between.publicKeyRaw.toString('hex'), environmentId: 'env-between', name: 'between', kind: 'node' })
    meshRpcPort(homes.at(-1)!).setGrants({ memberFingerprint: between.fingerprint, grants: [{ capability: 'browser' }] })
    // What this desktop keeps of the actions it was asked for, as it keeps them.
    const kept = new NamedInvocations()
    let hostKey = ''
    envHost.claimMemberInvocation.mockImplementation((host, actionId, digest) => {
      hostKey = host
      const named = kept.claim(host, actionId, digest)
      return named && { ...named, reported: [...named.reported] }
    })
    envHost.forgetMemberInvocation.mockImplementation((host: string, actionId: string) => kept.forget(host, actionId))
    const action = (args: Record<string, unknown>, signal = new AbortController().signal) => desktopHostActionExecutor(
      claimed({ toolName: 'browser_snapshot', toolGroup: 'browser', sessionId: 'node-session', args }), signal, 'member:env-1')
    const ask = () => kept.name(hostKey, 'a1', { capability: 'browser', via: between.fingerprint, reported: [hostKey] })
    try {
      await action({ tabId: 1 })
      // Asked for, claimed, and given up: the run is over, and so is what was asked for.
      ask()
      const gone = new AbortController()
      gone.abort()
      await action({ tabId: 1 }, gone.signal)
      expect(browser.executeBrowserTool).not.toHaveBeenCalled()
      // The same id with other arguments is another action, which nobody asked for.
      expect(await action({ tabId: 2 })).toEqual(refusal('not granted: browser'))
      expect(browser.executeBrowserTool).not.toHaveBeenCalled()

      // Claimed as one action and still running, the id is taken for no other.
      ask()
      expect(kept.claim(hostKey, 'a1', invocationDigest({ sessionId: 'node-session', toolName: 'browser_snapshot', args: { tabId: 1 } }))).not.toBeNull()
      expect(await action({ tabId: 2 })).toEqual(refusal('not granted: browser'))
      expect(browser.executeBrowserTool).not.toHaveBeenCalled()
    } finally {
      envHost.claimMemberInvocation.mockImplementation(() => null)
      envHost.forgetMemberInvocation.mockReset()
    }
  })

  it('checks every call on a connection it dialed as a member, whatever the claim carries', async () => {
    await inMeshWith([{ capability: 'browser' }, { capability: 'agent' }], homes)
    expect((await run('browser_snapshot', 'member:env-1')).outcome).toBe('succeeded')
    browser.executeBrowserTool.mockClear()
    expect(await run('computer_snapshot', 'member:env-1')).toEqual(refusal('not granted: computer'))
    // A tool no session addresses to a member is the controller's alone, whatever is granted.
    expect(await run('session_rename', 'member:env-1')).toEqual(refusal("session_rename runs only for the session's controller"))
    expect(browser.executeBrowserTool).not.toHaveBeenCalled()
    expect(envHost.renameSession).not.toHaveBeenCalled()
  })

  it('holds the host of a shared environment to what this desktop grants it, except for its own session', async () => {
    await inMeshWith([{ capability: 'browser' }], homes)
    expect((await run('browser_snapshot', 'mesh-node')).outcome).toBe('succeeded')
    expect(await run('computer_snapshot', 'mesh-node')).toEqual(refusal('not granted: computer'))
    envHost.renameSession.mockClear()
    await desktopHostActionExecutor(claimed({ toolName: 'session_rename', toolGroup: 'session', sessionId: 'node-session', args: { title: 'Shared' } }),
      new AbortController().signal, 'mesh-node')
    expect(envHost.renameSession).toHaveBeenCalled()
    // Collaboration decides for each machine it launches on, and the mailbox serves only its own peers.
    for (const tool of ['session_collab_list_agents', 'session_collab_retrieve']) {
      expect(JSON.stringify(await run(tool, 'mesh-node'))).not.toContain('not granted')
    }
  })

  it('runs no tool under a grant narrowed to part of its capability', async () => {
    await inMeshWith([{ capability: 'device', scope: { deviceKind: 'phone' } }, { capability: 'browser' }], homes)
    expect(await run('device_list', 'conn-1', [{ capability: 'device' }])).toEqual(refusal('not granted: device'))
    expect((await run('browser_snapshot', 'conn-1', [{ capability: 'browser' }])).outcome).toBe('succeeded')
  })
})

describe('desktopHostActionExecutor', () => {
  beforeEach(() => {
    zoneState.userData = mkdtempSync(join(tmpdir(), 'ha-exec-'))
  })
  afterEach(() => {
    rmSync(zoneState.userData, { recursive: true, force: true })
    node.zone = null
    node.files.clear()
    node.parts.clear()
    registry.artifacts.length = 0
    resetDeliveryDatabase()
    _resetHoldersForTests()
    browser.executeBrowserTool.mockClear()
    envHost.renameSession.mockReset()
    envHost.renameSession.mockImplementation(async (_connectionId: string, _sessionId: string, title: string) => ({ title }))
    envHost.setSessionTags.mockReset()
    envHost.setSessionTags.mockImplementation(async () => ({ tags: [] as string[] }))
    envHost.cleanupSession.mockReset()
    envHost.cleanupSession.mockImplementation(async () => ({ status: 'ok', action: 'settle', affected: [] as unknown[] }))
    envHost.renewHostActionClaim.mockClear()
    mcpSurface.executeSuperoneMcpTool.mockClear()
    renameTags.applyRenameTags.mockClear()
    renameTags.applyRenameTags.mockImplementation(() => ['oauth'])
    _resetMainThreadSessionGuardForTests()
  })

  describe('session sync zone', () => {
    function desktopArtifact(sessionId: string, rel: string, data: string): string {
      const path = join(zoneState.userData, 'sync', sessionId, ...rel.split('/'))
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, data)
      return path
    }

    it('pushes a screenshot to the node zone and hands the agent the node path', async () => {
      node.zone = { syncRoot: '/home/node/.superone/node/sync', os: 'linux' }
      const shot = desktopArtifact('node-s', 'browser/shot.png', 'png-bytes')
      browser.executeBrowserTool.mockImplementationOnce(async () => {
        // The producer seals the file as a delivery for this node, exactly as
        // the real screenshot store does; the ref carries the id.
        const deliveryId = sealZoneFile({ sessionId: 'node-s', path: shot, origin: 'produced', connectionId: 'conn-1', bytes: 'png-bytes' })!
        registry.artifacts.push({ path: shot, producer: 'browser', final: true, deliveryId })
        return { content: [{ type: 'text' as const, text: JSON.stringify({ path: shot, width: 1, height: 1 }) }] }
      })
      const out = await desktopHostActionExecutor(
        claimed({ toolName: 'browser_screenshot', toolGroup: 'browser.read', sessionId: 'node-s' }),
        new AbortController().signal,
        'conn-1',
      )
      expect(out.outcome).toBe('succeeded')
      const reply = out.result as { content: { text: string }[] }
      expect(JSON.parse(reply.content[0].text).path).toBe('/home/node/.superone/node/sync/node-s/browser/shot.png')
      expect(node.files.get('browser/shot.png')!.toString()).toBe('png-bytes')
      expect(findDeliveryByPath('node-s', shot)).toMatchObject({ phase: 'notifying', outcome: 'done' })
    })

    it('puts a provider\'s file under its own directory of the session host, and tells the agent when the host does not take it', async () => {
      const homes: string[] = []
      await inMeshWith([{ capability: 'browser' }], homes)
      node.zone = { syncRoot: '/home/node/.superone/node/sync', os: 'linux' }
      const snapshot = async (name: string) => {
        const shot = desktopArtifact('node-m', `browser/${name}`, 'png-bytes')
        browser.executeBrowserTool.mockImplementationOnce(async () => {
          const deliveryId = sealZoneFile({ sessionId: 'node-m', path: shot, origin: 'produced', connectionId: 'member:env-1', bytes: 'png-bytes' })!
          registry.artifacts.push({ path: shot, producer: 'browser', final: true, deliveryId })
          return { content: [{ type: 'text' as const, text: JSON.stringify({ path: shot, width: 1, height: 1 }) }] }
        })
        const out = await desktopHostActionExecutor(
          claimed({ toolName: 'browser_snapshot', toolGroup: 'browser.read', sessionId: 'node-m' }),
          new AbortController().signal,
          'member:env-1',
        )
        expect(out.outcome).toBe('succeeded')
        return { shot, reply: out.result as { content: { text: string }[]; sync?: { deferred: string[]; stopped: string[] } } }
      }
      try {
        // A session host takes a provider's file only under that provider's own directory: it is named there.
        const taken = await snapshot('shot.png')
        expect(JSON.parse(taken.reply.content[0]!.text).path).toBe('/home/node/.superone/node/sync/node-m/browser/self/shot.png')
        expect(node.files.get('browser/self/shot.png')!.toString()).toBe('png-bytes')
        expect(findDeliveryByPath('node-m', taken.shot)).toMatchObject({ connectionId: 'member:env-1', relativePath: 'browser/self/shot.png', outcome: 'done' })

        // A host that refuses it all the same (this member was removed from the session's providers) is not asked again.
        node.files.clear()
        node.refusal.current = { code: 'forbidden', message: 'removed' }
        const refused = await snapshot('later.png')
        expect(refused.reply.sync).toEqual({ deferred: [], stopped: ['/home/node/.superone/node/sync/node-m/browser/self/later.png'] })
        expect(refused.reply.content[1]!.text).toContain('will NOT be retried automatically')
        expect(node.files.size).toBe(0)
        // Given up, so the transfer worker has nothing to send again.
        expect(findDeliveryByPath('node-m', refused.shot)).toMatchObject({ connectionId: 'member:env-1', nextAttemptAt: null, lastError: 'commit unverified: removed' })
        expect(findDeliveryByPath('node-m', refused.shot)!.gaveUpAt).toEqual(expect.any(Number))
      } finally {
        node.refusal.current = null
        const { setActiveMeshDomain } = await import('../node-host/mesh-domain-ref')
        setActiveMeshDomain(null)
        for (const home of homes) rmSync(home, { recursive: true, force: true })
      }
    })

    it('maps a node zone path in the args to the desktop mirror before the tool runs', async () => {
      node.zone = { syncRoot: '/home/node/.superone/node/sync', os: 'linux' }
      node.files.set('agent/chart.png', Buffer.from('chart'))
      await desktopHostActionExecutor(
        claimed({
          toolName: 'browser_upload',
          toolGroup: 'browser.act',
          sessionId: 'node-s',
          args: { path: '/home/node/.superone/node/sync/node-s/agent/chart.png' },
        }),
        new AbortController().signal,
        'conn-1',
      )
      expect(browser.executeBrowserTool).toHaveBeenCalledWith('node-s', 'browser_upload', {
        path: join(zoneState.userData, 'sync', 'node-s', 'agent', 'chart.png'),
      })
    })

    it('names a mapped input back by its node path in a reply with no artifacts', async () => {
      node.zone = { syncRoot: '/home/node/.superone/node/sync', os: 'linux' }
      node.files.set('agent/chart.png', Buffer.from('chart'))
      const nodePath = '/home/node/.superone/node/sync/node-s/agent/chart.png'
      browser.executeBrowserTool.mockImplementationOnce(async (_sessionId: string, _tool: string, args: { path: string }) =>
        ({ content: [{ type: 'text' as const, text: JSON.stringify({ uploaded: args.path }) }] }))
      const out = await desktopHostActionExecutor(
        claimed({ toolName: 'browser_upload', toolGroup: 'browser.act', sessionId: 'node-s', args: { path: nodePath } }),
        new AbortController().signal,
        'conn-1',
      )
      const reply = out.result as { content: { text: string }[] }
      expect(JSON.parse(reply.content[0].text).uploaded).toBe(nodePath)
    })

    it('leaves an older node without a zone on the old behaviour: no push, no rewrite', async () => {
      node.zone = null
      const shot = desktopArtifact('node-s', 'browser/shot.png', 'png-bytes')
      browser.executeBrowserTool.mockImplementationOnce(async () => {
        registry.artifacts.push({ path: shot, producer: 'browser', final: true })
        return { content: [{ type: 'text' as const, text: JSON.stringify({ path: shot }) }] }
      })
      const out = await desktopHostActionExecutor(
        claimed({ toolName: 'browser_screenshot', toolGroup: 'browser.read', sessionId: 'node-s' }),
        new AbortController().signal,
        'conn-1',
      )
      const reply = out.result as { content: { text: string }[] }
      expect(JSON.parse(reply.content[0].text).path).toBe(shot)
      expect(node.files.size).toBe(0)
    })
  })


  it('dispatches browser_snapshot with the node sessionId (tab owner key)', async () => {
    const action = claimed({
      toolName: 'browser_snapshot',
      toolGroup: 'browser.read',
      args: { include: ['meta'] },
      sessionId: 'node-session-uuid-xyz',
    })
    const ac = new AbortController()
    const out = await desktopHostActionExecutor(action, ac.signal, 'conn-1')
    expect(out.outcome).toBe('succeeded')
    expect(browser.executeBrowserTool).toHaveBeenCalledWith(
      'node-session-uuid-xyz',
      'browser_snapshot',
      { include: ['meta'] },
    )
    expect(envHost.renameSession).not.toHaveBeenCalled()
    // getSessionHost returns null — browser path does not require a desktop Session.
  })

  it('hands a node session\'s launch tools to the node-session collaboration path', async () => {
    nodeCollab.sessionHost = { host: true }
    try {
      const out = await desktopHostActionExecutor(
        claimed({ toolName: 'session_collab_request', toolGroup: 'superone', sessionId: 'node-session-uuid-xyz', args: { launches: [] } }),
        new AbortController().signal,
        'conn-1',
      )
      expect(out.outcome).toBe('succeeded')
      expect(nodeCollab.runNodeSessionCollabTool).toHaveBeenCalledWith(
        { sessionId: 'node-session-uuid-xyz', environmentId: 'env-1', connectionId: 'conn-1', actionId: 'a1' },
        'session_collab_request',
        { launches: [] },
        { host: true },
        expect.any(AbortSignal),
      )
      nodeCollab.runNodeSessionCollabTool.mockResolvedValueOnce({ content: [{ type: 'text', text: '{"status":"error"}' }], isError: true })
      const refused = await desktopHostActionExecutor(
        claimed({ toolName: 'session_collab_list_agents', toolGroup: 'superone', sessionId: 'node-session-uuid-xyz' }),
        new AbortController().signal,
        'conn-1',
      )
      expect(refused.outcome).toBe('failed')
    } finally {
      nodeCollab.sessionHost = null
    }
    expect(browser.executeBrowserTool).not.toHaveBeenCalled()
    expect(envHost.renameSession).not.toHaveBeenCalled()
  })

  it('tells an old node to upgrade when it still sends terminal_* here', async () => {
    const out = await desktopHostActionExecutor(
      claimed({ toolName: 'terminal_tabs', toolGroup: 'superone', sessionId: 'node-session-uuid-xyz', args: { action: 'run', command: 'bun run dev' } }),
      new AbortController().signal,
      'conn-1',
    )
    expect(out.outcome).toBe('failed')
    expect(out.error).toMatchObject({ code: 'failed_precondition', message: expect.stringMatching(/Upgrade the remote node/) })
  })

  it('tells an old node to upgrade when it still sends node-local miniapp_* tools here', async () => {
    for (const toolName of ['miniapp_list', 'miniapp_call', 'miniapp_dev_setup', 'miniapp_dev_register', 'miniapp_dev_pack', 'miniapp_dev_update_types']) {
      const out = await desktopHostActionExecutor(
        claimed({ toolName, toolGroup: 'superone', sessionId: 'node-session-uuid-xyz', args: {} }),
        new AbortController().signal,
        'conn-1',
      )
      expect(out.outcome).toBe('failed')
      expect(out.error).toMatchObject({ code: 'failed_precondition', message: expect.stringMatching(/Upgrade the remote node/) })
    }
  })

  it('routes remote miniapp_open, miniapp_dev_preview, and miniapp_dev_reload to the controller handler', async () => {
    const { setRemoteMiniAppUiHandler } = await import('./host-action-executor')
    const handler = vi.fn(async ({ toolName, environmentId, args }) => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ toolName, environmentId, args }) }],
    }))
    setRemoteMiniAppUiHandler(handler)
    try {
      const out = await desktopHostActionExecutor(
        claimed({ toolName: 'miniapp_open', toolGroup: 'superone', sessionId: 's1', args: { environmentId: 'env-1', projectId: 'p1', appId: 'notes' } }),
        new AbortController().signal,
        'conn-1',
      )
      expect(out.outcome).toBe('succeeded')
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({
        toolName: 'miniapp_open',
        environmentId: 'env-1',
        sessionId: 's1',
        args: { environmentId: 'env-1', projectId: 'p1', appId: 'notes' },
      }))
    } finally {
      setRemoteMiniAppUiHandler(null)
    }
  })

  it('answers notify_user from a bot\'s session on its node with the node it came from', async () => {
    const out = await desktopHostActionExecutor(
      claimed({ toolName: 'notify_user', toolGroup: 'superone', sessionId: 'node-home', args: { message: 'Approve?' } }),
      new AbortController().signal,
      'conn-1',
    )
    expect(out).toEqual({ outcome: 'succeeded', result: { content: [{ type: 'text', text: '{"status":"ok"}' }] } })
    expect(botNotify.notifyUserFromNode).toHaveBeenCalledWith({ environmentId: 'env-1', connectionId: 'conn-1', sessionId: 'node-home', args: { message: 'Approve?' }, loadNodeOwner: expect.any(Function) })
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalledWith('node-home', 'notify_user', expect.anything())
  })

  it('answers the room tools of a bot\'s session on its node from this desktop\'s rooms', async () => {
    const out = await desktopHostActionExecutor(
      claimed({ toolName: 'room_send', toolGroup: 'superone', sessionId: 'node-seat', args: { roomId: 'r1', message: '@qa ready?' } }),
      new AbortController().signal,
      'conn-1',
    )
    expect(out).toEqual({ outcome: 'succeeded', result: { content: [{ type: 'text', text: '{"status":"ok"}' }] } })
    // The bot is told from the node and the session, never from an argument.
    expect(botRooms.roomToolFromNode).toHaveBeenCalledWith('room_send', { roomId: 'r1', message: '@qa ready?' }, { environmentId: 'env-1', sessionId: 'node-seat' })
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalledWith('node-seat', 'room_send', expect.anything())

    botRooms.roomToolFromNode.mockResolvedValueOnce({ content: [{ type: 'text', text: '{"status":"error"}' }], isError: true })
    const refused = await desktopHostActionExecutor(
      claimed({ toolName: 'room_read', toolGroup: 'superone', sessionId: 'node-work', args: {} }),
      new AbortController().signal,
      'conn-1',
    )
    expect(refused.outcome).toBe('failed')
    expect(botRooms.roomToolFromNode).toHaveBeenLastCalledWith('room_read', {}, { environmentId: 'env-1', sessionId: 'node-work' })
  })

  it('routes remote Bot Home explicit tools to botHomeToolFromNode', async () => {
    const out = await desktopHostActionExecutor(
      claimed({ toolName: 'bot_home_post', toolGroup: 'superone', sessionId: 'node-home', args: { text: 'Hello' } }),
      new AbortController().signal,
      'conn-1',
    )
    expect(out).toEqual({ outcome: 'succeeded', result: { content: [{ type: 'text', text: '{"entryId":"e1"}' }] } })
    expect(botHomeTools.botHomeToolFromNode).toHaveBeenCalledWith('bot_home_post', { text: 'Hello' }, { environmentId: 'env-1', sessionId: 'node-home' })
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalledWith('node-home', 'bot_home_post', expect.anything())
  })

  it('runs a remote collaboration child\'s mailbox tools against this desktop\'s mailbox', async () => {
    const out = await desktopHostActionExecutor(
      claimed({ toolName: 'session_collab_send', toolGroup: 'superone', sessionId: 'remote-child', args: { content: 'done' } }),
      new AbortController().signal,
      'conn-1',
    )
    expect(out).toEqual({ outcome: 'succeeded', result: { content: [{ type: 'text', text: '{"status":"sent"}' }] } })
    expect(collab.runRemoteChildMailboxTool).toHaveBeenCalledWith('env-1', 'remote-child', 'session_collab_send', { content: 'done' })

    // A retrieve commits once the node has the reply.
    const ack = vi.fn()
    collab.runRemoteChildMailboxTool.mockResolvedValueOnce({ reply: { content: [{ type: 'text', text: '{"status":"messages"}' }] }, onResponded: ack })
    const read = await desktopHostActionExecutor(
      claimed({ toolName: 'session_collab_retrieve', toolGroup: 'superone', sessionId: 'remote-child' }),
      new AbortController().signal,
      'conn-1',
    )
    expect(read.onResponded).toBe(ack)
    expect(ack).not.toHaveBeenCalled()

    collab.runRemoteChildMailboxTool.mockResolvedValueOnce({ reply: { content: [{ type: 'text', text: '{"status":"error"}' }], isError: true } })
    const refused = await desktopHostActionExecutor(
      claimed({ toolName: 'session_collab_retrieve', toolGroup: 'superone', sessionId: 'stranger' }),
      new AbortController().signal,
      'conn-1',
    )
    expect(refused.outcome).toBe('failed')
  })

  it('stores a node-only session_tag on that node and refreshes the desktop list', async () => {
    const { runtime, rows, appended } = nodeRuntime()
    const created = runtime.create({ projectId: 'p1', title: '首条消息' })
    appended.length = 0
    bindNodeRpc(runtime)

    const out = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_tag',
        sessionId: created.sessionId,
        args: { add: ['OAuth'] },
      }),
      new AbortController().signal,
      'conn-1',
    )

    expect(out.outcome).toBe('succeeded')
    expect(JSON.parse((out.result as { content: Array<{ text: string }> }).content[0].text)).toEqual({
      status: 'ok',
      sessionId: created.sessionId,
      tags: ['oauth'],
    })
    expect(rows.get(created.sessionId)?.tags).toEqual(['oauth'])
    expect(appended.map((event) => event.eventType)).toEqual([SESSION_DURABLE_EVENT.tagsChanged])
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalled()
    expect(renameTags.applyRenameTags).not.toHaveBeenCalled()
    const frames = listFramesFor(runtime, appended)
    expect(frames.map((frame) => frame.events[0])).toMatchObject([
      { type: 'session_list_changed', projectPath: '/work/app', upsert: { sessionId: created.sessionId, tags: ['oauth'] } },
    ])
    await runtime.dispose()
  })

  it('applies remove and set on the node, and reports a missing id without a desktop row', async () => {
    const { runtime, rows, appended } = nodeRuntime()
    const created = runtime.create({ projectId: 'p1', title: '首条消息' })
    runtime.setTags(created.sessionId, ['oauth', 'voice'])
    appended.length = 0
    bindNodeRpc(runtime)

    const removed = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_tag',
        sessionId: created.sessionId,
        args: { remove: ['Voice'] },
      }),
      new AbortController().signal,
      'conn-1',
    )
    expect(JSON.parse((removed.result as { content: Array<{ text: string }> }).content[0].text)).toEqual({
      status: 'ok',
      sessionId: created.sessionId,
      tags: ['oauth'],
    })

    const replaced = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_tag',
        sessionId: created.sessionId,
        args: { set: ['bug', 'remote-node'] },
      }),
      new AbortController().signal,
      'conn-1',
    )
    expect(rows.get(created.sessionId)?.tags).toEqual(['bug', 'remote-node'])
    expect(JSON.parse((replaced.result as { content: Array<{ text: string }> }).content[0].text)).toMatchObject({
      status: 'ok',
      tags: ['bug', 'remote-node'],
    })

    const other = runtime.create({ projectId: 'p1', title: '另一条' })
    const bulk = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_tag',
        sessionId: created.sessionId,
        args: { sessionIds: [created.sessionId, other.sessionId, 'missing-on-node'], add: ['review'] },
      }),
      new AbortController().signal,
      'conn-1',
    )
    const body = JSON.parse((bulk.result as { content: Array<{ text: string }> }).content[0].text) as {
      status: string
      count: number
      missing?: string[]
    }
    expect(body.status).toBe('partial')
    expect(body.count).toBe(2)
    expect(body.missing).toEqual(['missing-on-node'])
    expect(rows.get(created.sessionId)?.tags).toEqual(['bug', 'remote-node', 'review'])
    expect(rows.get(other.sessionId)?.tags).toEqual(['review'])
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalled()
    await runtime.dispose()
  })

  it('rejects an invalid remote session_tag before writing the node', async () => {
    const { runtime, rows } = nodeRuntime()
    const created = runtime.create({ projectId: 'p1', title: '首条消息' })
    bindNodeRpc(runtime)
    const out = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_tag',
        sessionId: created.sessionId,
        args: { add: ['bad tag!'], set: ['also'] },
      }),
      new AbortController().signal,
      'conn-1',
    )
    expect(out.outcome).toBe('failed')
    expect((out.result as { content: Array<{ text: string }> }).content[0].text).toMatch(/not more than one/)
    expect(rows.get(created.sessionId)?.tags).toEqual([])
    expect(envHost.setSessionTags).not.toHaveBeenCalled()
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalled()
    await runtime.dispose()
  })

  it('denies a remote session_tag from a live subagent before writing tags', async () => {
    vi.useFakeTimers()
    noteAcpTaskLifecycle('node-s', { type: 'task_started', taskId: 'sa-1', taskType: 'general-purpose' })
    const pending = desktopHostActionExecutor(
      claimed({ toolName: 'session_tag', sessionId: 'node-s', args: { add: ['oauth'] } }),
      new AbortController().signal,
      'conn-1',
    )
    await vi.advanceTimersByTimeAsync(PARENT_CALL_WAIT_MS)
    const out = await pending
    vi.useRealTimers()
    expect(out.outcome).toBe('failed')
    expect((out.result as { content: Array<{ text: string }> }).content[0].text).toMatch(/main thread/i)
    expect(envHost.setSessionTags).not.toHaveBeenCalled()
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalled()
  })

  it('settles a node-only session without a desktop row or MCP call', async () => {
    const { runtime, rows } = nodeRuntime()
    const source = runtime.create({ projectId: 'p1', title: 'Current' })
    const target = runtime.create({ projectId: 'p1', title: 'Finished' })
    bindNodeRpc(runtime)

    const out = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_cleanup',
        sessionId: source.sessionId,
        args: { action: 'settle', sessionIds: [target.sessionId] },
      }),
      new AbortController().signal,
      'conn-1',
    )

    expect(out.outcome).toBe('succeeded')
    expect(JSON.parse((out.result as { content: Array<{ text: string }> }).content[0].text)).toMatchObject({
      status: 'ok',
      action: 'settle',
      affected: [{ id: target.sessionId, title: 'Finished' }],
    })
    expect(rows.get(target.sessionId)?.isSettled).toBe(true)
    expect(rows.has(source.sessionId)).toBe(true)
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalled()
    await runtime.dispose()
  })

  it('deletes a node session only after the node confirm is accepted', async () => {
    const { runtime, rows } = nodeRuntime()
    const source = runtime.create({ projectId: 'p1', title: 'Current' })
    const target = runtime.create({ projectId: 'p1', title: 'Gone' })
    bindNodeRpc(runtime)

    const pending = desktopHostActionExecutor(
      claimed({
        toolName: 'session_cleanup',
        sessionId: source.sessionId,
        args: { action: 'delete', sessionIds: [target.sessionId] },
      }),
      new AbortController().signal,
      'conn-1',
    )
    let interaction = runtime.get(source.sessionId)?.pendingInteraction
    for (let i = 0; i < 50 && interaction?.kind !== 'session_cleanup_confirm'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      interaction = runtime.get(source.sessionId)?.pendingInteraction
    }
    expect(interaction?.kind).toBe('session_cleanup_confirm')
    runtime.respondPermission({
      sessionId: source.sessionId,
      interactionId: interaction!.interactionId,
      decision: 'allow',
      client: { clientSessionId: 'client-1' },
      leaseId: 'lease',
      generation: '1',
    })
    const out = await pending
    expect(out.outcome).toBe('succeeded')
    expect(JSON.parse((out.result as { content: Array<{ text: string }> }).content[0].text)).toMatchObject({
      status: 'ok',
      action: 'delete',
      deleted: [{ id: target.sessionId, title: 'Gone' }],
    })
    expect(rows.has(target.sessionId)).toBe(false)
    expect(rows.has(source.sessionId)).toBe(true)
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalled()
    await runtime.dispose()
  })

  it('stores a node-only session_rename on that node and refreshes the desktop list', async () => {
    const { runtime, rows, appended } = nodeRuntime()
    const created = runtime.create({ projectId: 'p1', title: '首条消息' })
    appended.length = 0
    bindNodeRpc(runtime)
    renameTags.applyRenameTags.mockReturnValue({ error: `Session not found: ${created.sessionId}` })

    const out = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_rename',
        sessionId: created.sessionId,
        args: { title: '排查远程节点 GPT 语音 404', tags: ['Bug', 'voice', 'remote-node'] },
      }),
      new AbortController().signal,
      'conn-1',
    )

    expect(out.outcome).toBe('succeeded')
    expect(out.result).toEqual({
      content: [{ type: 'text', text: 'Session renamed to "排查远程节点 GPT 语音 404". Tags: ["bug","voice","remote-node"].' }],
    })
    const saved = rows.get(created.sessionId)
    expect(saved).toMatchObject({
      title: '排查远程节点 GPT 语音 404',
      tags: ['bug', 'voice', 'remote-node'],
      isUserRenamed: false,
    })
    expect(appended.map((event) => event.eventType)).toEqual([
      SESSION_DURABLE_EVENT.tagsChanged,
      SESSION_DURABLE_EVENT.renamed,
    ])
    expect(renameTags.applyRenameTags).not.toHaveBeenCalled()
    expect(mcpSurface.executeSuperoneMcpTool).not.toHaveBeenCalled()

    const frames = listFramesFor(runtime, appended)
    const listed = { sessionId: created.sessionId, title: '排查远程节点 GPT 语音 404', tags: ['bug', 'voice', 'remote-node'] }
    expect(frames.map((frame) => frame.events[0])).toMatchObject([
      { type: 'session_list_changed', projectPath: '/work/app', upsert: listed },
      { type: 'session_list_changed', projectPath: '/work/app', upsert: listed },
    ])
    const projects: Array<string | undefined> = []
    remoteListObserver('conn-1', new Map(), {
      sessionListChanged: (projectKey) => { projects.push(projectKey) },
      projectsChanged: () => {},
      activity: () => {},
    }).notice?.(frames[0] as never)
    expect(projects).toEqual(['remote:conn-1:/work/app'])
    await runtime.dispose()
  })

  it('keeps a user-locked node title and still stores tags on that node', async () => {
    const { runtime, rows, appended } = nodeRuntime()
    const created = runtime.create({ projectId: 'p1', title: '首条消息' })
    runtime.rename(created.sessionId, '用户标题', 'user')
    appended.length = 0
    bindNodeRpc(runtime)
    renameTags.applyRenameTags.mockReturnValue({ error: `Session not found: ${created.sessionId}` })

    const out = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_rename',
        sessionId: created.sessionId,
        args: { title: 'Agent try', tags: ['oauth'] },
      }),
      new AbortController().signal,
      'conn-1',
    )

    expect(out.outcome).toBe('failed')
    expect(out.result).toEqual({
      content: [{
        type: 'text',
        text: 'Error: user_locked. The user has manually set this session title. Do not call session_rename again for this session. Tags applied. Tags: ["oauth"].',
      }],
      isError: true,
    })
    expect(rows.get(created.sessionId)).toMatchObject({ title: '用户标题', tags: ['oauth'], isUserRenamed: true })
    expect(appended.map((event) => event.eventType)).toEqual([SESSION_DURABLE_EVENT.tagsChanged])
    expect(renameTags.applyRenameTags).not.toHaveBeenCalled()
    await runtime.dispose()
  })

  it('rejects an invalid remote tag before writing the node or the desktop archive', async () => {
    const { runtime, rows } = nodeRuntime()
    const created = runtime.create({ projectId: 'p1', title: '首条消息' })
    bindNodeRpc(runtime)

    const out = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_rename',
        sessionId: created.sessionId,
        args: { title: 'Still the first line', tags: ['bad tag!'] },
      }),
      new AbortController().signal,
      'conn-1',
    )

    expect(out.outcome).toBe('failed')
    expect((out.result as { content: Array<{ text: string }> }).content[0]?.text).toMatch(/Invalid tag/)
    expect(rows.get(created.sessionId)).toMatchObject({ title: '首条消息', tags: [] })
    expect(envHost.setSessionTags).not.toHaveBeenCalled()
    expect(envHost.renameSession).not.toHaveBeenCalled()
    expect(renameTags.applyRenameTags).not.toHaveBeenCalled()
    await runtime.dispose()
  })

  it('routes session_rename to EnvironmentHost.renameSession (node path)', async () => {
    const action = claimed({
      toolName: 'session_rename',
      args: { title: '  Fix remote rename  ' },
      sessionId: 'node-session-uuid-xyz',
    })
    const ac = new AbortController()
    const out = await desktopHostActionExecutor(action, ac.signal, 'conn-remote-1')

    expect(out.outcome).toBe('succeeded')
    expect(envHost.renameSession).toHaveBeenCalledWith(
      'conn-remote-1',
      'node-session-uuid-xyz',
      'Fix remote rename',
      'agent',
    )
    expect(envHost.setSessionTags).not.toHaveBeenCalled()
    // Must not hit local MCP surface / browser (session-scoped routing).
    expect(browser.executeBrowserTool).not.toHaveBeenCalled()
    // Reply shape matches local renameSessionTool so the agent sees a consistent result.
    expect(out.result).toEqual({
      content: [{ type: 'text', text: 'Session renamed to "Fix remote rename".' }],
    })
  })

  it('rejects empty session_rename title before applying tags', async () => {
    const out = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_rename',
        args: { title: '   ', tags: ['oauth'] },
        sessionId: 'node-s',
      }),
      new AbortController().signal,
      'conn-1',
    )
    expect(out.outcome).toBe('failed')
    expect(renameTags.applyRenameTags).not.toHaveBeenCalled()
    expect(envHost.setSessionTags).not.toHaveBeenCalled()
    expect(envHost.renameSession).not.toHaveBeenCalled()
  })

  it('stores tags on the node when remote rename is user_locked', async () => {
    envHost.renameSession.mockRejectedValueOnce(
      Object.assign(new Error('user_locked'), { code: 'user_locked' }),
    )
    const out = await desktopHostActionExecutor(
      claimed({
        toolName: 'session_rename',
        args: { title: 'Agent try', tags: ['oauth'] },
        sessionId: 'node-s',
      }),
      new AbortController().signal,
      'conn-1',
    )
    expect(out.outcome).toBe('failed')
    expect(envHost.setSessionTags).toHaveBeenCalledWith('conn-1', 'node-s', { set: ['oauth'] })
    expect(renameTags.applyRenameTags).not.toHaveBeenCalled()
    expect(out.result).toEqual({
      content: [
        {
          type: 'text',
          text: 'Error: user_locked. The user has manually set this session title. Do not call session_rename again for this session. Tags applied. Tags: ["oauth"].',
        },
      ],
      isError: true,
    })
  })

  it('maps node user_locked rejection to the local session_rename error text', async () => {
    envHost.renameSession.mockRejectedValueOnce(
      Object.assign(new Error('user_locked'), { code: 'user_locked' }),
    )
    const action = claimed({
      toolName: 'session_rename',
      args: { title: 'Agent try' },
      sessionId: 'node-s',
    })
    const out = await desktopHostActionExecutor(action, new AbortController().signal, 'conn-1')
    expect(out.outcome).toBe('failed')
    expect(out.result).toEqual({
      content: [
        {
          type: 'text',
          text: 'Error: user_locked. The user has manually set this session title. Do not call session_rename again for this session.',
        },
      ],
      isError: true,
    })
    expect(envHost.renameSession).toHaveBeenCalledWith('conn-1', 'node-s', 'Agent try', 'agent')
  })

  it('returns failed when aborted before session_rename execute', async () => {
    const action = claimed({
      toolName: 'session_rename',
      args: { title: 'Should not run' },
      sessionId: 's',
    })
    const ac = new AbortController()
    ac.abort()
    const out = await desktopHostActionExecutor(action, ac.signal, 'conn-1')
    expect(out.outcome).toBe('failed')
    expect((out.error as { code?: string })?.code).toBe('aborted')
    expect(envHost.renameSession).not.toHaveBeenCalled()
    expect(browser.executeBrowserTool).not.toHaveBeenCalled()
  })

  it('returns failed when aborted during session_rename (late result)', async () => {
    let resolveRename!: (value: { title: string }) => void
    let entered!: () => void
    const enteredGate = new Promise<void>((r) => {
      entered = r
    })
    envHost.renameSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRename = resolve
          entered()
        }),
    )
    const action = claimed({
      toolName: 'session_rename',
      args: { title: 'Late title' },
      sessionId: 's-late',
    })
    const ac = new AbortController()
    const pending = desktopHostActionExecutor(action, ac.signal, 'conn-1')
    await enteredGate
    // Abort while rename is in flight, then let it finish.
    ac.abort()
    resolveRename({ title: 'Late' })
    const out = await pending
    expect(out.outcome).toBe('failed')
    expect((out.error as { code?: string })?.code).toBe('aborted')
    expect(envHost.renameSession).toHaveBeenCalled()
  })

  it('returns failed when aborted before browser execute', async () => {
    const action = claimed({
      toolName: 'browser_snapshot',
      toolGroup: 'browser.read',
      sessionId: 's',
    })
    const ac = new AbortController()
    ac.abort()
    const out = await desktopHostActionExecutor(action, ac.signal, 'conn-1')
    expect(out.outcome).toBe('failed')
    expect(browser.executeBrowserTool).not.toHaveBeenCalled()
  })
})

describe('terminal_* routed from a mesh member', () => {
  const homes: string[] = []
  afterEach(async () => {
    const { setActiveMeshDomain } = await import('../node-host/mesh-domain-ref')
    setActiveMeshDomain(null)
    routedTerminal.runRoutedTerminalTool.mockClear()
    envHost.meshMemberLink.mockReset()
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
  })

  const inMeshWithCaller = (granted: boolean) => inMeshWith(granted ? [{ capability: 'agent' }] : [], homes)

  const terminalClaim = (meshGrants?: ClaimHostActionResult['meshGrants']) => claimed({
    toolName: 'terminal_tabs',
    toolGroup: 'superone',
    sessionId: 'node-session',
    args: { action: 'run', command: 'uname -s', environmentId: 'env-desktop' },
    ...(meshGrants ? { meshGrants } : {}),
  })

  it('runs on this desktop\'s tabs and asks the caller\'s session host before each command', async () => {
    await inMeshWithCaller(true)
    const rpc = vi.fn(async () => ({ approved: false }))
    envHost.meshMemberLink.mockReturnValue({ rpc })

    const out = await desktopHostActionExecutor(terminalClaim([{ capability: 'agent' }]), new AbortController().signal, 'conn-1')

    expect(out.outcome).toBe('succeeded')
    const [input] = routedTerminal.runRoutedTerminalTool.mock.calls[0] as unknown as [{ caller: unknown; confirm: (r: Record<string, unknown>) => Promise<unknown> }]
    expect(input.caller).toEqual({ member: 'env-1', sessionId: 'node-session' })
    const run = { action: 'run', command: 'uname -s', cwd: '/Users/me', rule: '^uname -s$', message: 'Run uname -s?', allowAlwaysAllow: true }
    await expect(input.confirm(run)).resolves.toEqual({ action: 'decline' })
    // The command itself goes along, so the session host decides it like one of its own.
    expect(rpc).toHaveBeenLastCalledWith('invocation.raiseInteraction', {
      actionId: expect.any(String),
      question: expect.stringMatching(/^On .+: Run uname -s\?$/),
      terminal: { action: 'run', command: 'uname -s', cwd: '/Users/me', rule: '^uname -s$', host: expect.any(String) },
    })
    // Closing a user tab stays a plain question.
    await input.confirm({ action: 'close', command: 'vim', cwd: '/Users/me', message: 'Close?', allowAlwaysAllow: false })
    expect(rpc).toHaveBeenLastCalledWith('invocation.raiseInteraction', { actionId: expect.any(String), question: expect.stringMatching(/Close\?$/) })
  })

  it('runs nothing when the approval arrives after the action was aborted', async () => {
    await inMeshWithCaller(true)
    let answer: (value: { approved: boolean }) => void = () => {}
    envHost.meshMemberLink.mockReturnValue({ rpc: vi.fn(() => new Promise((resolve) => { answer = resolve })) })
    let decided: unknown
    let asked: () => void = () => {}
    const prompted = new Promise<void>((resolve) => { asked = resolve })
    routedTerminal.runRoutedTerminalTool.mockImplementationOnce((async (input: { confirm: (r: { message: string }) => Promise<unknown> }) => {
      const decision = input.confirm({ message: 'Run uname -s?' })
      asked()
      decided = await decision
      return { content: [{ type: 'text', text: '{"status":"cancelled"}' }] }
    }) as never)
    const abort = new AbortController()
    const out = desktopHostActionExecutor(terminalClaim([{ capability: 'agent' }]), abort.signal, 'conn-1')
    await prompted
    abort.abort()
    answer({ approved: true })
    await out
    expect(decided).toMatchObject({ action: 'cancel' })
  })

  /** The routed run asks once and reports what it was told. */
  const askOnce = () => {
    const decided: unknown[] = []
    routedTerminal.runRoutedTerminalTool.mockImplementationOnce((async (input: { confirm: (r: { message: string }) => Promise<unknown> }) => {
      decided.push(await input.confirm({ message: 'Run uname -s?' }))
      return { content: [{ type: 'text', text: '{"status":"ok"}' }] }
    }) as never)
    return decided
  }

  it('does not count the time the user takes to approve against the action\'s deadline', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await inMeshWithCaller(true)
      let answer: (value: { approved: boolean }) => void = () => {}
      envHost.meshMemberLink.mockReturnValue({ rpc: vi.fn(() => new Promise((resolve) => { answer = resolve })) })
      const decided = askOnce()
      const out = desktopHostActionExecutor(terminalClaim([{ capability: 'agent' }]), new AbortController().signal, 'conn-1')
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      answer({ approved: true })
      await expect(out).resolves.toMatchObject({ outcome: 'succeeded' })
      expect(decided).toEqual([{ action: 'accept', remember: null }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops waiting for an answer once the action is aborted', async () => {
    await inMeshWithCaller(true)
    envHost.meshMemberLink.mockReturnValue({ rpc: vi.fn(() => new Promise(() => {})) })
    const decided = askOnce()
    const abort = new AbortController()
    const out = desktopHostActionExecutor(terminalClaim([{ capability: 'agent' }]), abort.signal, 'conn-1')
    await vi.waitFor(() => expect(envHost.meshMemberLink).toHaveBeenCalled())
    abort.abort()
    await out
    await vi.waitFor(() => expect(decided).toEqual([expect.objectContaining({ action: 'cancel' })]))
  })

  it('opens a run in this desktop\'s checkout of the session\'s repository', async () => {
    await inMeshWithCaller(true)
    const root = mkdtempSync(join(tmpdir(), 'routed-cwd-'))
    homes.push(root)
    const checkout = (name: string, origin: string) => {
      const dir = join(root, name)
      mkdirSync(dir)
      execFileSync('git', ['init', '-q', dir])
      execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin])
      return { id: name, path: dir, name, lastOpened: new Date().toISOString() }
    }
    recentFolders.getRecentFolders.mockReturnValue([
      checkout('other', 'https://github.com/WHQ25/other.git'),
      checkout('super-one', 'git' + '@github.com:WHQ25/super-one.git'),
    ])
    await desktopHostActionExecutor({ ...terminalClaim([{ capability: 'agent' }]), sessionRepoIdentity: 'git' + ':https://github.com/WHQ25/super-one' }, new AbortController().signal, 'conn-1')
    expect(routedTerminal.runRoutedTerminalTool).toHaveBeenLastCalledWith(expect.objectContaining({ projectRoot: join(root, 'super-one') }))

    await desktopHostActionExecutor(terminalClaim([{ capability: 'agent' }]), new AbortController().signal, 'conn-1')
    expect(routedTerminal.runRoutedTerminalTool).toHaveBeenLastCalledWith(expect.objectContaining({ projectRoot: null }))
  })

  it('refuses a caller without the agent grant, or one this desktop cannot place in its mesh', async () => {
    const ungranted = await desktopHostActionExecutor(terminalClaim([{ capability: 'browser' }]), new AbortController().signal, 'conn-1')
    expect(ungranted).toEqual({ outcome: 'failed', error: { code: 'forbidden', message: 'not granted: agent' } })

    // Granted, but this desktop is in no mesh that holds the caller.
    const unplaced = await desktopHostActionExecutor(terminalClaim([{ capability: 'agent' }]), new AbortController().signal, 'conn-1')
    expect(unplaced.outcome).toBe('failed')
    expect(routedTerminal.runRoutedTerminalTool).not.toHaveBeenCalled()

    // The caller claims Agent, but this desktop has not granted it.
    await inMeshWithCaller(false)
    const notGrantedHere = await desktopHostActionExecutor(terminalClaim([{ capability: 'agent' }]), new AbortController().signal, 'conn-1')
    expect(notGrantedHere).toEqual({ outcome: 'failed', error: { code: 'forbidden', message: 'not granted: agent' } })
    expect(routedTerminal.runRoutedTerminalTool).not.toHaveBeenCalled()

    // A claim without mesh grants keeps the node-local refusal.
    const plain = await desktopHostActionExecutor(terminalClaim(), new AbortController().signal, 'conn-1')
    expect(plain).toMatchObject({ outcome: 'failed', error: { code: 'failed_precondition' } })
  })
})

describe('device_request_control routed from a mesh member', () => {
  const homes: string[] = []
  afterEach(async () => {
    const { setActiveMeshDomain } = await import('../node-host/mesh-domain-ref')
    setActiveMeshDomain(null)
    mcpSurface.executeSuperoneMcpTool.mockClear()
    envHost.meshMemberLink.mockReset()
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
  })

  const deviceClaim = (meshGrants?: ClaimHostActionResult['meshGrants']) => claimed({
    toolName: 'device_request_control',
    toolGroup: 'superone',
    sessionId: 'node-session',
    args: { device: 'ios-sim:cold', environmentId: 'env-desktop' },
    ...(meshGrants ? { meshGrants } : {}),
  })

  /** The tool asks its caller once, the way `requestDeviceControl` does, and reports what it was told. */
  const askOnce = () => {
    const answers: unknown[] = []
    mcpSurface.executeSuperoneMcpTool.mockImplementationOnce(async () => {
      const { currentCallerConfirm } = await import('../device-agent/caller-confirm')
      const ask = currentCallerConfirm()
      answers.push(ask ? await ask('Let the agent control iPhone 16 (iOS 26.4)?') : 'no confirm')
      return { content: [{ type: 'text' as const, text: '{"controlled":true}' }] }
    })
    return answers
  }

  it('asks on the caller\'s session host, since that session has no chat here to prompt in', async () => {
    await inMeshWith([{ capability: 'device' }], homes)
    const rpc = vi.fn(async () => ({ approved: true }))
    envHost.meshMemberLink.mockReturnValue({ rpc })
    const answers = askOnce()

    const out = await desktopHostActionExecutor(deviceClaim([{ capability: 'device' }]), new AbortController().signal, 'conn-1')

    expect(out.outcome).toBe('succeeded')
    expect(answers).toEqual([{ approved: true }])
    expect(envHost.meshMemberLink).toHaveBeenCalledWith('env-1')
    expect(rpc).toHaveBeenCalledWith('invocation.raiseInteraction', {
      actionId: 'a1',
      question: expect.stringMatching(/^On .+: Let the agent control iPhone 16 \(iOS 26\.4\)\?$/),
    })
  })

  it('approves nothing when the session host is not connected', async () => {
    await inMeshWith([{ capability: 'device' }], homes)
    envHost.meshMemberLink.mockReturnValue(null)
    const answers = askOnce()

    await desktopHostActionExecutor(deviceClaim([{ capability: 'device' }]), new AbortController().signal, 'conn-1')

    expect(answers).toEqual([{ approved: false, reason: 'the session host is not connected' }])
  })

  it('approves nothing when the action ends before the answer, even if a yes arrives late', async () => {
    await inMeshWith([{ capability: 'device' }], homes)
    let answer: (value: { approved: boolean }) => void = () => {}
    envHost.meshMemberLink.mockReturnValue({ rpc: vi.fn(() => new Promise((resolve) => { answer = resolve })) })
    const answers: unknown[] = []
    let asked: () => void = () => {}
    const prompted = new Promise<void>((resolve) => { asked = resolve })
    mcpSurface.executeSuperoneMcpTool.mockImplementationOnce(async () => {
      const { currentCallerConfirm } = await import('../device-agent/caller-confirm')
      const decision = currentCallerConfirm()!('Let the agent control iPhone 16?')
      asked()
      answers.push(await decision)
      return { content: [{ type: 'text' as const, text: '{}' }] }
    })
    const abort = new AbortController()
    const out = desktopHostActionExecutor(deviceClaim([{ capability: 'device' }]), abort.signal, 'conn-1')
    await prompted
    abort.abort()
    answer({ approved: true })
    await out
    await vi.waitFor(() => expect(answers).toEqual([{ approved: false, reason: 'the action ended before the answer' }]))
  })

  it('leaves a call from the session\'s own controller to prompt in its chat here', async () => {
    const answers = askOnce()

    await desktopHostActionExecutor(deviceClaim(), new AbortController().signal, 'conn-1')

    expect(answers).toEqual(['no confirm'])
    expect(envHost.meshMemberLink).not.toHaveBeenCalled()
  })
})
