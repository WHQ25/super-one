/**
 * The pushed session stream end to end: a real CLI node runtime (WebSocket,
 * SQLite, pairing) and the desktop's own connection manager and gateway, with
 * a reader that opens a session at `session.load` and reduces the pushed
 * stream as the chat does.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyEventToSession, createDefaultChatCoreSession, createStreamingToolInputStore, defaultChatCorePorts, type ChatCoreSession } from '@superone/chat-core'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import type { EnvironmentGateway } from '@superone/shared/environment'
import { createNodeSessionEventMapper } from '@superone/shared/node-session-event-map'
import { RemoteSessionFeed } from './remote-session-feed'
import { loadRemoteTranscriptWindow, presentDesktopWindowPatch } from './remote-transcript-window'
import { TranscriptWindowSync } from '@superone/shared/transcript-window/window-sync'
import { desktopWindowHolder, TRANSCRIPT_WINDOW_METHOD, type TranscriptWindowResult } from '@superone/shared/environment/transcript-window'
import { applyWindowResult, windowLookup } from '@superone/shared/transcript-window/window-store'

const electron = vi.hoisted(() => ({ store: new Map<string, string>() }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => { const id = `b-${electron.store.size}`; electron.store.set(id, s); return Buffer.from(id) },
    decryptString: (buf: Buffer) => { const v = electron.store.get(buf.toString()); if (v === undefined) throw new Error('missing'); return v },
  },
}))

import { startNodeRuntime, type NodeRuntime } from '../../../../../apps/cli/src/runtime'
import { createSimulatedTurnRunner, type TurnRunner } from '@superone/runtime/session'
import { NodeConnectionManager } from './node-connection-manager'
import { NodeCredentialStore } from './node-credential-store'
import { createMemberRpcRouter } from '@superone/runtime/mesh/member-router'
import { phoneDomain } from '../node-host/phone-endpoint-test-fixtures'
import { encryptedPhone } from '../node-host/encrypted-phone-test-fixtures'
import type { SessionLoadResult, SessionStreamFrame } from '@superone/shared/environment'

const dirs: string[] = []
const runtimes: NodeRuntime[] = []
const managers: NodeConnectionManager[] = []
const aborts: AbortController[] = []
const cleanup: Array<() => void> = []

afterEach(async () => {
  while (cleanup.length) cleanup.pop()!()
  for (const abort of aborts.splice(0)) abort.abort()
  for (const manager of managers.splice(0)) manager.disconnectAll()
  while (runtimes.length) await runtimes.pop()!.stop().catch(() => {})
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  electron.store.clear()
})

const tmp = (prefix: string) => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir }

async function bootNode(runner: Parameters<typeof createSimulatedTurnRunner>[0], nodeHome = tmp('stream-node-'), bindPort = 0) {
  const runtime = await startNodeRuntime({ nodeHome, bindHost: '127.0.0.1', bindPort, turnRunner: createSimulatedTurnRunner(runner), simulatedHarness: true })
  runtimes.push(runtime)
  return runtime
}

async function pairDesktop(runtime: NodeRuntime, label: string) {
  const manager = new NodeConnectionManager({ credentialStore: new NodeCredentialStore(tmp('stream-desktop-')) })
  managers.push(manager)
  const { connectionId, descriptor } = await manager.pairAndConnect({ baseUrl: runtime.server.url, pairingToken: runtime.auth.createPairingToken().token, label })
  return { manager, connectionId, environmentId: descriptor.environmentId, gateway: manager.getGateway(descriptor.environmentId)! as EnvironmentGateway }
}

async function newSession(gateway: EnvironmentGateway, environmentId: string) {
  const path = tmp('stream-project-')
  const project = await gateway.openProject!(path)
  const { sessionId } = await gateway.sessions.create({ project: { environmentId, projectId: project.projectId }, providerId: 'codex' })
  return { environmentId, sessionId, path: project.path }
}

/** Opens a session at its snapshot and keeps reducing its pushed stream, as the chat does. */
async function openReader(gateway: EnvironmentGateway, ref: { environmentId: string; sessionId: string }, beforeSubscribe?: () => Promise<void>) {
  const load = () => gateway.sessions.load!({ session: ref, limit: 200 })
  const loaded = await load()
  await beforeSubscribe?.()
  const ports = { ...defaultChatCorePorts, streaming: createStreamingToolInputStore() }
  const mapper = createNodeSessionEventMapper({ sessionId: ref.sessionId, projectPath: 'p', providerId: 'codex', skipUserMessage: false })
  const reader = {
    state: { ...createDefaultChatCoreSession(), ...loaded.state, messages: loaded.messages } as ChatCoreSession,
    barrier: loaded.cursor.version,
    resnapshots: 0,
    events: 0,
  }
  let reloading: Promise<void> | null = null
  const abort = new AbortController()
  aborts.push(abort)
  void (async () => {
    for await (const envelope of gateway.subscribeEvents({
      environmentId: ref.environmentId, afterSequence: loaded.cursor.sequence, epoch: loaded.cursor.epoch,
      versions: { [ref.sessionId]: loaded.cursor.version }, topics: [{ kind: 'session', environmentId: ref.environmentId, sessionId: ref.sessionId }], signal: abort.signal,
      onResnapshot: () => {
        reader.resnapshots++
        reloading = load().then((fresh) => {
          reader.state = { ...createDefaultChatCoreSession(), ...fresh.state, messages: fresh.messages } as ChatCoreSession
          reader.barrier = fresh.cursor.version
        })
      },
    })) {
      if (reloading) { await reloading; reloading = null }
      if ((envelope.sessionVersion ?? Infinity) <= reader.barrier) continue
      reader.events++
      for (const event of mapper.map(envelope)) reader.state = { ...reader.state, ...applyEventToSession(reader.state, event, ports) }
    }
  })().catch(() => {})
  return { reader, load }
}

/** What the chat shows of a transcript. */
const view = (messages: ChatMessage[]) => messages.map((m) => [m.role, m.status, m.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('')])

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  // A check that reads the node fails while it redials: not yet.
  while (!(await Promise.resolve().then(check).catch(() => false))) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

async function send(gateway: EnvironmentGateway, ref: { environmentId: string; sessionId: string }, text: string, lease?: { leaseId: string; generation: string }) {
  const control = lease ?? await gateway.sessions.acquireControl({ resource: ref, ttlMs: 60_000 })
  await gateway.sessions.send({ session: ref, leaseId: control.leaseId, generation: control.generation, text, clientMessageId: `u-${text}` })
  return control
}

/**
 * Structured agent events, as the production harnesses stream: a held window
 * carries them as patches. The turn streams half of `chunks`, then waits
 * (bounded) for `resume`.
 */
const structuredTurn = (chunks: string[], resume: Promise<void>): TurnRunner => async ({ messageId, onAgentEvent }) => {
  onAgentEvent?.({ type: 'message_start', message: { id: messageId!, role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'claude' } })
  for (const [i, text] of chunks.entries()) {
    if (i === chunks.length / 2) await Promise.race([resume, new Promise((r) => setTimeout(r, 10_000))])
    await new Promise((r) => setTimeout(r, 40))
    onAgentEvent?.({ type: 'content_delta', messageId: messageId!, delta: { type: 'text', text } })
  }
  onAgentEvent?.({ type: 'message_complete', messageId: messageId! })
  return { finalText: chunks.join(''), providerResume: null }
}

describe('pushed session stream against a node', () => {
  it("shows another client's turn in an open idle session, without polling or a rehydrate", async () => {
    const runtime = await bootNode({ chunks: ['one ', 'two ', 'three'], delayMs: 20 })
    const watcher = await pairDesktop(runtime, 'watching desktop')
    const driver = await pairDesktop(runtime, 'driving desktop')
    const ref = await newSession(watcher.gateway, watcher.environmentId)
    const { reader, load } = await openReader(watcher.gateway, ref)

    await send(driver.gateway, ref, 'hi')
    await until(async () => (await load()).state.status === 'idle' && reader.state.messages.some((m) => m.role === 'assistant' && m.status === 'complete'))

    expect(view(reader.state.messages)).toEqual(view((await load()).messages))
    expect(view(reader.state.messages).at(-1)).toEqual(['assistant', 'complete', 'one two three'])
    expect(reader.resnapshots).toBe(0)
  })

  it('resumes across a dropped connection mid-turn and ends with the complete ordered transcript', async () => {
    const runtime = await bootNode({ chunks: Array.from({ length: 12 }, (_, i) => `c${i} `), delayMs: 60 })
    const desktop = await pairDesktop(runtime, 'desktop')
    const ref = await newSession(desktop.gateway, desktop.environmentId)
    const { reader, load } = await openReader(desktop.gateway, ref)

    await send(desktop.gateway, ref, 'go')
    await until(() => reader.state.messages.some((m) => m.role === 'assistant' && m.content.length > 0))
    // The socket drops as on a network loss; the supervisor redials.
    ;(desktop.manager.getClient(desktop.connectionId) as unknown as { ws: { terminate(): void } }).ws.terminate()

    await until(async () => (await load()).state.status === 'idle', 15_000)
    await until(() => reader.state.messages.at(-1)?.status === 'complete', 15_000)
    expect(view(reader.state.messages)).toEqual(view((await load()).messages))
    expect(view(reader.state.messages).at(-1)?.[2]).toBe(Array.from({ length: 12 }, (_, i) => `c${i} `).join(''))
  })

  it('resumes a reader whose missed events were committed away, through a snapshot', async () => {
    const runtime = await bootNode({ chunks: ['a ', 'b ', 'c'], delayMs: 20 })
    const desktop = await pairDesktop(runtime, 'desktop')
    const ref = await newSession(desktop.gateway, desktop.environmentId)
    // The reader read the session, then lost its connection for the whole turn.
    const { reader, load } = await openReader(desktop.gateway, ref, async () => {
      await send(desktop.gateway, ref, 'go')
      await until(async () => (await desktop.gateway.sessions.load!({ session: ref })).state.status === 'idle'
        && (await desktop.gateway.sessions.load!({ session: ref })).messages.some((m) => m.role === 'assistant' && m.status === 'complete'))
    })

    await until(() => reader.resnapshots > 0 && reader.state.messages.at(-1)?.status === 'complete')
    expect(view(reader.state.messages)).toEqual(view((await load()).messages))
  })

  it('keeps a routed phone whole across a dropped upstream, and holds the session for one phone at a time', async () => {
    const runtime = await bootNode({ chunks: Array.from({ length: 10 }, (_, i) => `p${i} `), delayMs: 40 })
    const desktop = await pairDesktop(runtime, 'desktop')
    const ref = await newSession(desktop.gateway, desktop.environmentId)
    const client = desktop.manager.getClient(desktop.connectionId)!
    const feed = new RemoteSessionFeed({ head: () => desktop.gateway.eventHeadSequence(),
      subscribe: (afterSequence, signal, handlers) => desktop.gateway.subscribeEvents({ environmentId: ref.environmentId,
        afterSequence, signal, topics: handlers.interest.current(), ...handlers }) }, ref.environmentId)
    cleanup.push(() => feed.close())
    const router = createMemberRpcRouter(() => ({ environmentId: ref.environmentId, client,
      follow: (input, handlers) => feed.followTopics(input, handlers, () => client.rpc<SessionStreamFrame>('topic.catchUp', input, ref.environmentId)) }), { pairedClients: true })
    const root = phoneDomain(cleanup, { rpcRouter: router })
    const lost = vi.fn()
    const ports = { ...defaultChatCorePorts, streaming: createStreamingToolInputStore() }
    let phoneState = createDefaultChatCoreSession()
    const sent: AgentEvent[] = []
    let resnapshots = 0
    let recovery: Promise<void> | undefined
    const load = () => a.rpc<SessionLoadResult>('session.load', { sessionId: ref.sessionId, limit: 200 }, { environmentId: ref.environmentId })
    const follow = (loaded: SessionLoadResult) => a.followSession({ session: ref, projectPath: ref.path, provider: 'codex', cursor: loaded.cursor })
    const a: Awaited<ReturnType<typeof encryptedPhone>> = await encryptedPhone(cleanup, root.domain, 'relay', 'phone-a', [], {
      onControlLost: lost,
      onEvents: batch => {
        for (const value of batch) {
          const event = value as AgentEvent
          sent.push(event)
          phoneState = { ...phoneState, ...applyEventToSession(phoneState, event, ports) }
        }
      },
      onSessionRecovery: () => {
        if (recovery) return
        resnapshots++
        recovery = load().then(async fresh => {
          phoneState = { ...createDefaultChatCoreSession(), ...fresh.state, messages: fresh.messages }
          await follow(fresh)
        }).finally(() => { recovery = undefined })
        void recovery.catch(() => {})
      },
    })
    const lostB = vi.fn()
    const b = await encryptedPhone(cleanup, root.domain, 'lan', 'phone-b', [], { onControlLost: lostB })
    await a.acquireControl(ref)
    await expect(b.acquireControl(ref)).rejects.toMatchObject({ code: 'failed_precondition' })
    const opened = await load()
    phoneState = { ...createDefaultChatCoreSession(), ...opened.state, messages: opened.messages }
    await follow(opened)
    await a.controlledRpc(ref, 'session.send', { text: 'go', clientMessageId: 'u-go' })
    await until(() => sent.some(event => event.type === 'content_delta'))
    ;(client as unknown as { ws: { terminate(): void } }).ws.terminate()

    const phone = () => phoneState.messages.filter(m => m.role === 'assistant')
    const assistants = async () => (await desktop.gateway.sessions.load!({ session: ref, limit: 200 })).messages.filter(m => m.role === 'assistant')
    await until(async () => (await assistants()).at(-1)?.status === 'complete' && phone().at(-1)?.status === 'complete', 15_000)
    expect(view(phone())).toEqual(view(await assistants()))
    expect(resnapshots).toBeGreaterThan(0)
    expect(sent.some(event => event.type === 'status_change' && event.status === 'error')).toBe(false)

    await router.releaseSessions(ref.sessionId)
    expect(lost).toHaveBeenCalledTimes(1)
    await expect(a.controlledRpc(ref, 'session.send', { text: 'kicked' })).rejects.toMatchObject({ code: 'lease_required' })
    await expect(b.acquireControl(ref)).resolves.toMatchObject({ delegate: 'phone:phone-b' })
    const lostAtNode = vi.fn()
    client.onControlLost(lostAtNode)
    runtime.leases.revoke(ref)
    await until(() => lostAtNode.mock.calls.length === 1)
    await until(() => lostB.mock.calls.length === 1)
    await expect(b.controlledRpc(ref, 'session.send', { text: 'node revoked' })).rejects.toMatchObject({ code: 'lease_required' })
    await a.stopSession()
  }, 25_000)

  it('after a node restart mid-turn reads the interruption and the cleared prompt, signalled by the new epoch', async () => {
    const nodeHome = tmp('stream-restart-')
    const first = await bootNode({ requestPermission: true }, nodeHome)
    const port = Number(new URL(first.server.url).port)
    const desktop = await pairDesktop(first, 'desktop')
    const ref = await newSession(desktop.gateway, desktop.environmentId)
    const { reader, load } = await openReader(desktop.gateway, ref)

    await send(desktop.gateway, ref, 'needs approval')
    await until(() => reader.state.pendingPermissions.length === 1)
    await first.stop()
    runtimes.splice(runtimes.indexOf(first), 1)
    await bootNode({ requestPermission: true }, nodeHome, port)

    await until(() => reader.resnapshots > 0, 20_000)
    await until(() => reader.state.status === 'idle' && reader.state.pendingPermissions.length === 0)
    const fresh = await load()
    expect(fresh.state).toMatchObject({ status: 'idle', pendingPermissions: [] })
    expect(view(reader.state.messages)).toEqual(view(fresh.messages))
    expect(reader.state.messages.some((m) => m.status === 'streaming')).toBe(false)
  })

  it('ends two phones and the window racing on a session with one holder', async () => {
    const runtime = await bootNode({})
    const desktop = await pairDesktop(runtime, 'desktop')
    const other = await pairDesktop(runtime, 'other desktop')
    const ref = await newSession(desktop.gateway, desktop.environmentId)
    const acquire = (gateway: EnvironmentGateway, input: { delegate?: string; yields?: boolean }) =>
      gateway.sessions.acquireControl({ resource: ref, ttlMs: 60_000, ...input }).then(() => 'held', (err: { code?: string }) => err.code ?? 'error')

    expect(await acquire(desktop.gateway, { yields: true })).toBe('held')
    const results = await Promise.all([acquire(desktop.gateway, { delegate: 'phone-a' }), acquire(desktop.gateway, { delegate: 'phone-b' })])
    expect(results.sort()).toEqual(['failed_precondition', 'held'])
    expect(await acquire(desktop.gateway, { yields: true })).toBe('failed_precondition')
    expect(await acquire(other.gateway, { yields: true })).toBe('failed_precondition')
  })

  it('holds a desktop transcript window across a dropped connection mid-turn', async () => {
    // Structured agent events, as the production harnesses stream: a held window carries them as patches.
    const chunks = Array.from({ length: 12 }, (_, i) => `w${i} `)
    // The turn streams half, then waits (bounded) for the window read after the drop.
    let reread!: () => void
    const rereadDone = new Promise<void>((resolve) => { reread = resolve })
    const runtime = await startNodeRuntime({ nodeHome: tmp('stream-node-'), bindHost: '127.0.0.1', bindPort: 0, turnRunner: structuredTurn(chunks, rereadDone), simulatedHarness: true })
    runtimes.push(runtime)
    const desktop = await pairDesktop(runtime, 'desktop')
    const ref = await newSession(desktop.gateway, desktop.environmentId)
    const feed = new RemoteSessionFeed({ head: () => desktop.gateway.eventHeadSequence(),
      subscribe: (afterSequence, signal, handlers) => desktop.gateway.subscribeEvents({ environmentId: ref.environmentId,
        afterSequence, signal, topics: handlers.interest.current(), ...handlers }) }, ref.environmentId)
    cleanup.push(() => feed.close())
    // What main holds of the chat's window, read and patched as the environment host does.
    const holder = desktopWindowHolder(ref.sessionId)
    let sync: TranscriptWindowSync | null = null
    let resyncs = 0
    let patchesAfterResync = 0
    let mismatches = 0
    const read = async () => {
      const loaded = await loadRemoteTranscriptWindow((request) => desktop.gateway.sessions.transcriptWindow!({ session: ref, ...request }), sync, { sessionId: ref.sessionId })
      sync = loaded.held
      return loaded.snapshot.cursor.version
    }
    const mapper = createNodeSessionEventMapper({ sessionId: ref.sessionId, projectPath: 'p', providerId: 'claude', skipUserMessage: false })
    const unfollow = await feed.follow(ref.sessionId, {
      event: (envelope) => {
        for (const event of mapper.map(envelope)) {
          if (event.type !== 'transcript_window' || event.holder !== holder || !sync) continue
          if (!presentDesktopWindowPatch(sync, event)) mismatches++
          else if (resyncs > 0) patchesAfterResync++
        }
      },
      end: () => {},
      resync: () => { resyncs++; void read().then(reread) },
    }, read)
    cleanup.push(unfollow)

    await send(desktop.gateway, ref, 'go')
    await until(() => sync!.messages().some((m) => m.role === 'assistant' && view([m])[0][2] === chunks.slice(0, chunks.length / 2).join('')))
    // The socket drops as on a network loss; the node forgets this socket's windows.
    ;(desktop.manager.getClient(desktop.connectionId) as unknown as { ws: { terminate(): void } }).ws.terminate()

    await until(async () => (await desktop.gateway.sessions.load!({ session: ref })).state.status === 'idle', 20_000)
    await until(() => view(sync!.messages()).at(-1)?.[2] === chunks.join(''), 5_000).catch(() => {})
    expect(resyncs).toBeGreaterThan(0)
    expect(patchesAfterResync).toBeGreaterThan(0)
    expect(mismatches).toBe(0)
    expect(view(sync!.messages())).toEqual(view((await desktop.gateway.sessions.load!({ session: ref, limit: 200 })).messages))
  }, 25_000)

  it('holds a routed phone transcript window across a dropped upstream mid-turn', async () => {
    const chunks = Array.from({ length: 12 }, (_, i) => `r${i} `)
    // The turn streams half, then waits (bounded) for the phone's window read after the drop.
    let reread!: () => void
    const rereadDone = new Promise<void>((resolve) => { reread = resolve })
    const runtime = await startNodeRuntime({ nodeHome: tmp('stream-node-'), bindHost: '127.0.0.1', bindPort: 0, turnRunner: structuredTurn(chunks, rereadDone), simulatedHarness: true })
    runtimes.push(runtime)
    const desktop = await pairDesktop(runtime, 'desktop')
    const ref = await newSession(desktop.gateway, desktop.environmentId)
    const client = desktop.manager.getClient(desktop.connectionId)!
    const feed = new RemoteSessionFeed({ head: () => desktop.gateway.eventHeadSequence(),
      subscribe: (afterSequence, signal, handlers) => desktop.gateway.subscribeEvents({ environmentId: ref.environmentId,
        afterSequence, signal, topics: handlers.interest.current(), ...handlers }) }, ref.environmentId)
    cleanup.push(() => feed.close())
    const router = createMemberRpcRouter(() => ({ environmentId: ref.environmentId, client,
      follow: (input, handlers) => feed.followTopics(input, handlers, () => client.rpc<SessionStreamFrame>('topic.catchUp', input, ref.environmentId)) }), { pairedClients: true })
    const root = phoneDomain(cleanup, { rpcRouter: router })
    // What the phone holds of its window, read and patched as the phone chat does.
    let sync: TranscriptWindowSync | null = null
    let recoveries = 0
    let patchesAfterRecovery = 0
    let mismatches = 0
    let recovery: Promise<void> | undefined
    const read = async () => {
      const loaded = await a.rpc<TranscriptWindowResult>(TRANSCRIPT_WINDOW_METHOD, { sessionId: ref.sessionId, folds: true }, { environmentId: ref.environmentId })
      const applied = applyWindowResult(null, loaded, windowLookup(sync?.current ?? null), 'replace')
      if (applied.missing.length) throw new Error('window missing bodies')
      if (sync) sync.replace(applied.state)
      else sync = new TranscriptWindowSync(applied.state)
      await a.followSession({ session: ref, projectPath: ref.path, provider: 'claude', cursor: loaded.cursor })
    }
    const a: Awaited<ReturnType<typeof encryptedPhone>> = await encryptedPhone(cleanup, root.domain, 'relay', 'phone-a', [], {
      onEvents: batch => {
        for (const value of batch) {
          const event = value as AgentEvent
          if (event.type !== 'transcript_window' || !sync) continue
          if (!sync.applyPatch(event.patch)) mismatches++
          else if (recoveries > 0) patchesAfterRecovery++
        }
      },
      // A recover frame: the phone reads its window again, as its restore does.
      onSessionRecovery: () => {
        if (recovery) return
        recoveries++
        recovery = read().then(reread).finally(() => { recovery = undefined })
        void recovery.catch(() => {})
      },
    })
    await read()
    await a.acquireControl(ref)
    await a.controlledRpc(ref, 'session.send', { text: 'go', clientMessageId: 'u-go' })
    const half = chunks.slice(0, chunks.length / 2).join('')
    await until(() => sync!.messages().some((m) => m.role === 'assistant' && view([m])[0][2] === half))
    // The upstream drops as on a network loss; the node forgets the phone's window on that socket.
    ;(client as unknown as { ws: { terminate(): void } }).ws.terminate()

    await until(async () => (await desktop.gateway.sessions.load!({ session: ref })).state.status === 'idle', 20_000)
    await until(() => view(sync!.messages()).at(-1)?.[2] === chunks.join(''), 5_000).catch(() => {})
    expect(recoveries).toBeGreaterThan(0)
    expect(patchesAfterRecovery).toBeGreaterThan(0)
    expect(mismatches).toBe(0)
    expect(view(sync!.messages())).toEqual(view((await desktop.gateway.sessions.load!({ session: ref, limit: 200 })).messages))
    await a.stopSession()
  }, 25_000)
})
