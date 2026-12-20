import { runWindowControl, runFencedSessionControl, runHostReaction } from './control-context'
import { admitUrgentTaskNotification } from './urgent-task-notification'
import { controlLeaseAuthority, acquirePhoneControl } from '../control-lease.test-fixtures'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage, SendMessageRequest } from '@superone/shared/agent-types'
import type { SessionStateChange } from './types'

vi.mock('../logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}))

vi.mock('../sandbox-platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sandbox-platform')>()),
  // The suite runs on Linux in CI, where the default is 'off'; these tests
  // describe Session on a platform where the sandbox is always available.
  getSandboxCapability: () => ({ supportLevel: 'always', platform: 'darwin', defaultMode: 'on' }),
}))

const traceMock = vi.fn()
vi.mock('../agent/event-trace', () => ({
  trace: (...args: unknown[]) => traceMock(...args),
}))

const resolveConfigConfirmMock = vi.fn(() => false)
const rejectConfigConfirmMock = vi.fn(() => false)
vi.mock('../mcp/config-tools', () => ({
  resolveConfigConfirm: (...args: unknown[]) => resolveConfigConfirmMock(...args),
  rejectConfigConfirm: (...args: unknown[]) => rejectConfigConfirmMock(...args),
}))

const resolveVideoConfirmMock = vi.fn(() => false)
const rejectVideoConfirmMock = vi.fn(() => false)
vi.mock('../mcp/media-tools', () => ({
  resolveVideoConfirm: (...args: unknown[]) => resolveVideoConfirmMock(...args),
  rejectVideoConfirm: (...args: unknown[]) => rejectVideoConfirmMock(...args),
}))

vi.mock('../mcp/miniapp-call-confirm', () => ({
  resolveMiniappCallConfirm: () => false,
  rejectMiniappCallConfirm: () => false,
}))

const resolveWebmcpTrustConfirmMock = vi.fn(() => false)
const rejectWebmcpTrustConfirmMock = vi.fn(() => false)
vi.mock('../mcp/browser-webmcp-confirm', () => ({
  resolveWebmcpTrustConfirm: (...args: unknown[]) => resolveWebmcpTrustConfirmMock(...args),
  rejectWebmcpTrustConfirm: (...args: unknown[]) => rejectWebmcpTrustConfirmMock(...args),
}))

const resolveComputerUseGrantMock = vi.fn(() => false)
const rejectComputerUseGrantMock = vi.fn(() => false)
vi.mock('../computer-use/grant-request', () => ({
  resolveComputerUseGrant: (...args: unknown[]) => resolveComputerUseGrantMock(...args),
  rejectComputerUseGrant: (...args: unknown[]) => rejectComputerUseGrantMock(...args),
}))

vi.mock('./session-collaboration-confirm', () => ({
  resolveSessionAgentsConfirm: () => false,
  rejectSessionAgentsConfirm: () => false,
}))

const notifySessionRecapForegroundMock = vi.fn()
const notifySessionRecapSessionRemovedMock = vi.fn()
vi.mock('../acp/acp-recap-focus', () => ({
  notifySessionRecapForeground: (...args: unknown[]) => notifySessionRecapForegroundMock(...args),
  notifySessionRecapSessionRemoved: (...args: unknown[]) => notifySessionRecapSessionRemovedMock(...args),
  notifySessionRecapReceived: vi.fn(),
}))

import { resolveSendModelMetadata, Session, type SessionConstructorOptions } from './session'
import { SessionWorktreeRemovedError } from './types'

import { FakeBackend } from './session-test-backend'

const sessionAuthorities = new WeakMap<Session, NonNullable<SessionConstructorOptions['leaseAuthority']>>()
function grantPhone(session: Session, deviceId: string) { return acquirePhoneControl(sessionAuthorities.get(session)!, session.id, deviceId) }

function makeSession(overrides: Partial<SessionConstructorOptions> = {}): { session: Session; backend: FakeBackend } {
  const backend = new FakeBackend()
  const authority = overrides.leaseAuthority ?? controlLeaseAuthority()
  const session = new Session({
    leaseAuthority: authority,
    id: 'sess-1',
    projectPath: '/tmp/proj',
    cwd: '/tmp/proj',
    providerId: 'claude-base',
    harnessId: 'claude',
    providerConfig: { apiKey: 'sk-x' },
    backend,
    ...overrides,
  })
  sessionAuthorities.set(session, authority)
  return { session, backend }
}

describe('Session.respondToPermission host confirms', () => {
  beforeEach(() => {
    resolveConfigConfirmMock.mockReset().mockReturnValue(false)
    rejectConfigConfirmMock.mockReset().mockReturnValue(false)
    resolveVideoConfirmMock.mockReset().mockReturnValue(false)
    rejectVideoConfirmMock.mockReset().mockReturnValue(false)
    resolveWebmcpTrustConfirmMock.mockReset().mockReturnValue(false)
    rejectWebmcpTrustConfirmMock.mockReset().mockReturnValue(false)
    resolveComputerUseGrantMock.mockReset().mockReturnValue(false)
    rejectComputerUseGrantMock.mockReset().mockReturnValue(false)
  })

  it('resolves computer_use_grant before backends so Cursor/DeepSeek unblock computer_* tools', () => {
    const { session, backend } = makeSession({ harnessId: 'cursor' as never })
    resolveComputerUseGrantMock.mockReturnValue(true)

    const handled = session.respondToPermission('cugrant_1', true, true)

    expect(handled).toBe(true)
    expect(resolveComputerUseGrantMock).toHaveBeenCalledWith('cugrant_1', true, true)
    expect(backend.respondToPermissionCalls).toHaveLength(0)
  })

  it('rejects computer_use_grant on cancel without reaching the backend', () => {
    const { session, backend } = makeSession({ harnessId: 'cursor' as never })
    rejectComputerUseGrantMock.mockReturnValue(true)

    const handled = session.respondToPermission('cugrant_2', false, undefined, undefined, undefined, 'cancel')

    expect(handled).toBe(true)
    expect(rejectComputerUseGrantMock).toHaveBeenCalledWith('cugrant_2', 'User cancelled')
    expect(backend.respondToPermissionCalls).toHaveLength(0)
  })

  it('resolves config_confirm before backends so OpenCode/ACP unblocks config_apply', () => {
    const { session, backend } = makeSession({ harnessId: 'opencode' as never })
    const formAnswers = { configJson: '{"mermaidLightTheme":"forest"}' }
    resolveConfigConfirmMock.mockReturnValue(true)

    const handled = session.respondToPermission('configconfirm_1', true, undefined, undefined, undefined, undefined, formAnswers)

    expect(handled).toBe(true)
    expect(resolveConfigConfirmMock).toHaveBeenCalledWith('configconfirm_1', 'accept', formAnswers)
    expect(backend.respondToPermissionCalls).toHaveLength(0)
  })

  it('rejects config_confirm on cancel without reaching the backend', () => {
    const { session, backend } = makeSession()
    rejectConfigConfirmMock.mockReturnValue(true)

    const handled = session.respondToPermission('configconfirm_2', false, undefined, undefined, undefined, 'cancel')

    expect(handled).toBe(true)
    expect(rejectConfigConfirmMock).toHaveBeenCalledWith('configconfirm_2', 'User cancelled')
    expect(backend.respondToPermissionCalls).toHaveLength(0)
  })

  it('forwards the WebMCP trust scope to the confirm before reaching the backend', () => {
    const { session, backend } = makeSession({ harnessId: 'opencode' as never })
    resolveWebmcpTrustConfirmMock.mockReturnValue(true)

    const handled = session.respondToPermission(
      'webmcpcall_1',
      true,
      false,
      'approved',
      undefined,
      undefined,
      { scope: 'session' },
    )

    expect(handled).toBe(true)
    // The scope only exists in formAnswers, so dropping it here would silently downgrade
    // "trust in this chat" into a persisted, site-wide decision.
    expect(resolveWebmcpTrustConfirmMock).toHaveBeenCalledWith(
      'webmcpcall_1',
      'accept',
      false,
      'approved',
      { scope: 'session' },
    )
    expect(backend.respondToPermissionCalls).toHaveLength(0)
  })

  it('rejects WebMCP confirm on cancel without reaching the backend', () => {
    const { session, backend } = makeSession()
    rejectWebmcpTrustConfirmMock.mockReturnValue(true)

    const handled = session.respondToPermission(
      'webmcpcall_2',
      false,
      undefined,
      'closed prompt',
      undefined,
      'cancel',
    )

    expect(handled).toBe(true)
    expect(rejectWebmcpTrustConfirmMock).toHaveBeenCalledWith('webmcpcall_2', 'closed prompt')
    expect(backend.respondToPermissionCalls).toHaveLength(0)
  })

  it('falls through to the backend when no host confirm matches', () => {
    const { session, backend } = makeSession()
    backend.respondToPermissionResult = true

    const handled = session.respondToPermission('perm-1', true)

    expect(handled).toBe(true)
    expect(backend.respondToPermissionCalls).toEqual([{ requestId: 'perm-1', allow: true, formAnswers: undefined }])
  })
})

describe('Session interaction resolution', () => {
  function resolutions(session: Session): AgentEvent[] {
    const seen: AgentEvent[] = []
    session.on((event) => { if (event.type === 'interaction_resolved') seen.push(event) })
    return seen
  }

  it('announces a handled permission response once, for every caller', () => {
    const { session, backend } = makeSession()
    backend.respondToPermissionResult = true
    const seen = resolutions(session)

    session.respondToPermission('perm-1', true)

    expect(seen).toEqual([expect.objectContaining({ interactionType: 'permission', requestId: 'perm-1', sessionId: 'sess-1' })])
  })

  it('announces nothing when no handler took the permission response', () => {
    const { session } = makeSession()
    const seen = resolutions(session)

    expect(session.respondToPermission('perm-orphan', true)).toBe(false)

    expect(seen).toEqual([])
  })

  it('keeps the backend announcement and drops the duplicate, before or after the response returns', () => {
    const { session, backend } = makeSession()
    const seen = resolutions(session)
    backend.respondToQuestion = () => backend.emit({ type: 'interaction_resolved', interactionType: 'question', requestId: 'q-sync' })

    session.respondToQuestion('q-sync', { a: 'b' })
    session.respondToPlanApproval('plan-late', true)
    backend.emit({ type: 'interaction_resolved', interactionType: 'plan_approval', requestId: 'plan-late', approved: true })

    expect(seen.map((e) => (e as { requestId: string }).requestId)).toEqual(['q-sync', 'plan-late'])
  })

  it('announces question dismissal and plan outcome with its feedback', () => {
    const { session } = makeSession()
    const seen = resolutions(session)

    session.dismissQuestion('q-1')
    session.respondToPlanApproval('plan-1', false, 'looks risky')

    expect(seen).toEqual([
      expect.objectContaining({ interactionType: 'question', requestId: 'q-1' }),
      expect.objectContaining({ interactionType: 'plan_approval', requestId: 'plan-1', approved: false, feedback: 'looks risky' }),
    ])
  })

  it('announces again when a request reuses a resolved id', () => {
    const { session } = makeSession()
    const seen = resolutions(session)

    session.dismissQuestion('q-1')
    session.emitHostEvent({ type: 'ask_user_question', request: { requestId: 'q-1', questions: [] } } as unknown as AgentEvent)
    session.dismissQuestion('q-1')

    expect(seen).toHaveLength(2)
  })
})

describe('Session state machine', () => {
  let session: Session
  let backend: FakeBackend

  beforeEach(() => {
    ({ session, backend } = makeSession())
  })

  it('starts in idle status', () => {
    expect(session.snapshot.status).toBe('idle')
  })

  it('send() transitions idle → starting → streaming → ended', async () => {
    const states: string[] = []
    states.push(session.snapshot.status)

    const sendPromise = session.send({ content: 'hi' })
    await new Promise((r) => setTimeout(r, 0))
    states.push(session.snapshot.status)
    expect(backend.started).toBe(true)
    expect(backend.sendCalls).toHaveLength(1)

    backend.resolveSend?.()
    await sendPromise
    states.push(session.snapshot.status)

    expect(states).toEqual(['idle', 'streaming', 'ended'])
  })

  it('second send() reuses the started backend (no re-start)', async () => {
    const first = session.send({ content: 'a' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await first

    backend.started = false
    const second = session.send({ content: 'b' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.started).toBe(false)
    expect(backend.sendCalls).toHaveLength(2)

    backend.resolveSend?.()
    await second
  })

  it('syncs title changes only after the backend has started', async () => {
    session.setTitle('Before start', 'user')
    expect(backend.setTitleCalls).toEqual([])

    const send = session.send({ content: 'start' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    backend.resolveSend?.()
    await send

    session.setTitle('After start', 'agent')
    await vi.waitFor(() => expect(backend.setTitleCalls).toEqual(['After start']))
  })

  it('interrupt() during streaming transitions streaming → interrupting → ended', async () => {
    const sendPromise = session.send({ content: 'x' })
    await new Promise((r) => setTimeout(r, 0))
    expect(session.snapshot.status).toBe('streaming')

    const interruptPromise = session.interrupt()
    await new Promise((r) => setTimeout(r, 0))
    expect(session.snapshot.status).toBe('interrupting')

    backend.resolveInterrupt?.()
    backend.resolveSend?.()
    await Promise.all([sendPromise, interruptPromise])
    expect(session.snapshot.status).toBe('ended')
    expect(backend.interruptCalls).toBe(1)
  })

  it('keeps Stop pending after cancellation delivery until the backend reports a terminal event', async () => {
    backend.emit({ type: 'message_start', message: { id: 'live', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' } })
    let stopped = false
    const stop = session.interrupt().then(() => { stopped = true })
    backend.resolveInterrupt?.()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(stopped).toBe(false)
    expect(session.isStreaming()).toBe(true)
    backend.emit({ type: 'message_interrupted', messageId: 'live' })
    await stop
    expect(stopped).toBe(true)
  })

  it('reports an unconfirmed stop instead of inventing idle when no terminal event arrives', async () => {
    vi.useFakeTimers()
    backend.emit({ type: 'message_start', message: { id: 'live', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' } })
    try {
      const stop = session.interrupt()
      const rejected = expect(stop).rejects.toThrow('not confirmed')
      backend.resolveInterrupt?.()
      await vi.advanceTimersByTimeAsync(12_000)
      await rejected
      expect(session.isStreaming()).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('duplicate interrupts wait for the same backend cancellation', async () => {
    const send = session.send({ content: 'x' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const first = session.interrupt()
    let secondDone = false
    const second = session.interrupt().then(() => { secondDone = true })
    await Promise.resolve()
    expect(secondDone).toBe(false)
    expect(backend.interruptCalls).toBe(1)
    backend.resolveInterrupt?.()
    backend.resolveSend?.()
    await Promise.all([send, first, second])
  })

  it('propagates cancellation failures and keeps the live run available for retry', async () => {
    const send = session.send({ content: 'x' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const original = backend.interrupt.bind(backend)
    backend.interrupt = async () => { throw new Error('cancel failed') }
    try {
      await expect(session.interrupt()).rejects.toThrow('cancel failed')
      expect(session.isStreaming()).toBe(true)
    } finally {
      backend.interrupt = original
      backend.resolveSend?.()
      await send
    }
  })

  it('interrupt() while idle is a no-op', async () => {
    await session.interrupt()
    expect(session.snapshot.status).toBe('idle')
    expect(backend.interruptCalls).toBe(0)
  })

  it.each(['idle', 'ended'] as const)('interrupt() reaches a pending Codex approval while %s', async status => {
    const { session, backend } = makeSession({ harnessId: 'codex', providerId: 'codex-base' })
    if (status === 'ended') {
      const send = session.send({ content: 'start' })
      await vi.waitFor(() => expect(backend.resolveSend).not.toBeNull())
      backend.resolveSend!()
      await send
    }
    const request: AgentEvent = { type: 'permission_request', request: {
      requestId: 'idle-checkpoint', toolName: 'Bash', input: { command: 'build' },
      requiresHumanApproval: true, allowAlwaysAllow: false, lifetime: 'session',
    } }
    backend.pendingInteractions = [request]
    const resolved = vi.fn()
    session.on(event => { if (event.type === 'interaction_resolved') resolved(event) })
    const interrupt = vi.spyOn(backend, 'interrupt').mockImplementation(async () => {
      backend.pendingInteractions = []
      backend.emit({ type: 'interaction_resolved', interactionType: 'permission', requestId: 'idle-checkpoint' })
    })
    expect(session.isStreaming()).toBe(false)
    expect(await session.interrupt()).toBe(true)
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(resolved).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'idle-checkpoint' }))
    expect(backend.getPendingInteractions()).toEqual([])
    expect(session.snapshot.status).toBe(status)
    expect(await session.interrupt()).toBe(false)
    expect(interrupt).toHaveBeenCalledTimes(1)
  })

  it('interrupt() reaches the backend during a continuation turn the send() call no longer covers', async () => {
    // Claude's queued send returns as soon as the message is pushed, so the turn
    // it eventually runs streams with `_status === 'ended'`.
    const sendPromise = session.send({ content: 'x' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await sendPromise
    expect(session.snapshot.status).toBe('ended')

    backend.emit({
      type: 'message_start',
      message: {
        id: 'a_queued',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'claude',
      },
    })
    expect(session.isStreaming()).toBe(true)

    const interruptPromise = session.interrupt()
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveInterrupt?.()
    backend.emit({ type: 'message_interrupted', messageId: 'a_queued' })
    expect(await interruptPromise).toBe(true)
    expect(backend.interruptCalls).toBe(1)
  })

  it('an interrupt does not settle a turn that opened while it was awaiting the backend', async () => {
    const { session, backend } = makeSession()
    const openTurn = (id: string) => backend.emit({
      type: 'message_start',
      message: { id, role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    openTurn('a_first')

    const interruptPromise = session.interrupt()
    await new Promise((r) => setTimeout(r, 0))
    // The backend admits a queued turn before it acks the interrupt.
    openTurn('a_queued')
    backend.resolveInterrupt?.()
    await interruptPromise

    // The new run must survive: it is live work the interrupt decision predates,
    // and clearing it would make the *next* Stop a no-op all over again.
    expect(session.isStreaming()).toBe(true)
  })

  it('an idle runtime release does not settle a turn a host wake opened during it', async () => {
    const { session, backend } = makeSession()
    let finishRelease!: () => void
    const released = new Promise<void>((r) => { finishRelease = r })
    backend.releaseRuntime = async () => {
      backend.releaseRuntimeCalls += 1
      await released
    }

    const releasePromise = session.releaseRuntime('idle')
    await new Promise((r) => setTimeout(r, 0))

    // A host wake (task notification / download settle) does not take
    // `_runtimeRelease`, so it can stand a fresh runtime up mid-release.
    backend.emit({
      type: 'message_start',
      message: { id: 'a_wake', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.activeRuntime = true
    finishRelease()
    await releasePromise

    expect(session.isStreaming()).toBe(true)
  })

  it('an idle runtime release that succeeds ends the stream regardless of trailing events', async () => {
    // Dual of the case above. Once the runtime is gone there is no stream left to
    // protect, and nothing will ever emit a terminal event to correct the flag —
    // so a turn that opened and died inside the teardown must not survive it.
    const { session, backend } = makeSession()
    let finishRelease!: () => void
    const released = new Promise<void>((r) => { finishRelease = r })
    backend.releaseRuntime = async () => {
      backend.releaseRuntimeCalls += 1
      await released
    }

    const releasePromise = session.releaseRuntime('idle')
    await new Promise((r) => setTimeout(r, 0))

    backend.emit({
      type: 'message_start',
      message: { id: 'a_tail', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.activeRuntime = false
    finishRelease()

    expect(await releasePromise).toBe(true)
    expect(session.isStreaming()).toBe(false)
  })

  it('rebuilding the backend ends the stream it was running', async () => {
    const { session, backend } = makeSession()
    const p = session.send({ content: 'hi', clientMessageId: 'u0' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p
    backend.emit({
      type: 'message_start',
      message: { id: 'a_queued', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    expect(session.isStreaming()).toBe(true)

    // Claude's SDK iterator just reaches EOF on rebuild — no terminal event ever
    // arrives, so the session has to draw the conclusion itself.
    const p2 = session.send({ content: 'after', clientMessageId: 'u1', effort: 'xhigh' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    backend.resolveSend?.()
    await p2
    expect(session.isStreaming()).toBe(false)
  })

  it('a backend idle event closes the continuation turn again', async () => {
    backend.emit({
      type: 'message_start',
      message: {
        id: 'a_queued',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'claude',
      },
    })
    expect(session.isStreaming()).toBe(true)

    // A queued-turn boundary is not the end of the run — only idle is.
    backend.emit({ type: 'message_complete', messageId: 'a_queued' })
    expect(session.isStreaming()).toBe(true)

    backend.emit({ type: 'status_change', status: 'idle' })
    expect(session.isStreaming()).toBe(false)
    expect(backend.interruptCalls).toBe(0)
  })

  it('reloadMcpServers forwards to the backend once started with no pending rebuild', async () => {
    const spy = vi.spyOn(backend, 'reloadMcpServers')
    const p = session.send({ content: 'x' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p

    await session.reloadMcpServers()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('reloadMcpServers skips the backend when a rebuild is already pending', async () => {
    const spy = vi.spyOn(backend, 'reloadMcpServers')
    const p = session.send({ content: 'x' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p

    session.markNeedsRebuild()
    await session.reloadMcpServers()
    expect(spy).not.toHaveBeenCalled()
  })

  it('reloadMcpServers is a no-op before the backend starts', async () => {
    const spy = vi.spyOn(backend, 'reloadMcpServers')
    await session.reloadMcpServers()
    expect(spy).not.toHaveBeenCalled()
  })

  it('rebuilds a fresh codex backend after start when a rebuild is pending (tools registered before first send)', async () => {
    const { session: codexSession, backend: codexBackend } = makeSession({ harnessId: 'codex' })
    codexSession.markNeedsRebuild()

    const p = codexSession.send({ content: 'use @app' })
    await new Promise((r) => setTimeout(r, 0))
    expect(codexBackend.started).toBe(true)
    // Adopted prewarmed thread is stale → rebuild to re-snapshot tools on a fresh connection.
    expect(codexBackend.rebuildCalls).toHaveLength(1)

    codexBackend.resolveSend?.()
    await p
  })

  it('does not rebuild a fresh claude backend after start (in-process MCP reflects tools live)', async () => {
    const { session: claudeSession, backend: claudeBackend } = makeSession({ harnessId: 'claude' })
    claudeSession.markNeedsRebuild()

    const p = claudeSession.send({ content: 'use @app' })
    await new Promise((r) => setTimeout(r, 0))
    expect(claudeBackend.started).toBe(true)
    expect(claudeBackend.rebuildCalls).toHaveLength(0)

    claudeBackend.resolveSend?.()
    await p
  })

  it('dispose() transitions to disposed and closes backend', async () => {
    const sendPromise = session.send({ content: 'x' })
    await new Promise((r) => setTimeout(r, 0))

    backend.resolveSend?.()
    await sendPromise

    await session.dispose()
    expect(session.snapshot.status).toBe('disposed')
    expect(backend.disposed).toBe(true)
  })

  it('cancels a running session before waiting for backend shutdown', async () => {
    const sending = session.send({ content: 'running' })
    await vi.waitFor(() => expect(backend.resolveSend).not.toBeNull())
    const signal = backend.startOpts!.abortController.signal
    const order: string[] = []
    signal.addEventListener('abort', () => {
      order.push('abort')
      backend.resolveSend?.()
    }, { once: true })
    backend.close = async () => {
      order.push('close')
      expect(signal.aborted).toBe(true)
      await sending
      backend.disposed = true
    }

    await session.dispose()
    expect(order).toEqual(['abort', 'close'])
    expect(backend.disposed).toBe(true)
    expect(session.snapshot.status).toBe('disposed')
  })

  it('concurrent disposal waits for the same backend shutdown', async () => {
    let finish!: () => void
    const closed = new Promise<void>((resolve) => { finish = resolve })
    const close = vi.spyOn(backend, 'close').mockImplementation(() => closed)
    const first = session.dispose()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    let secondFinished = false
    const second = session.dispose().then(() => { secondFinished = true })
    await Promise.resolve()
    await Promise.resolve()
    expect(secondFinished).toBe(false)
    finish()
    await Promise.all([first, second])
    expect(close).toHaveBeenCalledOnce()
  })

  it('does not start a turn when backend startup completes after disposal', async () => {
    backend.startBlocked = true
    const sending = session.send({ content: 'starting' })
    const rejected = expect(sending).rejects.toThrow(/disposed/)
    await vi.waitFor(() => expect(backend.resolveStart).not.toBeNull())
    const disposing = session.dispose()
    backend.resolveStart?.()
    await disposing
    await rejected
    expect(backend.sendCalls).toEqual([])
    expect(session.snapshot.status).toBe('disposed')
  })

  it('send() after dispose throws', async () => {
    await session.dispose()
    await expect(session.send({ content: 'x' })).rejects.toThrow(/disposed/)
  })

  it('failed backend.start() rolls status back to idle', async () => {
    backend.startShouldFail = new Error('spawn failed')
    await expect(session.send({ content: 'x' })).rejects.toThrow('spawn failed')
    expect(session.snapshot.status).toBe('idle')
  })

  it('second send() serializes behind the first and does not throw when status=streaming', async () => {
    const p1 = session.send({ content: 'first' })
    await new Promise((r) => setTimeout(r, 0))
    expect(session.snapshot.status).toBe('streaming')
    expect(backend.sendCalls).toHaveLength(1)

    const p2 = session.send({ content: 'second' })
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.sendCalls).toHaveLength(1)

    backend.resolveSend?.()
    await p1

    await new Promise((r) => setTimeout(r, 0))
    expect(backend.sendCalls).toHaveLength(2)
    expect(backend.sendCalls[1]?.content).toBe('second')

    backend.resolveSend?.()
    await p2
    expect(session.snapshot.status).toBe('ended')
  })

  it('send() chain recovers when a prior send rejects', async () => {
    backend.startShouldFail = new Error('spawn failed')
    await expect(session.send({ content: 'will fail' })).rejects.toThrow('spawn failed')

    backend.startShouldFail = null
    const p = session.send({ content: 'after failure' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.sendCalls).toHaveLength(1)
    backend.resolveSend?.()
    await p
  })

  it('prewarm forwards to backend with session cwd, permissionMode, and model', () => {
    ;({ session, backend } = makeSession({ model: 'claude-opus-4-8', permissionMode: 'acceptEdits' }))
    session.prewarm()
    expect(backend.prewarmCalls).toHaveLength(1)
    expect(backend.prewarmCalls[0]).toMatchObject({
      cwd: '/tmp/proj',
      permissionMode: 'acceptEdits',
      model: 'claude-opus-4-8',
    })
  })

  it('setPermissionMode forwards to backend even when backendStarted is false (prewarm path)', async () => {
    ;({ session, backend } = makeSession({ permissionMode: 'default' }))
    // Prewarm can leave ACP/Claude runtime ready while ensureStarted has not flipped backendStarted.
    session.prewarm()
    await session.setPermissionMode('plan')
    expect(backend.setPermissionModeCalls).toEqual(['plan'])
    expect(session.permissionMode).toBe('plan')
  })

  it('setPermissionMode records the mode the backend settles on', async () => {
    ;({ session, backend } = makeSession({ permissionMode: 'default' }))
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((event) => events.push(event))
    backend.setPermissionModeSettled = 'acceptEdits'
    await session.setPermissionMode('auto')
    expect(session.permissionMode).toBe('acceptEdits')
    expect(session.getUiSettings().permissionMode).toBe('acceptEdits')
    expect(events).toContainEqual(expect.objectContaining({ type: 'permission_mode_change', mode: 'acceptEdits' }))
  })

  it('setPermissionMode leaves the chip when the backend rejects', async () => {
    ;({ session, backend } = makeSession({ permissionMode: 'default' }))
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((event) => events.push(event))
    const after = events.length
    backend.setPermissionModeError = new Error('rpc failed')
    await expect(session.setPermissionMode('plan')).rejects.toThrow('rpc failed')
    expect(session.permissionMode).toBe('default')
    expect(session.getUiSettings().permissionMode).toBe('default')
    expect(events.slice(after).some((event) => event.type === 'permission_mode_change')).toBe(false)
  })

  it('setSelectedSettings sends a picked context window on the current model', async () => {
    ;({ session, backend } = makeSession({ model: 'grok-4.5' }))
    await session.setSelectedSettings({ contextWindow: 256000 })
    expect(backend.setModelCalls).toEqual(['grok-4.5'])
    expect(backend.setModelOpts[0]).toEqual({ contextWindow: 256000 })
  })

  it('setSelectedSettings surfaces an invalid context window instead of retrying', async () => {
    ;({ session, backend } = makeSession({ model: 'grok-4.5' }))
    backend.setModelError = new Error('invalid_params')
    await expect(session.setSelectedSettings({ contextWindow: 0 })).rejects.toThrow('invalid_params')
    expect(backend.setModelOpts[0]).toEqual({ contextWindow: 0 })
  })

  it('setPermissionMode rejects a mode before recording it on a harness that declares none', async () => {
    ;({ session, backend } = makeSession({ harnessId: 'opencode' as never, permissionMode: 'default' }))
    await expect(session.setPermissionMode('bypassPermissions')).rejects.toThrow(/no permission modes/)
    expect(session.permissionMode).toBe('default')
    expect(backend.setPermissionModeCalls).toEqual([])
  })

  it('setSessionMode forwards to backend even when backendStarted is false (Grok effort prewarm path)', async () => {
    ;({ session, backend } = makeSession({ permissionMode: 'default' }))
    session.prewarm()
    expect(backend.setSessionModeCalls).toEqual([])
    await session.setSessionMode('high')
    expect(backend.setSessionModeCalls).toEqual(['high'])
  })

  it('prewarm uses selectedAcpModeId as effort when no hint is provided', () => {
    ;({ session, backend } = makeSession({ harnessId: 'acp-grok', providerId: 'acp-base', effort: 'medium' }))
    session.setSelectedSettings({ mode: 'xhigh' })
    session.prewarm()
    expect(backend.prewarmCalls[0]?.effort).toBe('xhigh')
  })

  it('prewarm overrides effort/model/additionalDirs when hint is provided', () => {
    ;({ session, backend } = makeSession({ model: 'baseline', effort: 'low' }))
    session.prewarm({ effort: 'high', model: 'override', additionalDirs: ['/extra'] })
    expect(backend.prewarmCalls[0]).toMatchObject({
      effort: 'high',
      model: 'override',
      additionalDirectories: ['/extra'],
    })
    expect(session.snapshot.selectedModel).toBe('override')
  })

  it('keeps the prewarm model when the agent advertises its own default', () => {
    ;({ session, backend } = makeSession({ harnessId: 'acp-grok', providerId: 'acp-base', acpAgentId: 'grok-build' }))
    session.prewarm({ model: 'grok-4.7', acpAgentId: 'grok-build' })
    backend.emit({
      type: 'acp_models',
      agentId: 'grok-build',
      models: [
        { id: 'grok-4.7', name: 'Grok 4.7', description: '' },
        { id: 'grok-4.7-build-fast', name: 'Grok 4.7 Fast', description: '' },
      ],
      selectedModelId: 'grok-4.7-build-fast',
      configId: null,
      status: 'ready',
    })
    expect(session.snapshot.selectedModel).toBe('grok-4.7')
  })

  it('keeps the prewarm effort when the agent advertises its own default', () => {
    ;({ session, backend } = makeSession({ harnessId: 'acp-antigravity', providerId: 'acp-antigravity', acpAgentId: 'antigravity' }))
    session.prewarm({ model: 'gemini-4-hydrogen', effort: 'medium', acpAgentId: 'antigravity' })
    backend.emit({
      type: 'acp_modes',
      agentId: 'antigravity',
      configId: 'thought_level',
      modes: [
        { id: 'low', name: 'Low', description: '' },
        { id: 'medium', name: 'Medium', description: '' },
        { id: 'high', name: 'High', description: '' },
        { id: 'xhigh', name: 'Extra', description: '' },
      ],
      selectedModeId: 'high',
      status: 'ready',
    })
    expect(session.getUiSettings().selectedAcpModeId).toBe('medium')
  })

  it('prewarm to another ACP agent drops empty-draft Grok context and resume id', () => {
    ;({ session, backend } = makeSession({ harnessId: 'acp-grok', providerId: 'acp-base', acpAgentId: 'grok-build' }))
    backend.emit({
      type: 'message_usage',
      messageId: 'acp_session_grok',
      inputTokens: 0,
      outputTokens: 0,
      contextTokens: 1359,
      contextWindow: 500_000,
    })
    backend.fireProviderSessionId('grok-thread')
    expect(session.snapshot.contextTokens).toBe(1359)
    expect(session.snapshot.providerSessionId).toBe('grok-thread')

    session.prewarm({ acpAgentId: 'antigravity' })

    expect(session.snapshot.acpAgentId).toBe('antigravity')
    expect(session.snapshot.contextTokens).toBe(0)
    expect(session.snapshot.totalCostUsd).toBe(0)
    expect(session.snapshot.providerSessionId).toBeNull()
    expect(backend.prewarmCalls.at(-1)?.providerSessionId).toBeUndefined()
  })

  it('prewarm of the same ACP agent keeps the empty draft resume id', () => {
    ;({ session, backend } = makeSession({ harnessId: 'acp-grok', providerId: 'acp-base', acpAgentId: 'grok-build' }))
    backend.emit({
      type: 'message_usage',
      messageId: 'acp_session_grok',
      inputTokens: 0,
      outputTokens: 0,
      contextTokens: 1359,
      contextWindow: 500_000,
    })
    backend.fireProviderSessionId('grok-thread')

    session.prewarm({ acpAgentId: 'grok-build' })

    expect(session.snapshot.contextTokens).toBe(1359)
    expect(session.snapshot.providerSessionId).toBe('grok-thread')
    expect(backend.prewarmCalls.at(-1)?.providerSessionId).toBe('grok-thread')
  })

  it('prewarm unions the project workspace folders onto the hint, like send does', () => {
    // A hint carries the caller half only. Warming without the project's
    // folders would produce a key the real turn can never match, so a renderer
    // that has not hydrated would silently lose prewarm for good.
    const { session: s, backend: b } = makeSession({ getProjectExtraDirs: () => ['/workspace'] })
    s.prewarm({ additionalDirs: ['/session'] })
    expect(b.prewarmCalls[0]).toMatchObject({ additionalDirectories: ['/workspace', '/session'] })
  })

  it('send() syncs request.effort/model/additionalDirs into session state (so warmup key matches)', async () => {
    const p = session.send({
      content: 'hi',
      effort: 'xhigh',
      model: 'claude-opus-4-8',
      additionalDirs: ['/extra/dir'],
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.startOpts).toMatchObject({
      effort: 'xhigh',
      model: 'claude-opus-4-8',
      additionalDirectories: ['/extra/dir'],
    })
    backend.resolveSend?.()
    await p
  })

  it('send() starts a draft with the Ultracode the request carries', async () => {
    const p = session.send({ content: 'hi', ultracode: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.startOpts?.ultracode).toBe(true)
    backend.resolveSend?.()
    await p
  })

  it('Ultracode switches on a running query live, without a rebuild, and replays to late subscribers', async () => {
    const p = session.send({ content: 'start the backend' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p
    const events: AgentEvent[] = []
    session.on((e) => events.push(e))

    session.setSelectedSettings({ ultracode: true })
    session.setSelectedSettings({ ultracode: true })

    expect(backend.setUltracodeCalls).toEqual([true])
    expect(backend.rebuildCalls).toHaveLength(0)
    expect(events.filter((e) => e.type === 'agent_setting_change')).toEqual([
      expect.objectContaining({ type: 'agent_setting_change', patch: { ultracode: true } }),
    ])
    expect(session.getReplayEvents()).toContainEqual(expect.objectContaining({
      type: 'agent_setting_change',
      patch: expect.objectContaining({ ultracode: true }),
    }))
  })

  it('prewarm is NOT skipped after backend has started (so later rebuilds can consume the new warmup slot)', async () => {
    const p = session.send({ content: 'start the backend' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p

    backend.prewarmCalls = []
    session.prewarm({ effort: 'xhigh' })
    expect(backend.prewarmCalls).toHaveLength(1)
    expect(backend.prewarmCalls[0]).toMatchObject({ effort: 'xhigh' })
  })

  it('send() with changed effort triggers backend.rebuild (not re-start)', async () => {
    const p1 = session.send({ content: 'first', effort: 'low' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p1

    expect(backend.rebuildCalls).toHaveLength(0)

    const p2 = session.send({ content: 'second', effort: 'xhigh' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    expect(backend.rebuildCalls[0]).toMatchObject({ effort: 'xhigh' })
    backend.resolveSend?.()
    await p2
  })

  it('setSelectedSettings effort triggers backend.rebuild on next send', async () => {
    const p1 = session.send({ content: 'first', effort: 'low' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p1

    session.setSelectedSettings({ effort: 'xhigh' })

    const p2 = session.send({ content: 'second', effort: 'xhigh' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    expect(backend.rebuildCalls[0]).toMatchObject({ effort: 'xhigh' })
    backend.resolveSend?.()
    await p2
  })

  it('send() with changed additionalDirs applies them in place without rebuild', async () => {
    const p1 = session.send({ content: 'first', additionalDirs: ['/a'] })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p1

    const p2 = session.send({ content: 'second', additionalDirs: ['/a', '/b'] })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.setAdditionalDirectoriesCalls).toEqual([['/a', '/b']])
    expect(backend.rebuildCalls).toHaveLength(0)
    backend.resolveSend?.()
    await p2
  })

  it('send() with changed additionalDirs falls back to rebuild when backend cannot apply in place', async () => {
    const p1 = session.send({ content: 'first', additionalDirs: ['/a'] })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p1

    backend.setAdditionalDirectoriesResult = false
    const p2 = session.send({ content: 'second', additionalDirs: ['/b'] })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    expect(backend.rebuildCalls[0]).toMatchObject({ additionalDirectories: ['/b'] })
    backend.resolveSend?.()
    await p2
  })

  describe('project workspace folders are re-applied on send', () => {
    const withWorkspace = (dirs: string[]) =>
      makeSession({ getProjectExtraDirs: () => dirs })

    const settle = async (p: Promise<unknown>, b: FakeBackend) => {
      await new Promise((r) => setTimeout(r, 0))
      b.resolveSend?.()
      await p
    }

    it('restores a folder a stale renderer omitted instead of revoking access', async () => {
      // A detached session window never runs refreshProjectExtraDirs, so its
      // send carries only the session-scoped dirs.
      const { session: s, backend: b } = withWorkspace(['/workspace'])
      await settle(s.send({ content: 'first', additionalDirs: ['/session'] }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/workspace', '/session'])
    })

    it('does not rebuild the backend when only the stale renderer differs', async () => {
      const { session: s, backend: b } = withWorkspace(['/workspace'])
      await settle(s.send({ content: 'first', additionalDirs: ['/workspace'] }), b)
      const before = b.rebuildCalls.length
      // Same turn, but this renderer had not hydrated.
      await settle(s.send({ content: 'second', additionalDirs: [] }), b)
      expect(b.rebuildCalls).toHaveLength(before)
    })

    it('propagates removal of the last workspace folder to a live session', async () => {
      let workspace = ['/workspace']
      const { session: s, backend: b } = makeSession({ getProjectExtraDirs: () => workspace })
      await settle(s.send({ content: 'first', additionalDirs: [] }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/workspace'])

      // Edit Project removed it; an empty set must mean empty, not unchanged.
      workspace = []
      await settle(s.send({ content: 'second', additionalDirs: [] }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual([])
    })

    it('revokes a removed folder even after a renderer echoed it back as a session dir', async () => {
      // The real renderer used to send the whole effective set, which baked the
      // project's folders into caller scope — removal could then never revoke.
      let workspace = ['/workspace']
      const { session: s, backend: b } = makeSession({ getProjectExtraDirs: () => workspace })
      await settle(s.send({ content: 'first', additionalDirs: ['/session'] }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/workspace', '/session'])

      workspace = []
      await settle(s.send({ content: 'second' }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/session'])
    })

    it('does not rebuild a cwd-only harness when the project folders change', async () => {
      // OpenCode has no notion of extra roots, so `setAdditionalDirectories` is
      // absent and the optional call resolves false. Without a capability gate
      // every Edit Project save would tear its backend down for nothing — and
      // hiding the UI cannot prevent it, since the folders are project-wide and
      // a Claude session may have added them.
      let workspace = ['/workspace']
      const { session: s, backend: b } = makeSession({
        harnessId: 'opencode' as never,
        getProjectExtraDirs: () => workspace,
      })
      await settle(s.send({ content: 'first' }), b)
      const before = b.rebuildCalls.length

      workspace = ['/workspace', '/another']
      await settle(s.send({ content: 'second' }), b)
      expect(b.rebuildCalls).toHaveLength(before)
      expect(b.setAdditionalDirectoriesCalls).toEqual([])
      // Still tracked: SuperOne's own file-read allowlists are derived from it.
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/workspace', '/another'])
    })

    it('reports only the caller half as the session scope, so the renderer cannot echo project folders back', async () => {
      const { session: s, backend: b } = withWorkspace(['/workspace'])
      await settle(s.send({ content: 'first', additionalDirs: ['/session'] }), b)
      expect(s.getCallerScopedDirsSnapshot()).toEqual(['/session'])
    })

    it('picks up a folder added after the session started, from a caller that sends no dirs', async () => {
      // Scheduled sends, automations, mobile and collaboration turns all reach
      // Session.send without an additionalDirs field at all.
      let workspace: string[] = []
      const { session: s, backend: b } = makeSession({ getProjectExtraDirs: () => workspace })
      await settle(s.send({ content: 'first' }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual([])

      workspace = ['/added-later']
      await settle(s.send({ content: 'second' }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/added-later'])
    })

    it('drops a folder removed after the session started, from a caller that sends no dirs', async () => {
      let workspace = ['/workspace']
      const { session: s, backend: b } = makeSession({ getProjectExtraDirs: () => workspace })
      await settle(s.send({ content: 'first' }), b)

      workspace = []
      await settle(s.send({ content: 'second' }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual([])
    })

    it('keeps the caller scope across a turn that sends no dirs', async () => {
      const { session: s, backend: b } = withWorkspace(['/workspace'])
      await settle(s.send({ content: 'first', additionalDirs: ['/session'] }), b)
      await settle(s.send({ content: 'second' }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/workspace', '/session'])
    })

    it('promotes a queued send out of the fast path when the roots changed', async () => {
      // The backend flushes its own queue at turn end without returning here,
      // so a queued send on the fast path would run the whole turn on stale
      // roots and only pick up the change one turn later.
      let workspace: string[] = []
      const { session: s, backend: b } = makeSession({ getProjectExtraDirs: () => workspace })
      const first = s.send({ content: 'first', clientMessageId: 'u1' })
      await new Promise((r) => setTimeout(r, 0))
      expect(b.sendCalls).toHaveLength(1)

      workspace = ['/added-mid-stream']
      const queued = s.send({ content: 'queued', clientMessageId: 'u2', priority: 'next' })
      await new Promise((r) => setTimeout(r, 0))
      // Held on the sendChain rather than handed to the in-flight backend.
      expect(b.sendCalls).toHaveLength(1)

      b.resolveSend?.()
      await first
      await new Promise((r) => setTimeout(r, 0))
      // Released, and the new root was applied before the turn ran.
      expect(b.sendCalls).toHaveLength(2)
      expect(b.setAdditionalDirectoriesCalls.at(-1)).toEqual(['/added-mid-stream'])
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/added-mid-stream'])

      b.resolveSend?.()
      await queued
    })

    it('keeps the queued fast path when the roots are unchanged', async () => {
      const { session: s, backend: b } = withWorkspace(['/workspace'])
      const first = s.send({ content: 'first', clientMessageId: 'u1' })
      await new Promise((r) => setTimeout(r, 0))
      expect(b.sendCalls).toHaveLength(1)
      // The fake keeps one resolver, and the queued send overwrites it.
      const resolveFirst = b.resolveSend!

      const queued = s.send({ content: 'queued', clientMessageId: 'u2', priority: 'next' })
      await new Promise((r) => setTimeout(r, 0))
      // Delivered straight to the live backend — no promotion, no rebuild.
      expect(b.sendCalls).toHaveLength(2)
      expect(b.rebuildCalls).toHaveLength(0)

      b.resolveSend?.()
      await queued
      resolveFirst()
      await first
    })

    it('leaves a project without workspace folders exactly as before', async () => {
      const { session: s, backend: b } = withWorkspace([])
      await settle(s.send({ content: 'first', additionalDirs: ['/session'] }), b)
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/session'])
    })
  })

  describe('session.set_additional_dirs command', () => {
    const cmd = (dirs: string[]) => ({ kind: 'session.set_additional_dirs', dirs }) as import('./types').BackendCommand

    it('keeps the project\'s workspace folders when mobile clears the session scope', async () => {
      // The command carries the SESSION scope only. Writing it raw would strip
      // a project folder from the live backend, and the next mobile turn sends
      // no directory set at all, so nothing would put it back.
      const { session: s, backend: b } = makeSession({ getProjectExtraDirs: () => ['/workspace'] })
      await s.dispatchBackendCommand(cmd([]))
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/workspace'])
      expect(b.setAdditionalDirectoriesCalls).toEqual([])
    })

    it('unions the session scope onto the project scope rather than replacing it', async () => {
      const { session: s } = makeSession({ getProjectExtraDirs: () => ['/workspace'] })
      await s.dispatchBackendCommand(cmd(['/session']))
      expect(s.getAdditionalDirectoriesSnapshot()).toEqual(['/workspace', '/session'])
    })

    it('applies dirs in place even while streaming, without deferring a rebuild', async () => {
      const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))
      expect(session.snapshot.status).toBe('streaming')

      await session.dispatchBackendCommand(cmd(['/x']))

      expect(backend.setAdditionalDirectoriesCalls).toEqual([['/x']])
      expect(backend.rebuildCalls).toHaveLength(0)
      expect((session as unknown as { _needsRebuild: boolean })._needsRebuild).toBe(false)

      backend.resolveSend?.()
      await pending
    })

    it('defers rebuild to next send when in-place fails while streaming', async () => {
      backend.setAdditionalDirectoriesResult = false
      const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))

      await session.dispatchBackendCommand(cmd(['/x']))
      expect(backend.rebuildCalls).toHaveLength(0)
      expect((session as unknown as { _needsRebuild: boolean })._needsRebuild).toBe(true)

      backend.resolveSend?.()
      await pending

      const p2 = session.send({ content: 'after', clientMessageId: 'u1' })
      await new Promise((r) => setTimeout(r, 0))
      expect(backend.rebuildCalls).toHaveLength(1)
      expect(backend.rebuildCalls[0]).toMatchObject({ additionalDirectories: ['/x'] })
      backend.resolveSend?.()
      await p2
    })

    it('rebuilds immediately when in-place fails while idle', async () => {
      const p1 = session.send({ content: 'boot', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))
      backend.resolveSend?.()
      await p1

      backend.setAdditionalDirectoriesResult = false
      await session.dispatchBackendCommand(cmd(['/x']))

      expect(backend.rebuildCalls).toHaveLength(1)
      expect(backend.rebuildCalls[0]).toMatchObject({ additionalDirectories: ['/x'] })
    })

    it('defers rebuild when in-place fails while background tasks are running', async () => {
      const p1 = session.send({ content: 'boot', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))
      backend.resolveSend?.()
      await p1

      backend.setAdditionalDirectoriesResult = false
      backend.hasActiveBackgroundTasksResult = true
      await session.dispatchBackendCommand(cmd(['/x']))

      expect(backend.rebuildCalls).toHaveLength(0)
      expect((session as unknown as { _needsRebuild: boolean })._needsRebuild).toBe(true)
    })
  })

  describe('claude.stop_task command', () => {
    it('forwards the taskId to backend.stopTask while streaming', async () => {
      const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))

      await session.dispatchBackendCommand({ kind: 'claude.stop_task', taskId: 'bg-task-1' } as import('./types').BackendCommand)

      expect(backend.stopTaskCalls).toEqual(['bg-task-1'])
      backend.resolveSend?.()
      await pending
    })

    it('is a no-op for a backend that cannot stop tasks', async () => {
      ;({ session, backend } = makeSession({ harnessId: 'codex' }))
      ;(backend as { stopTask?: unknown }).stopTask = undefined
      const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))

      await session.dispatchBackendCommand({ kind: 'claude.stop_task', taskId: 'bg-task-1' } as import('./types').BackendCommand)

      expect(backend.stopTaskCalls).toEqual([])
      backend.resolveSend?.()
      await pending
    })
  })

  describe('backgroundTasks', () => {
    it('forwards optional toolUseId to backend.backgroundTasks for Claude sessions', async () => {
      const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))

      await expect(session.backgroundTasks('toolu_bash_1')).resolves.toBe(true)
      await expect(session.backgroundTasks()).resolves.toBe(true)

      expect(backend.backgroundTasksCalls).toEqual(['toolu_bash_1', undefined])
      backend.resolveSend?.()
      await pending
    })

    it('returns false without calling backend for non-Claude harnesses', async () => {
      ;({ session, backend } = makeSession({ harnessId: 'codex' }))
      const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))

      await expect(session.backgroundTasks('toolu_bash_1')).resolves.toBe(false)

      expect(backend.backgroundTasksCalls).toEqual([])
      backend.resolveSend?.()
      await pending
    })

    it('records an explicitly stopped task so a later orphan replay stays silent', async () => {
      await session.dispatchBackendCommand({ kind: 'claude.stop_task', taskId: 'bg-task-1' } as import('./types').BackendCommand)
      const events: AgentEvent[] = []
      session.on((event) => events.push(event))

      backend.emit({
        type: 'task_notification',
        taskId: 'bg-task-1',
        toolUseId: 'toolu_resume_waker',
        taskStatus: 'stopped',
        summary: 'Orphaned by a previous Claude Code process exit and reported in an aggregate summary.',
      } as AgentEvent)

      expect(events.filter((event) => event.type === 'user_message_appended')).toHaveLength(0)
    })
  })

  describe('setForeground', () => {
    it('keeps a visible runtime out of idle release', () => {
      backend.activeRuntime = true
      session.setForeground(true)
      expect(session.isRuntimeIdle(Date.now() + 60_000, 0)).toBe(false)
      session.setForeground(false)
      expect(session.isRuntimeIdle(Date.now() + 60_000, 0)).toBe(true)
    })

    it('keeps a runtime with scheduled wakeups out of idle release', () => {
      backend.activeRuntime = true
      backend.hasScheduledWakeupsResult = true
      expect(session.isRuntimeIdle(Date.now() + 60_000, 0)).toBe(false)
      backend.hasScheduledWakeupsResult = false
      expect(session.isRuntimeIdle(Date.now() + 60_000, 0)).toBe(true)
    })

    it('ref-counts across multiple simultaneous viewers (e.g. mosaic tile + mini window)', () => {
      backend.activeRuntime = true
      session.setForeground(true)
      session.setForeground(true)
      session.setForeground(false)
      expect(session.isRuntimeIdle(Date.now() + 60_000, 0)).toBe(false)

      session.setForeground(false)
      expect(session.isRuntimeIdle(Date.now() + 60_000, 0)).toBe(true)
    })

    it('does not go negative when unmounted more times than mounted', () => {
      backend.activeRuntime = true
      session.setForeground(false)
      session.setForeground(false)
      expect(session.isRuntimeIdle(Date.now() + 60_000, 0)).toBe(true)

      session.setForeground(true)
      expect(session.isRuntimeIdle(Date.now() + 60_000, 0)).toBe(false)
    })

    it('drops empty ACP drafts from recap tracking instead of starting away', () => {
      const { session: acp } = makeSession({ harnessId: 'acp-grok', providerId: 'acp-base' })
      notifySessionRecapForegroundMock.mockClear()
      notifySessionRecapSessionRemovedMock.mockClear()
      acp.setForeground(true)
      acp.setForeground(false)
      expect(notifySessionRecapForegroundMock).not.toHaveBeenCalled()
      expect(notifySessionRecapSessionRemovedMock).toHaveBeenCalledWith('sess-1')
    })

    it('notifies away/return recap for ACP sessions that already have messages', () => {
      const msg: ChatMessage = {
        id: 'm1',
        role: 'user',
        status: 'complete',
        content: [{ type: 'text', text: 'hi' }],
        createdAt: new Date().toISOString(),
        providerId: 'acp',
      }
      const { session: acp } = makeSession({
        harnessId: 'acp-grok',
        providerId: 'acp-base',
        initialMessages: [msg],
      })
      notifySessionRecapForegroundMock.mockClear()
      notifySessionRecapSessionRemovedMock.mockClear()
      acp.setForeground(true)
      acp.setForeground(false)
      expect(notifySessionRecapSessionRemovedMock).not.toHaveBeenCalled()
      expect(notifySessionRecapForegroundMock).toHaveBeenCalledWith('sess-1', false)
      acp.setForeground(true)
      expect(notifySessionRecapForegroundMock).toHaveBeenCalledWith('sess-1', true)
    })
  })

  describe('requestSessionRecap', () => {
    it('skips empty ACP sessions even when a runtime is warm', async () => {
      const { session: acp, backend: b } = makeSession({ harnessId: 'acp-grok', providerId: 'acp-base' })
      b.activeRuntime = true
      await expect(acp.requestSessionRecap(true)).resolves.toBe(false)
      expect(b.requestSessionRecapCalls).toHaveLength(0)
    })

    it('forwards to the backend when the session has transcript', async () => {
      const msg: ChatMessage = {
        id: 'm1',
        role: 'user',
        status: 'complete',
        content: [{ type: 'text', text: 'hi' }],
        createdAt: new Date().toISOString(),
        providerId: 'acp',
      }
      const { session: acp, backend: b } = makeSession({
        harnessId: 'acp-grok',
        providerId: 'acp-base',
        initialMessages: [msg],
      })
      b.activeRuntime = true
      await expect(acp.requestSessionRecap(true)).resolves.toBe(true)
      expect(b.requestSessionRecapCalls).toEqual([true])
    })
  })

  it('send() with unchanged effort/dirs does NOT trigger rebuild', async () => {
    const p1 = session.send({ content: 'first', effort: 'medium' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p1

    const p2 = session.send({ content: 'second', effort: 'medium' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(0)
    backend.resolveSend?.()
    await p2
  })

  it('setApiProviderId resolves new provider config and rebuilds backend on next send', async () => {
    const resolved = vi.fn((id: string | null) => ({ apiKey: id ? `key-${id}` : 'global-key' }))
    const { session: s, backend: b } = makeSession({
      providerConfig: { apiKey: 'global-key' },
      resolveProviderConfigForApiProvider: resolved,
    })

    const p1 = s.send({ content: 'first' })
    await new Promise((r) => setTimeout(r, 0))
    b.resolveSend?.()
    await p1

    s.setApiProviderId('deepseek')
    expect(resolved).toHaveBeenCalledWith('deepseek')
    expect(s.snapshot.apiProviderId).toBe('deepseek')

    const p2 = s.send({ content: 'second' })
    await new Promise((r) => setTimeout(r, 0))
    expect(b.rebuildCalls).toHaveLength(1)
    expect(b.rebuildCalls[0]).toMatchObject({ config: { apiKey: 'key-deepseek' } })
    b.resolveSend?.()
    await p2
  })

  it('keeps the current account when resolving an unavailable account fails', () => {
    const { session } = makeSession({ apiProviderId: 'claude-account:/accounts/a', resolveProviderConfigForApiProvider: () => { throw new Error('Please sign in') } })
    expect(() => session.setApiProviderId('claude-account:/accounts/b')).toThrow('Please sign in')
    expect(session.snapshot.apiProviderId).toBe('claude-account:/accounts/a')
  })

  it('setApiProviderId emits agent_setting_change with apiProviderId patch', async () => {
    const events: AgentEvent[] = []
    session.on((e) => events.push(e))
    session.setApiProviderId('openrouter')
    const settingChange = events.find((e) => e.type === 'agent_setting_change')
    expect(settingChange).toBeTruthy()
    const patch = settingChange && (settingChange as { patch?: { apiProviderId?: string | null; apiProvider?: unknown } }).patch
    expect(patch?.apiProviderId).toBe('openrouter')
    // apiProvider may be null when getActiveProvider isn't injected — the field must be present so mobile can clear stale state
    expect(patch).toHaveProperty('apiProvider')
  })

  it('setApiProviderId is no-op when value unchanged (no rebuild)', async () => {
    const resolved = vi.fn((id: string | null) => ({ apiKey: id ?? 'global' }))
    const { session: s, backend: b } = makeSession({
      providerConfig: { apiKey: 'global' },
      resolveProviderConfigForApiProvider: resolved,
      apiProviderId: 'pinned',
    })

    const p1 = s.send({ content: 'first' })
    await new Promise((r) => setTimeout(r, 0))
    b.resolveSend?.()
    await p1

    s.setApiProviderId('pinned')
    expect(resolved).not.toHaveBeenCalled()

    const p2 = s.send({ content: 'second' })
    await new Promise((r) => setTimeout(r, 0))
    expect(b.rebuildCalls).toHaveLength(0)
    b.resolveSend?.()
    await p2
  })

  it('first send on a fresh session snaps the global default id and broadcasts agent_setting_change', async () => {
    const getActiveDefault = vi.fn(() => 'anthropic-id')
    const { session: s, backend: b } = makeSession({
      getActiveDefaultApiProviderId: getActiveDefault,
    })
    const events: AgentEvent[] = []
    s.on((e) => events.push(e))

    expect(s.snapshot.apiProviderId).toBeNull()

    const p = s.send({ content: 'first' })
    await new Promise((r) => setTimeout(r, 0))
    b.resolveSend?.()
    await p

    expect(getActiveDefault).toHaveBeenCalledWith('claude')
    expect(s.snapshot.apiProviderId).toBe('anthropic-id')
    const settingChange = events.find(
      (e) => e.type === 'agent_setting_change' && (e as { patch?: { apiProviderId?: string | null } }).patch?.apiProviderId === 'anthropic-id',
    )
    expect(settingChange).toBeTruthy()
    // No rebuild — providerConfig was already resolved against this same default at construct.
    expect(b.rebuildCalls).toHaveLength(0)
  })

  it('snap is no-op once apiProviderId is already set (lock-on-first-send)', async () => {
    const getActiveDefault = vi.fn(() => 'global-default-id')
    const { session: s, backend: b } = makeSession({
      apiProviderId: 'pinned-id',
      getActiveDefaultApiProviderId: getActiveDefault,
    })
    const p = s.send({ content: 'first' })
    await new Promise((r) => setTimeout(r, 0))
    b.resolveSend?.()
    await p

    expect(getActiveDefault).not.toHaveBeenCalled()
    expect(s.snapshot.apiProviderId).toBe('pinned-id')
  })

  it('snap is skipped when no global default exists (getter returns null)', async () => {
    const { session: s, backend: b } = makeSession({
      getActiveDefaultApiProviderId: () => null,
    })
    const p = s.send({ content: 'first' })
    await new Promise((r) => setTimeout(r, 0))
    b.resolveSend?.()
    await p

    expect(s.snapshot.apiProviderId).toBeNull()
  })

  it('snap survives subsequent sends — the second send does NOT re-snap or re-broadcast', async () => {
    const getActiveDefault = vi.fn(() => 'anthropic-id')
    const { session: s, backend: b } = makeSession({
      getActiveDefaultApiProviderId: getActiveDefault,
    })
    const events: AgentEvent[] = []
    s.on((e) => events.push(e))

    const p1 = s.send({ content: 'first' })
    await new Promise((r) => setTimeout(r, 0))
    b.resolveSend?.()
    await p1

    const callsAfterFirst = getActiveDefault.mock.calls.length
    const settingEventsAfterFirst = events.filter((e) => e.type === 'agent_setting_change').length

    const p2 = s.send({ content: 'second' })
    await new Promise((r) => setTimeout(r, 0))
    b.resolveSend?.()
    await p2

    expect(getActiveDefault.mock.calls.length).toBe(callsAfterFirst)
    expect(events.filter((e) => e.type === 'agent_setting_change').length).toBe(settingEventsAfterFirst)
  })

  it('queued send during pending rebuild is promoted to normal sendChain so rebuild applies before backend.send', async () => {
    const resolved = vi.fn((id: string | null) => ({ apiKey: `key-${id ?? 'global'}` }))
    const { session: s, backend: b } = makeSession({
      providerConfig: resolved('old'),
      resolveProviderConfigForApiProvider: resolved,
      apiProviderId: 'old',
    })

    // First send goes through (becomes the streaming turn).
    const first = s.send({ content: 'first', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(b.sendCalls).toHaveLength(1)
    expect(b.startOpts).toMatchObject({ config: { apiKey: 'key-old' } })

    // User runs /provider mid-stream → setApiProviderId triggers _needsRebuild
    s.setApiProviderId('new')

    // Queued send arrives while still streaming
    const queued = s.send({ content: 'queued', clientMessageId: 'u2', priority: 'next' })
    await new Promise((r) => setTimeout(r, 0))

    // With the fix: queued is NOT delivered to backend yet — it's waiting on sendChain
    // for the rebuild to fire after current streaming finishes.
    expect(b.sendCalls).toHaveLength(1)
    expect(b.rebuildCalls).toHaveLength(0)

    // Finish first turn → sendChain releases → rebuild fires → backend.send for queued
    b.resolveSend?.()
    await first
    await new Promise((r) => setTimeout(r, 0))

    expect(b.rebuildCalls).toHaveLength(1)
    expect(b.rebuildCalls[0]).toMatchObject({ config: { apiKey: 'key-new' } })
    expect(b.sendCalls).toHaveLength(2)
    expect(b.sendCalls[1]).toMatchObject({ clientMessageId: 'u2' })

    b.resolveSend?.()
    await queued
  })

  it('rolls back pending queued state when the backend rejects queue insertion', async () => {
    const { session: s, backend: b } = makeSession({ harnessId: 'codex' })
    const first = s.send({ content: 'first', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    b.emit({ type: 'status_change', status: 'streaming' })
    b.sendShouldFail = new Error('queue add failed')

    await expect(s.send({
      content: 'queued',
      clientMessageId: 'u2',
      priority: 'next',
    })).rejects.toThrow('queue add failed')

    b.sendShouldFail = null
    b.resolveSend?.()
    await first
    // Every real backend closes a run with idle; the session now believes the
    // stream over that event, not over the send() call. See `_backendStreaming`.
    b.emit({ type: 'status_change', status: 'idle' })
    expect(s.isRuntimeIdle(Number.MAX_SAFE_INTEGER, 0)).toBe(true)
  })

  it('blocks cwd changes while Codex durable queue entries are pending', async () => {
    const { session: s } = makeSession({ harnessId: 'codex' })
    const internals = s as unknown as {
      _pendingQueuedRequests: Map<string, { request: SendMessageRequest; providerOrigin: 'local' }>
    }
    internals._pendingQueuedRequests.set('u2', {
      request: { content: 'queued', clientMessageId: 'u2', priority: 'next' },
      providerOrigin: 'local',
    })

    await expect(s.switchCwd('/tmp/proj/.worktrees/next')).rejects.toThrow(/queued messages are pending/)
    expect(s.snapshot.cwd).toBe('/tmp/proj')
  })

  it('replaces pending queue state when Core reports an empty durable queue', () => {
    const { session: s, backend: b } = makeSession({ harnessId: 'codex' })
    const internals = s as unknown as {
      _pendingQueuedRequests: Map<string, { request: SendMessageRequest; providerOrigin: 'local' }>
    }
    internals._pendingQueuedRequests.set('stale', {
      request: { content: 'stale', clientMessageId: 'stale', priority: 'next' },
      providerOrigin: 'local',
    })

    const events: AgentEvent[] = []
    s.on((event, replay) => { if (!replay) events.push(event) })

    b.emit({ type: 'queued_messages_restored', messages: [] })

    expect(internals._pendingQueuedRequests.size).toBe(0)
    expect(events.map((event) => event.type)).toEqual(['queued_messages_changed'])
    expect(events[0]).toMatchObject({ messages: [] })
  })

  it('replays an open runtime handoff wait to late subscribers until it ends', () => {
    const { session: s, backend: b } = makeSession()
    const handoff = () => s.getReplayEvents().filter((event) => event.type === 'runtime_handoff')
    b.emit({ type: 'runtime_handoff', waiting: true })
    expect(handoff()).toEqual([expect.objectContaining({ type: 'runtime_handoff', waiting: true, sessionId: 'sess-1' })])
    b.emit({ type: 'runtime_handoff', waiting: false })
    expect(handoff()).toEqual([])
  })

  it('broadcasts the host queue with attachments to every client and replays it to late subscribers', async () => {
    const { session: s, backend: b } = makeSession()
    const events: AgentEvent[] = []
    s.on((event) => { events.push(event) })
    const first = s.send({ content: 'first', clientMessageId: 'u1' })
    await vi.waitFor(() => expect(b.sendCalls).toHaveLength(1))
    b.emit({ type: 'status_change', status: 'streaming' })
    const resolveFirst = b.resolveSend

    const image = { id: 'att-1', name: 'shot.png', mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUg==' }
    void s.send({ content: 'look', images: [image], clientMessageId: 'u2', priority: 'next' }, { providerOrigin: 'remote' })
    await vi.waitFor(() => expect(b.sendCalls).toHaveLength(2))

    const added = events.filter((event) => event.type === 'queued_messages_changed')
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({
      sessionId: 'sess-1',
      messages: [{ id: 'u2', role: 'user', providerId: 'remote', attachments: [image] }],
    })
    expect(s.getReplayEvents()).toContainEqual(expect.objectContaining({ type: 'queued_messages_changed', messages: [expect.objectContaining({ id: 'u2' })] }))

    b.dequeueMessage = () => true
    await expect(s.dequeueMessage('u2')).resolves.toBe(true)
    expect(events.filter((event) => event.type === 'queued_messages_changed').at(-1)).toMatchObject({ messages: [] })
    expect(s.getReplayEvents().some((event) => event.type === 'queued_messages_changed')).toBe(false)

    resolveFirst?.()
    await first
  })

  it('starts an interrupted Codex durable queue through the session state machine', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })

    await expect(session.startQueuedMessages()).resolves.toBe(true)

    expect(backend.started).toBe(true)
    expect(backend.startQueuedMessagesCalls).toBe(1)
    expect(session.snapshot.status).toBe('ended')
  })

  it('snap rebuilds backend if the global default has shifted since session construction (prewarm-then-default-changed)', async () => {
    let activeId: string | null = 'old-default'
    const resolved = vi.fn((id: string | null) => ({ apiKey: `key-${id ?? 'global'}` }))
    const { session: s, backend: b } = makeSession({
      providerConfig: resolved('old-default'),
      resolveProviderConfigForApiProvider: resolved,
      getActiveDefaultApiProviderId: () => activeId,
    })

    activeId = 'new-default'

    const p = s.send({ content: 'first' })
    await new Promise((r) => setTimeout(r, 0))

    expect(b.startOpts).toMatchObject({ config: { apiKey: 'key-new-default' } })
    expect(s.snapshot.apiProviderId).toBe('new-default')

    b.resolveSend?.()
    await p
  })

  describe('setPermissionMode bypass boundary', () => {
    async function bootAndIdle(s: Session, b: FakeBackend) {
      const p = s.send({ content: 'boot', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))
      b.resolveSend?.()
      await p
    }

    it('idle → bypass: switches in place via backend.setPermissionMode, no rebuild', async () => {
      await bootAndIdle(session, backend)

      await session.setPermissionMode('bypassPermissions')

      expect(backend.setPermissionModeCalls).toEqual(['bypassPermissions'])
      expect(backend.rebuildCalls).toHaveLength(0)
    })

    it('bypass → default: switches in place (symmetric case)', async () => {
      ;({ session, backend } = makeSession({ permissionMode: 'bypassPermissions' }))
      await bootAndIdle(session, backend)

      await session.setPermissionMode('default')

      expect(backend.setPermissionModeCalls).toEqual(['default'])
      expect(backend.rebuildCalls).toHaveLength(0)
    })

    it('streaming + bypass switch: applies in place immediately, no deferred rebuild', async () => {
      const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))
      expect(session.snapshot.status).toBe('streaming')

      await session.setPermissionMode('bypassPermissions')
      expect(backend.setPermissionModeCalls).toEqual(['bypassPermissions'])
      expect(backend.rebuildCalls).toHaveLength(0)
      expect((session as unknown as { _needsRebuild: boolean })._needsRebuild).toBe(false)

      backend.resolveSend?.()
      await pending

      const p2 = session.send({ content: 'after', clientMessageId: 'u1' })
      await new Promise((r) => setTimeout(r, 0))
      expect(backend.rebuildCalls).toHaveLength(0)
      backend.resolveSend?.()
      await p2
    })

    it('default → acceptEdits: fast path, calls backend.setPermissionMode, no rebuild', async () => {
      await bootAndIdle(session, backend)

      await session.setPermissionMode('acceptEdits')

      expect(backend.setPermissionModeCalls).toEqual(['acceptEdits'])
      expect(backend.rebuildCalls).toHaveLength(0)
    })

    it('repeated same mode: no backend call at all', async () => {
      ;({ session, backend } = makeSession({ permissionMode: 'plan' }))
      await bootAndIdle(session, backend)

      await session.setPermissionMode('plan')
      await session.setPermissionMode('plan')

      expect(backend.setPermissionModeCalls).toHaveLength(0)
      expect(backend.rebuildCalls).toHaveLength(0)
    })

    it('suggestion-driven mode change from backend syncs session.permissionMode so later switch-back is not treated as noop', async () => {
      await bootAndIdle(session, backend)
      const emitted: AgentEvent[] = []
      session.on((e) => emitted.push(e))

      backend.firePermissionModeApplied('acceptEdits')

      expect(session.getCurrentPermissionMode()).toBe('acceptEdits')
      expect(emitted.some((e) => e.type === 'permission_mode_change' && e.mode === 'acceptEdits')).toBe(true)

      await session.setPermissionMode('default')

      expect(backend.setPermissionModeCalls).toEqual(['default'])
      expect(session.getCurrentPermissionMode()).toBe('default')
    })

    it('backend-applied mode equal to current is a noop (no event, no duplicate update)', async () => {
      await bootAndIdle(session, backend)
      const emitted: AgentEvent[] = []
      session.on((e) => emitted.push(e))

      backend.firePermissionModeApplied('default')

      expect(emitted.some((e) => e.type === 'permission_mode_change')).toBe(false)
      expect(session.getCurrentPermissionMode()).toBe('default')
    })
  })

  describe('setSandboxMode', () => {
    async function bootAndIdle(s: Session, b: FakeBackend) {
      const p = s.send({ content: 'boot', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))
      b.resolveSend?.()
      await p
    }

    it('after backend started, propagates sandbox change to backend', async () => {
      await bootAndIdle(session, backend)
      expect(backend.setSandboxCalls).toHaveLength(0)

      const updated = await session.setSandboxMode('off')

      expect(updated).toEqual({ enabled: false, autoAllowBash: false })
      expect(backend.setSandboxCalls).toEqual([{ enabled: false, autoAllowBash: false }])
      expect(session.getCurrentSandboxInfo()).toEqual({ enabled: false, autoAllowBash: false })
    })

    it('before backend started, only updates local state', async () => {
      const updated = await session.setSandboxMode('off')

      expect(updated).toEqual({ enabled: false, autoAllowBash: false })
      expect(backend.setSandboxCalls).toHaveLength(0)
      expect(backend.started).toBe(false)
    })

    it('repeated same mode: no backend call', async () => {
      await bootAndIdle(session, backend)

      await session.setSandboxMode('on')
      await session.setSandboxMode('on')

      expect(backend.setSandboxCalls).toHaveLength(0)
    })

    it('auto mode passes autoAllowBash=true to backend', async () => {
      await bootAndIdle(session, backend)

      await session.setSandboxMode('auto')

      expect(backend.setSandboxCalls).toEqual([{ enabled: true, autoAllowBash: true }])
    })
  })
})

describe('firstTurnPreamble', () => {
  it('uses the harness channel when the backend has one', async () => {
    const backend = new FakeBackend()
    const staged: string[] = []
    ;(backend as unknown as { stageInstruction: (t: string) => void }).stageInstruction =
      (t: string) => { staged.push(t) }
    const session = new Session({
      id: 'sess-native',
      projectPath: '/tmp/proj',
      cwd: '/tmp/proj',
      providerId: 'claude-base',
      harnessId: 'claude',
      providerConfig: { apiKey: 'sk-x' },
      backend,
      firstTurnPreamble: 'YOU ARE A SIDE CHAT',
    })

    const send = session.send({ content: 'why is this slow?' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await send

    expect(staged).toEqual(['YOU ARE A SIDE CHAT'])
    // The harness delivers it, so the user's message is left alone.
    expect(backend.sendCalls[0]?.content).toBe('why is this slow?')
  })

  it('rides the first provider message when the harness has no channel', async () => {
    const { session, backend } = makeSession({ firstTurnPreamble: 'YOU ARE A SIDE CHAT' })

    const send = session.send({ content: 'why is this slow?' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await send

    // What the provider reads carries the instructions...
    expect(backend.sendCalls[0]?.content).toBe('YOU ARE A SIDE CHAT\n\nwhy is this slow?')
    // ...while the bubble shows only what the user typed.
    const bubble = session.snapshot.messages.find((m) => m.role === 'user')
    expect(bubble?.content).toEqual([{ type: 'text', text: 'why is this slow?' }])
  })

  it('applies once — later turns ride the cached prefix unchanged', async () => {
    const { session, backend } = makeSession({ firstTurnPreamble: 'YOU ARE A SIDE CHAT' })

    const first = session.send({ content: 'a' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await first

    const second = session.send({ content: 'b' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await second

    expect(backend.sendCalls[1]?.content).toBe('b')
  })

  it('stages onto the started backend, not the cold one a fresh side chat has', async () => {
    const backend = new FakeBackend()
    const staged: string[] = []
    // Mirrors CodexBackend: the instruction is written onto the harness session
    // object, which only exists after `start()`. Staging early is a silent drop.
    ;(backend as unknown as { stageInstruction: (t: string) => void }).stageInstruction =
      (t: string) => { if (backend.started) staged.push(t) }
    const session = new Session({
      id: 'sess-cold',
      projectPath: '/tmp/proj',
      cwd: '/tmp/proj',
      providerId: 'claude-base',
      harnessId: 'claude',
      providerConfig: { apiKey: 'sk-x' },
      backend,
      firstTurnPreamble: 'YOU ARE A SIDE CHAT',
    })

    // No prewarm: a side chat is never the project's active session, so its
    // backend is cold on the very turn the preamble has to reach.
    expect(backend.started).toBe(false)
    const send = session.send({ content: 'why is this slow?' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await send

    expect(staged).toEqual(['YOU ARE A SIDE CHAT'])
  })

  it('is absent without the option, so an ordinary session is untouched', async () => {
    const { session, backend } = makeSession()

    const send = session.send({ content: 'hi' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await send

    expect(backend.sendCalls[0]?.content).toBe('hi')
  })

  it('delivers pendingForkPreamble on a persisted fork with copied messages, consumes once, and restores on failure', async () => {
    const consumed: string[] = []
    const prior: ChatMessage = {
      id: 'u0', role: 'user', status: 'complete', content: [{ type: 'text', text: 'earlier' }],
      createdAt: '', providerId: 'acp-antigravity',
    }
    const { session, backend } = makeSession({
      initialMessages: [prior],
      pendingForkPreamble: 'FORK CONTEXT',
      onForkPreambleConsumed: (sid) => consumed.push(sid),
    })

    backend.send = vi.fn().mockRejectedValueOnce(new Error('boot failed')).mockResolvedValueOnce(undefined)
    await expect(session.send({ content: 'try one' })).rejects.toThrow('boot failed')
    expect(consumed).toEqual([])
    expect((backend.send as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]?.content).toBe('FORK CONTEXT\n\ntry one')

    await session.send({ content: 'retry one' })
    expect(consumed).toEqual(['sess-1'])
    expect((backend.send as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]?.content).toBe('FORK CONTEXT\n\nretry one')

    await session.send({ content: 'turn two' })
    expect((backend.send as ReturnType<typeof vi.fn>).mock.calls[2]?.[0]?.content).toBe('turn two')
    expect(consumed).toEqual(['sess-1'])
  })
})

describe('Session read receipt', () => {
  const reply: ChatMessage = {
    id: 'reply-1', role: 'assistant', status: 'complete', content: [{ type: 'text', text: 'done' }],
    createdAt: '', providerId: 'claude',
  }

  const finishRun = (backend: FakeBackend) => {
    backend.emit({ type: 'message_start', message: { ...reply, status: 'streaming' } })
    backend.emit({ type: 'message_complete', messageId: 'reply-1', metadata: {} })
    backend.emit({ type: 'status_change', status: 'idle' })
  }

  it('counts restored history as read, so a cold client does not see old completions as new', () => {
    const { session } = makeSession({ initialMessages: [reply] })
    expect(session.seenCompletedMessageId).toBe('reply-1')
  })

  it('keeps a receipt carried over from an earlier dispose, unread included', () => {
    expect(makeSession({ initialMessages: [reply], seenCompletedMessageId: null }).session.seenCompletedMessageId).toBeNull()
  })

  it('records the latest completion as read when the session comes on screen, once per completion', () => {
    const { session, backend } = makeSession()
    finishRun(backend)
    const received: AgentEvent[] = []
    session.on((e) => received.push(e))
    expect(session.seenCompletedMessageId).toBeNull()

    session.setForeground(true)
    expect(session.seenCompletedMessageId).toBe('reply-1')
    expect(received).toEqual([expect.objectContaining({ type: 'session_seen', messageId: 'reply-1', sessionId: 'sess-1' })])

    // A second viewer (mosaic tile) and an explicit phone receipt add nothing new.
    session.setForeground(true)
    session.markSeen()
    expect(received).toHaveLength(1)
  })

  it('reads a run that finishes while on screen, after the idle itself', () => {
    const { session, backend } = makeSession()
    session.setForeground(true)
    const received: AgentEvent[] = []
    session.on((e) => received.push(e))

    backend.emit({ type: 'message_start', message: { ...reply, status: 'streaming' } })
    backend.emit({ type: 'message_complete', messageId: 'reply-1', metadata: {} })
    backend.emit({ type: 'status_change', status: 'idle' })

    expect(received.map((e) => e.type)).toEqual(['message_start', 'message_complete', 'status_change', 'session_seen'])
    expect(session.seenCompletedMessageId).toBe('reply-1')
  })

  it('does not count a receipt as agent activity: recency and idle release are untouched', () => {
    const { session, backend } = makeSession()
    finishRun(backend)
    backend.activeRuntime = true
    const lastEventAt = session.snapshot.lastEventAt
    const idleAt = Date.now() + 60_000
    expect(session.isRuntimeIdle(idleAt, 30_000)).toBe(true)

    session.markSeen()
    expect(session.snapshot.lastEventAt).toBe(lastEventAt)
    expect(session.isRuntimeIdle(idleAt, 30_000)).toBe(true)
  })

  it('does not count a mod redraw as agent activity', () => {
    const { session, backend } = makeSession()
    finishRun(backend)
    backend.activeRuntime = true
    const lastEventAt = session.snapshot.lastEventAt
    const idleAt = Date.now() + 60_000
    vi.setSystemTime(idleAt - 1_000)
    try {
      backend.emit({ type: 'mod_invalidate' })
      backend.emit({ type: 'mod_ui_state', available: true })
      expect(session.snapshot.lastEventAt).toBe(lastEventAt)
      expect(session.isRuntimeIdle(idleAt, 30_000)).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('detaches a mod client that attached through it, once', async () => {
    const { session, backend } = makeSession()
    const modUi = vi.fn(async () => ({ surfaces: [] }))
    Object.assign(backend, { modUi })
    void session.send({ content: 'hi' })
    await vi.waitFor(() => expect(backend.started).toBe(true))

    session.detachModClient('mobile-dev-A')
    expect(modUi).not.toHaveBeenCalled()
    await session.modUi('attach', { surface: 'mobile', clientId: 'mobile-dev-A' })
    session.detachModClient('mobile-dev-A')
    session.detachModClient('mobile-dev-A')
    await vi.waitFor(() => expect(modUi).toHaveBeenCalledTimes(2))
    expect(modUi).toHaveBeenLastCalledWith('detach', { clientId: 'mobile-dev-A' })
    backend.resolveSend?.()
  })

  it('persists an off-screen completion as unread, and a later read as that message', () => {
    const receipts: Array<string | null> = []
    const { session, backend } = makeSession({ onSeenReceipt: (_sessionId, receipt) => { receipts.push(receipt) } })
    finishRun(backend)
    expect(receipts).toEqual([''])
    session.markSeen()
    expect(receipts).toEqual(['', 'reply-1'])
    session.markUnseen()
    expect(receipts).toEqual(['', 'reply-1', ''])
  })

  it('leaves a run that finishes off screen unread until a client reports it', () => {
    const { session, backend } = makeSession()
    finishRun(backend)
    expect(session.seenCompletedMessageId).toBeNull()

    session.markSeen()
    expect(session.seenCompletedMessageId).toBe('reply-1')
  })

  it('marks a read completion unread again, and leaves an unread one alone', () => {
    const { session, backend } = makeSession()
    finishRun(backend)
    session.markSeen()
    const received: AgentEvent[] = []
    session.on((e) => received.push(e))
    const lastEventAt = session.snapshot.lastEventAt

    session.markUnseen()
    expect(session.seenCompletedMessageId).toBeNull()
    expect(received).toEqual([expect.objectContaining({ type: 'session_unseen', sessionId: 'sess-1' })])
    expect(session.snapshot.lastEventAt).toBe(lastEventAt)

    session.markUnseen()
    expect(received).toHaveLength(1)
  })

  it('marks off-screen completions seen and ignores markUnseen while bot-controlled', () => {
    const receipts: Array<string | null> = []
    let botControlled = true
    const { session, backend } = makeSession({
      onSeenReceipt: (_sessionId, receipt) => { receipts.push(receipt) },
      isBotControlled: () => botControlled,
    })
    const received: AgentEvent[] = []
    session.on((e) => received.push(e))

    finishRun(backend)
    expect(receipts).toEqual(['reply-1'])
    expect(session.seenCompletedMessageId).toBe('reply-1')
    expect(received.map((e) => e.type)).toEqual(['message_start', 'message_complete', 'status_change', 'session_seen'])
    expect(received.find((e) => e.type === 'status_change')).toMatchObject({ status: 'idle', botControlled: true })

    session.markUnseen()
    expect(session.seenCompletedMessageId).toBe('reply-1')
    expect(received.some((e) => e.type === 'session_unseen')).toBe(false)

    botControlled = false
    backend.emit({ type: 'message_start', message: { ...reply, id: 'reply-2', status: 'streaming' } })
    backend.emit({ type: 'message_complete', messageId: 'reply-2', metadata: {} })
    backend.emit({ type: 'status_change', status: 'idle' })
    expect(receipts).toEqual(['reply-1', ''])
    expect(session.seenCompletedMessageId).toBe('reply-1')
  })
})

describe('Session activity status', () => {
  it('follows backend events, not the send call: a continuation turn stays streaming', () => {
    const { session, backend } = makeSession()
    expect(session.activityStatus()).toBe('idle')
    backend.emit({ type: 'message_start', message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' } })
    expect(session.snapshot.status).toBe('idle')
    expect(session.activityStatus()).toBe('streaming')
    backend.emit({ type: 'status_change', status: 'background' })
    expect(session.activityStatus()).toBe('background')
    backend.emit({ type: 'status_change', status: 'error' })
    expect(session.activityStatus()).toBe('error')
    backend.emit({ type: 'status_change', status: 'idle' })
    expect(session.activityStatus()).toBe('idle')
  })

  it('reads live from an accepted send until the backend answers, and a new run drops the old settled status', async () => {
    const { session, backend } = makeSession()
    backend.emit({ type: 'status_change', status: 'error' })
    const sending = session.send({ content: 'hi' })
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(1))
    // Spawned and sent, but no run event yet.
    expect(session.activityStatus()).toBe('streaming')
    backend.emit({ type: 'message_start', message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' } })
    backend.emit({ type: 'message_interrupted', messageId: 'a1' })
    expect(session.activityStatus()).toBe('idle')
    backend.resolveSend?.()
    await sending
    expect(session.activityStatus()).toBe('idle')
  })

  it('tracks a realtime call from start to close or error', () => {
    const { session, backend } = makeSession()
    backend.emit({ type: 'realtime_started', version: 'v1' })
    expect(session.realtimeActive).toBe(true)
    backend.emit({ type: 'realtime_error', error: 'lost' })
    expect(session.realtimeActive).toBe(false)
    backend.emit({ type: 'realtime_started', version: 'v1' })
    backend.emit({ type: 'realtime_closed' })
    expect(session.realtimeActive).toBe(false)
  })

  it('tells every client what a released runtime can no longer be doing, since no backend reports its teardown', async () => {
    const { session, backend } = makeSession()
    backend.activeRuntime = true
    backend.emit({ type: 'status_change', status: 'error' })
    backend.emit({ type: 'realtime_started', version: 'v1' })
    const received: AgentEvent[] = []
    session.on((event) => received.push(event))
    await session.releaseRuntime('idle')
    expect(session.activityStatus()).toBe('idle')
    expect(session.realtimeActive).toBe(false)
    expect(received.map((event) => event.type === 'status_change' ? `status_change:${event.status}` : event.type))
      .toEqual(['realtime_closed', 'status_change:idle'])
  })

  it('announces nothing when the released runtime was already idle', async () => {
    const { session, backend } = makeSession()
    backend.activeRuntime = true
    const received: AgentEvent[] = []
    session.on((event) => received.push(event))
    await session.releaseRuntime('idle')
    expect(received).toEqual([])
  })

  it('does not end the wait of a send that rebuilds the runtime for its own turn', async () => {
    const { session, backend } = makeSession()
    const first = session.send({ content: 'one' })
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(1))
    backend.resolveSend?.()
    await first
    backend.emit({ type: 'status_change', status: 'error' })
    const received: AgentEvent[] = []
    session.on((event) => received.push(event))
    const second = session.send({ content: 'two', effort: 'high' })
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(2))
    expect(backend.rebuildCalls).toHaveLength(1)
    expect(received.some((event) => event.type === 'status_change')).toBe(false)
    expect(session.activityStatus()).toBe('streaming')
    backend.resolveSend?.()
    await second
  })

  it('keeps an open voice call from being released as idle', () => {
    const { session, backend } = makeSession()
    backend.activeRuntime = true
    backend.emit({ type: 'realtime_started', version: 'v1' })
    expect(session.isRuntimeIdle(Number.MAX_SAFE_INTEGER, 0)).toBe(false)
    backend.emit({ type: 'realtime_closed' })
    expect(session.isRuntimeIdle(Number.MAX_SAFE_INTEGER, 0)).toBe(true)
  })
})

describe('Session event forwarding', () => {
  it('forwards backend events with sessionId tagged', async () => {
    const { session, backend } = makeSession()
    const received: AgentEvent[] = []
    session.on((e) => received.push(e))

    backend.emit({ type: 'status_change', status: 'streaming' })
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ type: 'status_change', status: 'streaming', sessionId: 'sess-1' })
  })

  it('unsubscribe stops delivery', async () => {
    const { session, backend } = makeSession()
    const received: AgentEvent[] = []
    const unsub = session.on((e) => received.push(e))
    unsub()
    backend.emit({ type: 'status_change', status: 'idle' })
    expect(received).toHaveLength(0)
  })

  it('tracks currentMessageId from message_start / clears on message_complete', async () => {
    const { session, backend } = makeSession()
    backend.emit({
      type: 'message_start',
      message: { id: 'msg-99', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    expect(session.snapshot.currentMessageId).toBe('msg-99')
    backend.emit({ type: 'message_complete', messageId: 'msg-99', metadata: {} })
    expect(session.snapshot.currentMessageId).toBeNull()
  })

  it('captures providerSessionId from backend', async () => {
    const { session, backend } = makeSession()
    expect(session.snapshot.providerSessionId).toBeNull()
    backend.fireProviderSessionId('sdk-xyz')
    expect(session.snapshot.providerSessionId).toBe('sdk-xyz')
  })

  it('records lastEventAt in snapshot when an event is forwarded', () => {
    const { session, backend } = makeSession()
    expect(session.snapshot.lastEventAt).toBe(0)

    const before = Date.now()
    backend.emit({ type: 'status_change', status: 'streaming' })
    const after = Date.now()

    expect(session.snapshot.lastEventAt).toBeGreaterThanOrEqual(before)
    expect(session.snapshot.lastEventAt).toBeLessThanOrEqual(after)
    expect(session.lastEventAt).toBe(session.snapshot.lastEventAt)
  })

  it('traces every emitted event via agent.emit with currentMessageId fallback', () => {
    const { session, backend } = makeSession()
    traceMock.mockClear()
    backend.emit({
      type: 'message_start',
      message: { id: 'msg-42', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.emit({ type: 'content_delta', messageId: 'msg-42', delta: { type: 'text', text: 'hi' } })
    backend.emit({ type: 'status_change', status: 'streaming' })

    expect(traceMock).toHaveBeenCalledTimes(3)
    const first = traceMock.mock.calls[0]
    expect(first[0]).toBe('agent.emit')
    expect(first[1]).toBe('message_start')
    expect(first[2]).toMatchObject({ type: 'message_start', sessionId: session.id })

    const statusCall = traceMock.mock.calls[2]
    expect(statusCall[1]).toBe('status_change')
    expect(statusCall[3]).toBe('msg-42')
  })
})

describe('Session - passes provider config into backend.start', () => {
  it('includes cwd, config, permissionMode, resumedProviderSessionId', async () => {
    const { session, backend } = makeSession({
      cwd: '/tmp/worktree',
      providerConfig: { apiKey: 'sk-abc', model: 'claude-opus-4-8' },
      permissionMode: 'acceptEdits',
      resumedProviderSessionId: 'prior-thread',
    })
    const promise = session.send({ content: 'hello' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.startOpts).toMatchObject({
      cwd: '/tmp/worktree',
      config: { apiKey: 'sk-abc', model: 'claude-opus-4-8' },
      permissionMode: 'acceptEdits',
      providerSessionId: 'prior-thread',
    })
    backend.resolveSend?.()
    await promise
  })

  it('forwards the unattended flag only when set (automation runs)', async () => {
    const attended = makeSession()
    const p1 = attended.session.send({ content: 'hi' })
    await new Promise((r) => setTimeout(r, 0))
    expect(attended.backend.startOpts).not.toHaveProperty('unattended')
    attended.backend.resolveSend?.()
    await p1

    const unattended = makeSession({ unattended: true })
    const p2 = unattended.session.send({ content: 'hi' })
    await new Promise((r) => setTimeout(r, 0))
    expect(unattended.backend.startOpts?.unattended).toBe(true)
    unattended.backend.resolveSend?.()
    await p2
  })
})

describe('Session message accumulation', () => {
  it('appends a user message to snapshot on send()', async () => {
    const { session, backend } = makeSession()
    const promise = session.send({ content: 'hello world', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))

    expect(session.snapshot.messages).toHaveLength(1)
    expect(session.snapshot.messages[0]).toMatchObject({
      id: 'u1',
      role: 'user',
      content: [{ type: 'text', text: 'hello world' }],
    })

    backend.resolveSend?.()
    await promise
  })

  it('accepts initialMessages on construction (for resume)', () => {
    const initial: ChatMessage[] = [
      { id: 'u0', role: 'user', status: 'complete', content: [{ type: 'text', text: 'older' }], createdAt: '2025-01-01', providerId: 'local' },
      { id: 'a0', role: 'assistant', status: 'complete', content: [{ type: 'text', text: 'older reply' }], createdAt: '2025-01-02', providerId: 'claude' },
    ]
    const { session } = makeSession({
      initialMessages: initial,
      initialTotalCostUsd: 0.42,
      initialContextTokens: 1234,
    })
    expect(session.snapshot.messages).toEqual(initial)
    expect(session.snapshot.totalCostUsd).toBe(0.42)
    expect(session.snapshot.contextTokens).toBe(1234)
  })

  it('accumulates content_delta into the streaming assistant message (claude)', () => {
    const { session, backend } = makeSession()
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'Hello' } })
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: ' world' } })

    const msg = session.snapshot.messages.find((m) => m.id === 'a1')
    expect(msg?.content).toEqual([{ type: 'text', text: 'Hello world' }])
  })

  it('accumulates content_delta for acp harness and keeps text on message_complete', () => {
    const { session, backend } = makeSession({ harnessId: 'acp-grok', providerId: 'acp-base' })
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'acp' },
    })
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'Hi' } })
    backend.emit({ type: 'message_complete', messageId: 'a1' })

    const msg = session.snapshot.messages.find((m) => m.id === 'a1')
    expect(msg?.status).toBe('complete')
    expect(msg?.content).toEqual([{ type: 'text', text: 'Hi' }])
  })

  // Regression: dsh speaks the message-lifecycle dialect but used to fall through to the
  // Codex reducer, which drops content_delta and then finalizes the message
  // with empty text. Live rendering hid it; reopening showed user turns only.
  it('accumulates content_delta for dsh harness and keeps text on message_complete', () => {
    const { session, backend } = makeSession({ harnessId: 'dsh', providerId: 'dsh-base' })
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'dsh' },
    })
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'Hi' } })
    backend.emit({ type: 'message_complete', messageId: 'a1' })

    const msg = session.snapshot.messages.find((m) => m.id === 'a1')
    expect(msg?.status).toBe('complete')
    expect(msg?.content).toEqual([{ type: 'text', text: 'Hi' }])
  })

  it('tags emitted events with a monotonic per-session seq and tracks _lastAppliedSeq on streaming message', () => {
    const { session, backend } = makeSession()
    const seen: number[] = []
    session.on((ev) => {
      if (typeof ev.seq === 'number') seen.push(ev.seq)
    })
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'X' } })
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'Y' } })

    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeGreaterThan(seen[i - 1])
    }
    const msg = session.snapshot.messages.find((m) => m.id === 'a1')
    expect(msg?._lastAppliedSeq).toBe(seen[seen.length - 1])
    expect(msg?.content).toEqual([{ type: 'text', text: 'XY' }])
  })

  it('ignores a replayed content_delta whose (epoch, seq) was already applied', () => {
    const { session, backend } = makeSession()
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    const captured: Array<{ epoch?: number; seq?: number }> = []
    session.on((ev) => {
      if (ev.type === 'content_delta') captured.push({ epoch: ev.epoch, seq: ev.seq })
    })
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'Hello' } })
    const first = captured[0]

    backend.emit(({
      type: 'content_delta',
      messageId: 'a1',
      delta: { type: 'text', text: 'Hello' },
      seq: first.seq,
      epoch: first.epoch,
    } as unknown as Parameters<typeof backend.emit>[0]))

    const msg = session.snapshot.messages.find((m) => m.id === 'a1')
    expect(msg?.content).toEqual([{ type: 'text', text: 'Hello' }])
  })

  it('updates totalCostUsd and contextTokens from message_complete metadata', () => {
    const { session, backend } = makeSession()
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.emit({
      type: 'message_complete',
      messageId: 'a1',
      metadata: {
        costUsd: 0.017,
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          cacheReadInputTokens: 200,
          cacheCreationInputTokens: 30,
        },
      },
    })
    expect(session.snapshot.totalCostUsd).toBe(0.017)
    expect(session.snapshot.contextTokens).toBe(330)
    expect(session.snapshot.messages.find((m) => m.id === 'a1')?.status).toBe('complete')
  })

  it('dispatches codex events through codex reducer when harnessId=codex', () => {
    const { session, backend } = makeSession({
      harnessId: 'codex',
      initialMessages: [
        { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'codex' },
      ],
    })
    backend.emit({
      type: 'codex_thread_started',
      messageId: 'a1',
      threadId: 'thread-abc',
      projectPath: '/tmp/proj',
      sessionId: 'sess-1',
    })
    const msg = session.snapshot.messages.find((m) => m.id === 'a1')
    expect(msg?.metadata?.codex?.threadId).toBe('thread-abc')
  })

  it('ignores a replayed codex content_delta with stale (epoch, seq)', () => {
    const { session, backend } = makeSession({
      harnessId: 'codex',
      initialMessages: [
        { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'codex' },
      ],
    })
    const captured: Array<{ epoch?: number; seq?: number }> = []
    session.on((ev) => {
      if (ev.type === 'content_delta') captured.push({ epoch: ev.epoch, seq: ev.seq })
    })
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'thinking', id: 'item-1', thinking: 'thinking...' } })
    const first = captured[0]

    backend.emit(({
      type: 'content_delta',
      messageId: 'a1',
      delta: { type: 'thinking', id: 'item-1', thinking: 'DIFFERENT' },
      epoch: first.epoch,
      seq: first.seq,
    } as unknown as Parameters<typeof backend.emit>[0]))

    const msg = session.snapshot.messages.find((m) => m.id === 'a1')
    expect(msg?.content).toMatchObject([{ type: 'thinking', thinking: 'thinking...' }])
  })

  it('codex message_start appends the assistant placeholder to _messages', () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    expect(session.snapshot.messages).toHaveLength(0)
    backend.emit({
      type: 'message_start',
      message: { id: 'codex_msg_1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'codex' },
    })
    expect(session.snapshot.messages.find((m) => m.id === 'codex_msg_1')).toBeDefined()
    expect(session.snapshot.currentMessageId).toBe('codex_msg_1')
  })

  it('codex message_complete keeps the streamed content and stores metadata.codex', () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    backend.emit({
      type: 'message_start',
      message: { id: 'codex_m2', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'codex' },
    })
    backend.emit({ type: 'content_delta', messageId: 'codex_m2', delta: { type: 'text', id: 'reply', text: 'all done', parentToolUseId: null } })
    backend.emit({
      type: 'message_complete',
      messageId: 'codex_m2',
      metadata: {
        codex: {
          finalResponse: 'all done',
          durationMs: 42,
          items: [],
          threadId: 'thread-42',
          turnId: 'turn-42',
          usage: null,
        },
      } as unknown as Record<string, unknown>,
    })
    const finished = session.snapshot.messages.find((m) => m.id === 'codex_m2')
    expect(finished?.status).toBe('complete')
    expect(finished?.content).toEqual([{ type: 'text', id: 'reply', text: 'all done', parentToolUseId: null }])
    // Persisted turn ids let fork/rewind and the realtime thread view match this row.
    expect(finished?.metadata?.codex?.turnId).toBe('turn-42')
  })

  it('codex message_complete forwards consumedTokens computed by the main runtime', () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    const captured: AgentEvent[] = []
    session.on((e) => captured.push(e))
    const firstUsage = {
      totalInputTokens: 5628794,
      totalCachedInputTokens: 4912768,
      totalCacheWriteInputTokens: 0,
      totalOutputTokens: 48132,
      lastInputTokens: 67647,
      lastCachedInputTokens: 0,
      lastCacheWriteInputTokens: 0,
      lastOutputTokens: 21554,
      reasoningOutputTokens: 28942,
      contextWindow: 258400,
    }
    const finalUsage = {
      totalInputTokens: 5696441,
      totalCachedInputTokens: 4980224,
      totalCacheWriteInputTokens: 0,
      totalOutputTokens: 49016,
      lastInputTokens: 67647,
      lastCachedInputTokens: 67456,
      lastCacheWriteInputTokens: 0,
      lastOutputTokens: 884,
      reasoningOutputTokens: 29826,
      contextWindow: 258400,
    }

    backend.emit({
      type: 'message_start',
      message: { id: 'codex_m2_tokens', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'codex' },
    })
    backend.emit({
      type: 'message_usage',
      messageId: 'codex_m2_tokens',
      inputTokens: firstUsage.lastInputTokens,
      outputTokens: firstUsage.lastOutputTokens,
      codexUsage: firstUsage,
    })
    backend.emit({
      type: 'message_usage',
      messageId: 'codex_m2_tokens',
      inputTokens: finalUsage.lastInputTokens,
      outputTokens: finalUsage.lastOutputTokens,
      codexUsage: finalUsage,
    })
    backend.emit({
      type: 'message_complete',
      messageId: 'codex_m2_tokens',
      metadata: {
        codex: {
          finalResponse: 'all done',
          durationMs: 42,
          items: [],
          threadId: 'thread-42',
          usage: finalUsage,
        },
      } as unknown as Record<string, unknown>,
    })

    const finished = session.snapshot.messages.find((m) => m.id === 'codex_m2_tokens')
    expect(finished?.metadata?.consumedTokens).toEqual({ input: 67838, output: 22438 })
    const completeEvent = captured.find((e) => e.type === 'message_complete') as Extract<AgentEvent, { type: 'message_complete' }> | undefined
    expect(completeEvent?.metadata?.consumedTokens).toEqual({ input: 67838, output: 22438 })
  })

  it('codex message_interrupted finalizes the assistant message with interrupted status', () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    backend.emit({
      type: 'message_start',
      message: { id: 'codex_m3', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'codex' },
    })
    backend.emit({ type: 'content_delta', messageId: 'codex_m3', delta: { type: 'text', id: 'reply', text: 'Partial', parentToolUseId: null } })
    backend.emit({ type: 'message_interrupted', messageId: 'codex_m3' })
    const finished = session.snapshot.messages.find((m) => m.id === 'codex_m3')
    expect(finished?.status).toBe('interrupted')
    // The interrupted badge reports the stop; the content keeps what streamed.
    expect(finished?.content).toEqual([{ type: 'text', id: 'reply', text: 'Partial', parentToolUseId: null }])
  })

  it('dispatchBackendCommand(codex.plan_approval) writes metadata.codex.planApproval and emits codex_plan_approval', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    backend.emit({
      type: 'message_start',
      message: { id: 'codex_plan_1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'codex' },
    })
    backend.emit({
      type: 'message_complete',
      messageId: 'codex_plan_1',
      metadata: {
        codex: {
          finalResponse: 'please approve',
          durationMs: 10,
          items: [],
          threadId: 'thread-plan',
          usage: null,
        },
      } as unknown as Record<string, unknown>,
    })
    const captured: AgentEvent[] = []
    session.on((e) => captured.push(e))

    await session.dispatchBackendCommand({ kind: 'codex.plan_approval', messageId: 'codex_plan_1', status: 'approved', feedback: 'LGTM' })

    const msg = session.snapshot.messages.find((m) => m.id === 'codex_plan_1')
    expect(msg?.metadata?.codex?.planApproval).toEqual({ status: 'approved', feedback: 'LGTM' })

    const approvalEvt = captured.find((e) => e.type === 'codex_plan_approval') as Extract<AgentEvent, { type: 'codex_plan_approval' }> | undefined
    expect(approvalEvt?.messageId).toBe('codex_plan_1')
    expect(approvalEvt?.status).toBe('approved')
    expect(approvalEvt?.feedback).toBe('LGTM')
    expect(approvalEvt?.sessionId).toBe('sess-1')
    expect(approvalEvt?.projectPath).toBe('/tmp/proj')
  })

  it('dispatchBackendCommand(codex.steer) appends user message and forwards to backend.handleCommand', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    await session.dispatchBackendCommand({
      kind: 'codex.steer',
      input: 'keep going',
      newUserMessageId: 'user-steer-1',
      newUserText: 'keep going',
      newAssistantMessageId: 'asst-steer-1',
    })
    const userMsg = session.snapshot.messages.find((m) => m.id === 'user-steer-1')
    expect(userMsg?.role).toBe('user')
    expect(userMsg?.content).toEqual([{ type: 'text', text: 'keep going' }])
    expect(backend.commandCalls[0]).toMatchObject({ kind: 'codex.steer', input: 'keep going', newUserMessageId: 'user-steer-1' })
  })

  it('does not persist an async answer when steer fails', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    backend.emit({ type: 'status_change', status: 'streaming' })
    vi.spyOn(backend, 'handleCommand').mockRejectedValueOnce(new Error('No active turn'))
    await expect(session.dispatchBackendCommand({
      kind: 'codex.steer', input: 'Production',
      newUserMessageId: 'codex_async_answer:question-1', newUserText: 'Production',
    })).rejects.toThrow('No active turn')
    expect(session.snapshot.messages).toHaveLength(0)
  })

  it('dispatchBackendCommand(codex.steer) without user info skips append but still forwards', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    await session.dispatchBackendCommand({ kind: 'codex.steer', input: 'raw' })
    expect(session.snapshot.messages).toHaveLength(0)
    expect(backend.commandCalls[0]).toEqual({ kind: 'codex.steer', input: 'raw' })
  })

  it('dispatchBackendCommand(codex.steer_queued) only forwards during an active Codex turn', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })
    const pending = session.send({ content: 'first' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    backend.emit({ type: 'status_change', status: 'streaming' })

    await session.dispatchBackendCommand({ kind: 'codex.steer_queued', clientMessageId: 'queued-1' })
    expect(backend.commandCalls[0]).toEqual({ kind: 'codex.steer_queued', clientMessageId: 'queued-1' })

    backend.resolveSend?.()
    await pending
  })

  it('dispatchBackendCommand(codex.steer_queued) rejects when the Codex turn is idle', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex' })

    await expect(session.dispatchBackendCommand({ kind: 'codex.steer_queued', clientMessageId: 'queued-1' }))
      .rejects.toThrow('active Codex turn')
    expect(backend.commandCalls).toHaveLength(0)
  })

  it('dispatchBackendCommand(claude.steer_queued) only forwards during an active Claude turn', async () => {
    const { session, backend } = makeSession({ harnessId: 'claude' })
    const pending = session.send({ content: 'first' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    backend.emit({ type: 'status_change', status: 'streaming' })

    await session.dispatchBackendCommand({ kind: 'claude.steer_queued', clientMessageId: 'queued-1' })
    expect(backend.commandCalls[0]).toEqual({ kind: 'claude.steer_queued', clientMessageId: 'queued-1' })

    backend.resolveSend?.()
    await pending
  })

  it('dispatchBackendCommand(claude.steer_queued) rejects when the Claude turn is idle', async () => {
    const { session, backend } = makeSession({ harnessId: 'claude' })

    await expect(session.dispatchBackendCommand({ kind: 'claude.steer_queued', clientMessageId: 'queued-1' }))
      .rejects.toThrow('active Claude turn')
    expect(backend.commandCalls).toHaveLength(0)
  })

  it('dispatchBackendCommand(acp.steer_queued) only forwards during an active ACP turn', async () => {
    const { session, backend } = makeSession({ harnessId: 'acp-grok' })
    const pending = session.send({ content: 'first' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    backend.emit({ type: 'status_change', status: 'streaming' })

    await session.dispatchBackendCommand({ kind: 'acp.steer_queued', clientMessageId: 'queued-1' })
    expect(backend.commandCalls[0]).toEqual({ kind: 'acp.steer_queued', clientMessageId: 'queued-1' })

    backend.resolveSend?.()
    await pending
  })
})

describe('Session ACP rewind', () => {
  it('maps a checkpointed user message onto Grok prompt index before rewindFiles', async () => {
    const { session, backend } = makeSession({
      harnessId: 'acp-grok',
      initialMessages: [
        {
          id: 'u0', role: 'user', status: 'complete', content: [], createdAt: '',
          providerId: 'local', checkpointId: 'u0',
        },
        {
          id: 'a0', role: 'assistant', status: 'complete', content: [], createdAt: '',
          providerId: 'local',
        },
        {
          id: 'u1', role: 'user', status: 'complete', content: [], createdAt: '',
          providerId: 'local', checkpointId: 'u1',
        },
      ],
    })
    const result = await session.rewindFiles('u1', { includeConversation: true })
    expect(result.canRewind).toBe(true)
    expect(backend.rewindFilesCalls).toEqual([{ id: '1', opts: { includeConversation: true } }])
  })

  it('maps conversation rewind onto Grok prompt index', async () => {
    const { session, backend } = makeSession({
      harnessId: 'acp-grok',
      initialMessages: [
        {
          id: 'u0', role: 'user', status: 'complete', content: [], createdAt: '',
          providerId: 'local', checkpointId: 'u0',
        },
      ],
    })
    await session.rewindConversation('u0')
    expect(backend.rewindConversationCalls).toEqual(['0'])
  })
})

describe('Session persist hook', () => {
  it('fires onStateChange on user message append', async () => {
    const calls: SessionStateChange[] = []
    const { session, backend } = makeSession({
      onStateChange: (s) => calls.push(s),
    })
    const promise = session.send({ content: 'first', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))

    expect(calls.length).toBeGreaterThanOrEqual(1)
    const first = calls[0]
    expect(first.sid).toBe('sess-1')
    expect(first.messages.some((m) => m.id === 'u1')).toBe(true)
    expect(first.title).toBe('first')
    expect(first.messagePersistMode.kind).toBe('incremental')
    if (first.messagePersistMode.kind === 'incremental') {
      expect(first.messagePersistMode.dirtyMessageIds).toContain('u1')
    }

    backend.resolveSend?.()
    await promise
  })

  it('persists empty transcript when truncating at the first checkpoint (index 0)', () => {
    const calls: SessionStateChange[] = []
    const { session } = makeSession({
      onStateChange: (s) => calls.push(s),
      initialMessages: [
        {
          id: 'u0',
          role: 'user',
          status: 'complete',
          content: [{ type: 'text', text: 'first' }],
          createdAt: '2026-01-01T00:00:00Z',
          providerId: 'local',
          checkpointId: 'cp-0',
        },
        {
          id: 'a0',
          role: 'assistant',
          status: 'complete',
          content: [{ type: 'text', text: 'reply' }],
          createdAt: '2026-01-01T00:00:01Z',
          providerId: 'claude',
        },
      ],
    })
    calls.length = 0
    session.truncateMessagesAt('cp-0')
    expect(session.snapshot.messages).toHaveLength(0)
    expect(calls).toHaveLength(1)
    expect(calls[0].messages).toEqual([])
    expect(calls[0].messagePersistMode.kind).toBe('incremental')
  })

  it('retains dirty ids when onStateChange throws and resubmits them next save', async () => {
    let failOnce = true
    const modes: SessionStateChange['messagePersistMode'][] = []
    const { session, backend } = makeSession({
      onStateChange: (s) => {
        modes.push(s.messagePersistMode)
        if (failOnce) {
          failOnce = false
          throw new Error('db down')
        }
      },
    })
    const promise = session.send({ content: 'first', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(modes[0]?.kind).toBe('incremental')

    // Complete assistant → second persist should still include u1 if first failed
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.emit({ type: 'message_complete', messageId: 'a1' })
    const last = modes[modes.length - 1]
    expect(last.kind).toBe('incremental')
    if (last.kind === 'incremental') {
      expect(last.dirtyMessageIds).toContain('u1')
      expect(last.dirtyMessageIds).toContain('a1')
    }

    backend.resolveSend?.()
    await promise
  })

  it('fires onStateChange on message_complete with accumulated cost', async () => {
    const calls: SessionStateChange[] = []
    const { session, backend } = makeSession({ onStateChange: (s) => calls.push(s) })
    const promise = session.send({ content: 'hi', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    calls.length = 0

    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.emit({
      type: 'message_complete',
      messageId: 'a1',
      metadata: { costUsd: 0.05, usage: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
    })

    const last = calls[calls.length - 1]
    expect(last).toBeDefined()
    expect(last.totalCostUsd).toBe(0.05)
    expect(last.contextTokens).toBe(10)
    expect(last.messages.find((m) => m.id === 'a1')?.status).toBe('complete')

    backend.resolveSend?.()
    await promise
  })

  it('persists session_recap as a system marker for remote history restore', () => {
    const calls: SessionStateChange[] = []
    const { backend } = makeSession({
      harnessId: 'acp-grok',
      onStateChange: (s) => calls.push(s),
      initialMessages: [
        { id: 'u0', role: 'user', status: 'complete', content: [{ type: 'text', text: 'seed' }], createdAt: '', providerId: 'local' },
        { id: 'a0', role: 'assistant', status: 'complete', content: [{ type: 'text', text: 'done' }], createdAt: '', providerId: 'acp' },
      ],
    })
    const preCount = calls.length
    backend.emit({
      type: 'session_recap',
      summary: 'Wired recap onto mobile restore.',
      auto: true,
    })
    expect(calls.length).toBe(preCount + 1)
    const recap = calls[calls.length - 1].messages.find((m) => m.providerId === 'system')
    expect(recap).toBeDefined()
    const text = (recap!.content[0] as { type: 'text'; text: string }).text
    expect(JSON.parse(text.slice('__turn_meta__:'.length))).toEqual({
      kind: 'recap',
      text: 'Wired recap onto mobile restore.',
      auto: true,
    })
  })

  it('fires onStateChange on message_interrupted and message_error', () => {
    const calls: SessionStateChange[] = []
    const { session, backend } = makeSession({
      onStateChange: (s) => calls.push(s),
      initialMessages: [
        { id: 'u0', role: 'user', status: 'complete', content: [{ type: 'text', text: 'seed' }], createdAt: '', providerId: 'local' },
      ],
    })
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    const preCount = calls.length
    backend.emit({ type: 'message_interrupted', messageId: 'a1' })
    expect(calls.length).toBe(preCount + 1)
    expect(session.snapshot.messages.find((m) => m.id === 'a1')?.status).toBe('interrupted')

    backend.emit({
      type: 'message_start',
      message: { id: 'a2', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    const preCount2 = calls.length
    backend.emit({ type: 'message_error', messageId: 'a2', error: 'boom' })
    expect(calls.length).toBe(preCount2 + 1)
    expect(session.snapshot.messages.find((m) => m.id === 'a2')?.status).toBe('error')
  })

  it('persists structured failure detail so a reloaded turn still shows its error badge', () => {
    const { session, backend } = makeSession()
    backend.emit({
      type: 'message_start',
      message: { id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
    backend.emit({
      type: 'message_error',
      messageId: 'a1',
      error: 'API Error: 529 overloaded',
      errorInfo: { raw: 'API Error: 529 overloaded', code: 'overloaded', httpStatus: 529 },
    })

    const msg = session.snapshot.messages.find((m) => m.id === 'a1')
    expect(msg?.metadata?.errorInfo).toEqual({ raw: 'API Error: 529 overloaded', code: 'overloaded', httpStatus: 529 })
    // The transcript stays clean — the badge, not a text block, carries the failure.
    expect(msg?.content).toEqual([])
  })

  it('switchCwd rebuilds backend with new cwd when session is idle', async () => {
    const { session, backend } = makeSession()
    const p0 = session.send({ content: 'hi', clientMessageId: 'u0' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p0
    expect(session.cwd).toBe('/tmp/proj')

    await session.switchCwd('/tmp/proj/.worktrees/abc')

    expect(session.cwd).toBe('/tmp/proj/.worktrees/abc')
    expect(backend.rebuildCalls).toHaveLength(1)
    expect(backend.rebuildCalls[0].cwd).toBe('/tmp/proj/.worktrees/abc')
  })

  it('switchCwd defers rebuild to next send when session is streaming', async () => {
    const { session, backend } = makeSession()
    const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
    await new Promise((r) => setTimeout(r, 0))
    backend.emit({ type: 'status_change', status: 'streaming' })

    await session.switchCwd('/tmp/proj/.worktrees/abc')
    expect(backend.rebuildCalls).toHaveLength(0)
    expect(session.cwd).toBe('/tmp/proj/.worktrees/abc')

    backend.resolveSend?.()
    await pending

    const p2 = session.send({ content: 'after', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    expect(backend.rebuildCalls[0].cwd).toBe('/tmp/proj/.worktrees/abc')
    backend.resolveSend?.()
    await p2
  })

  it('switchCwd defers rebuild during a continuation turn the send() call no longer covers', async () => {
    const { session, backend } = makeSession()
    const pending = session.send({ content: 'hi', clientMessageId: 'u0' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await pending

    // Queued turn: live stream, but `_status` is already 'ended'. Rebuilding here
    // would kill it, and the SDK reports that as a silent EOF — no terminal event.
    backend.emit({
      type: 'message_start',
      message: {
        id: 'a_queued',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'claude',
      },
    })

    await session.switchCwd('/tmp/proj/.worktrees/abc')
    expect(backend.rebuildCalls).toHaveLength(0)
    expect(session.cwd).toBe('/tmp/proj/.worktrees/abc')
  })

  it('switchCwd defers rebuild while background tasks are running so they are not killed', async () => {
    const { session, backend } = makeSession()
    const p0 = session.send({ content: 'hi', clientMessageId: 'u0' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p0

    backend.hasActiveBackgroundTasksResult = true
    await session.switchCwd('/tmp/proj/.worktrees/abc')
    expect(backend.rebuildCalls).toHaveLength(0)
    expect(session.cwd).toBe('/tmp/proj/.worktrees/abc')

    backend.hasActiveBackgroundTasksResult = false
    const p2 = session.send({ content: 'after', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    expect(backend.rebuildCalls[0].cwd).toBe('/tmp/proj/.worktrees/abc')
    backend.resolveSend?.()
    await p2
  })

  it('switchCwd is a no-op when target matches current cwd', async () => {
    const { session, backend } = makeSession()
    const p0 = session.send({ content: 'boot', clientMessageId: 'u0' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p0
    await session.switchCwd('/tmp/proj')
    expect(backend.rebuildCalls).toHaveLength(0)
  })

  it('switchCwd notifies state change immediately when session has messages', async () => {
    const onStateChange = vi.fn<(snapshot: SessionStateChange) => void>()
    const { session } = makeSession({
      initialMessages: [
        { id: 'u0', role: 'user', status: 'complete', content: [{ type: 'text', text: 'hi' }], createdAt: '', providerId: 'claude-base' },
      ],
      onStateChange,
    })

    await session.switchCwd('/tmp/proj/.worktrees/abc', 'feature/x')

    expect(onStateChange).toHaveBeenCalledTimes(1)
    expect(onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({
      sid: 'sess-1',
      projectPath: '/tmp/proj',
      isWorktree: true,
      worktreePath: '/tmp/proj/.worktrees/abc',
      gitBranch: 'feature/x',
    }))
  })

  describe('applyWorktreeSelection', () => {
    const conversation: ChatMessage[] = [
      { id: 'u0', role: 'user', status: 'complete', content: [{ type: 'text', text: 'hi' }], createdAt: '', providerId: 'claude-base' },
    ]

    it('a view that falls back to the project root cannot pull a worktree conversation out of its worktree', async () => {
      const onStateChange = vi.fn<(snapshot: SessionStateChange) => void>()
      const { session, backend } = makeSession({
        cwd: '/tmp/proj/.worktrees/abc', gitBranch: 'feature/x', initialMessages: conversation, onStateChange,
      })

      await session.applyWorktreeSelection('/tmp/proj')

      expect(session.snapshot).toEqual(expect.objectContaining({
        cwd: '/tmp/proj/.worktrees/abc', isWorktree: true, worktreePath: '/tmp/proj/.worktrees/abc', gitBranch: 'feature/x',
      }))
      expect(onStateChange).not.toHaveBeenCalled()
      expect(backend.rebuildCalls).toHaveLength(0)
    })

    it('a conversation can still have a branch attached to the worktree it runs in', async () => {
      const { session } = makeSession({ cwd: '/tmp/proj/.worktrees/abc', gitBranch: null, initialMessages: conversation })

      await session.applyWorktreeSelection('/tmp/proj/.worktrees/abc', 'feature/y')

      expect(session.snapshot.gitBranch).toBe('feature/y')
    })

    it('a session that has not run yet takes the picked worktree', async () => {
      const { session } = makeSession()

      await session.applyWorktreeSelection('/tmp/proj/.worktrees/abc', 'feature/x')

      expect(session.snapshot).toEqual(expect.objectContaining({
        cwd: '/tmp/proj/.worktrees/abc', isWorktree: true, gitBranch: 'feature/x',
      }))
    })
  })

  describe('worktree snapshot fields', () => {
    it('snapshot.isWorktree is false when cwd === projectPath', () => {
      const { session } = makeSession()
      expect(session.snapshot.isWorktree).toBe(false)
      expect(session.snapshot.worktreePath).toBeNull()
      expect(session.snapshot.gitBranch).toBeNull()
    })

    it('snapshot.isWorktree is true when cwd differs from projectPath', () => {
      const { session } = makeSession({ cwd: '/tmp/proj/.worktrees/abc', gitBranch: 'feature/x' })
      expect(session.snapshot.isWorktree).toBe(true)
      expect(session.snapshot.worktreePath).toBe('/tmp/proj/.worktrees/abc')
      expect(session.snapshot.gitBranch).toBe('feature/x')
    })

    it('switchCwd with gitBranch updates both cwd and gitBranch in snapshot', async () => {
      const { session } = makeSession()
      await session.switchCwd('/tmp/proj/.worktrees/abc', 'feature/x')
      expect(session.snapshot.cwd).toBe('/tmp/proj/.worktrees/abc')
      expect(session.snapshot.isWorktree).toBe(true)
      expect(session.snapshot.worktreePath).toBe('/tmp/proj/.worktrees/abc')
      expect(session.snapshot.gitBranch).toBe('feature/x')
    })

    it('switchCwd back to projectPath with null gitBranch clears worktree state', async () => {
      const { session } = makeSession({ cwd: '/tmp/proj/.worktrees/abc', gitBranch: 'feature/x' })
      await session.switchCwd('/tmp/proj', null)
      expect(session.snapshot.isWorktree).toBe(false)
      expect(session.snapshot.worktreePath).toBeNull()
      expect(session.snapshot.gitBranch).toBeNull()
    })

    it('notifyStateChange forwards isWorktree/worktreePath/gitBranch', async () => {
      const captured: Array<{ isWorktree: boolean; worktreePath: string | null; gitBranch: string | null }> = []
      const { session, backend } = makeSession({
        cwd: '/tmp/proj/.worktrees/abc',
        gitBranch: 'feature/x',
        onStateChange: (s) => { captured.push({ isWorktree: s.isWorktree, worktreePath: s.worktreePath, gitBranch: s.gitBranch }) },
      })
      const p = session.send({ content: 'hi', clientMessageId: 'u0' })
      await new Promise((r) => setTimeout(r, 0))
      backend.emit({ type: 'message_complete', messageId: 'a1' } as AgentEvent)
      backend.resolveSend?.()
      await p
      const last = captured[captured.length - 1]
      expect(last.isWorktree).toBe(true)
      expect(last.worktreePath).toBe('/tmp/proj/.worktrees/abc')
      expect(last.gitBranch).toBe('feature/x')
    })

    it('switchCwd on an unsent prewarmed session clears providerSessionId and releases runtime', async () => {
      const { session, backend } = makeSession({ harnessId: 'acp-antigravity', providerId: 'acp-antigravity' })
      backend.activeRuntime = true
      backend.fireProviderSessionId('prewarm-main-id')
      expect(session.getProviderSessionId()).toBe('prewarm-main-id')

      await session.switchCwd('/tmp/proj/.worktrees/abc', 'feature/x')

      expect(session.getProviderSessionId()).toBeNull()
      expect(backend.releaseRuntimeCalls).toBe(1)
      expect(backend.activeRuntime).toBe(false)

      const p = session.send({ content: 'hi', clientMessageId: 'u-wt' })
      await new Promise((r) => setTimeout(r, 0))
      expect(backend.startOpts?.cwd).toBe('/tmp/proj/.worktrees/abc')
      expect(backend.startOpts?.providerSessionId).toBeUndefined()
      backend.emit({ type: 'message_complete', messageId: 'a-wt' } as AgentEvent)
      backend.resolveSend?.()
      await p
    })

    it('switchCwd preserves providerSessionId when only gitBranch changes', async () => {
      const { session, backend } = makeSession({ cwd: '/tmp/proj/.worktrees/abc', gitBranch: null })
      backend.activeRuntime = true
      backend.fireProviderSessionId('wt-session-id')

      await session.switchCwd('/tmp/proj/.worktrees/abc', 'feature/x')

      expect(session.getProviderSessionId()).toBe('wt-session-id')
      expect(backend.releaseRuntimeCalls).toBe(0)
    })
  })

  describe('worktreeMissing', () => {
    it('snapshot.worktreeMissing defaults to false', () => {
      const { session } = makeSession()
      expect(session.snapshot.worktreeMissing).toBe(false)
    })

    it('snapshot.worktreeMissing is true when constructed with missingWorktreePath', () => {
      const { session } = makeSession({ missingWorktreePath: '/tmp/proj/.worktrees/gone' })
      expect(session.snapshot.worktreeMissing).toBe(true)
    })

    it('emits a worktree_missing event on construction when missingWorktreePath is set', () => {
      const captured: AgentEvent[] = []
      const { session } = makeSession({ missingWorktreePath: '/tmp/proj/.worktrees/gone' })
      session.on((e) => captured.push(e))
      const wmEvents = captured.filter((e) => e.type === 'worktree_missing')
      expect(wmEvents).toHaveLength(1)
      const ev = wmEvents[0] as Extract<AgentEvent, { type: 'worktree_missing' }>
      expect(ev.worktreePath).toBe('/tmp/proj/.worktrees/gone')
      expect(ev.fallbackCwd).toBe('/tmp/proj')
      expect((ev as AgentEvent & { sessionId?: string }).sessionId).toBe(session.snapshot.id)
    })

    it('does NOT emit worktree_missing when missingWorktreePath is not set', () => {
      const captured: AgentEvent[] = []
      const { session } = makeSession({ cwd: '/tmp/proj/.worktrees/feat' })
      session.on((e) => captured.push(e))
      expect(captured.some((e) => e.type === 'worktree_missing')).toBe(false)
    })

    it('replays worktree_missing to late subscribers via on()', () => {
      const { session } = makeSession({ missingWorktreePath: '/tmp/proj/.worktrees/gone' })
      const late: AgentEvent[] = []
      session.on((e) => late.push(e))
      expect(late.filter((e) => e.type === 'worktree_missing')).toHaveLength(1)
    })

    it('notifyStateChange forwards worktreeMissing=true', async () => {
      const captured: SessionStateChange[] = []
      const { session } = makeSession({
        missingWorktreePath: '/tmp/proj/.worktrees/gone',
        onStateChange: (s) => captured.push(s),
      })
      session.appendTranscriptMessage({
        id: 'm1',
        role: 'user',
        status: 'complete',
        content: [{ type: 'text', text: 'hi' }],
        createdAt: new Date().toISOString(),
      })
      expect(captured.length).toBeGreaterThan(0)
      expect(captured[captured.length - 1].worktreeMissing).toBe(true)
    })

    it('send refuses new turns when the worktree is gone', async () => {
      const { session, backend } = makeSession({
        missingWorktreePath: '/tmp/proj/.worktrees/gone',
      })
      await expect(session.send({ content: 'hi', clientMessageId: 'u0' }))
        .rejects.toBeInstanceOf(SessionWorktreeRemovedError)
      expect(backend.sendCalls).toHaveLength(0)
    })

    it('injectTaskNotification is a no-op when the worktree is gone', async () => {
      const { session, backend } = makeSession({
        missingWorktreePath: '/tmp/proj/.worktrees/gone',
      })
      await session.injectTaskNotification('mailbox ready')
      expect(backend.sendCalls).toHaveLength(0)
    })

    it('markWorktreeRemoved stops a phone-controlled turn even inside another frontend scope', async () => {
      const { session, backend } = makeSession({ cwd: '/tmp/proj/.worktrees/feat' })
      const captured: AgentEvent[] = []
      session.on((e) => captured.push(e))
      const send = session.send({ content: 'x' })
      await new Promise((r) => setTimeout(r, 0))
      expect(session.snapshot.status).toBe('streaming')

      grantPhone(session, 'phone')
      const mark = runWindowControl(7, () => session.markWorktreeRemoved())
      backend.resolveInterrupt?.()
      backend.resolveSend?.()
      await Promise.all([send, mark])

      expect(backend.interruptCalls).toBe(1)
      expect(session.snapshot.worktreeMissing).toBe(true)
      expect(session.snapshot.worktreePath).toBe('/tmp/proj/.worktrees/feat')
      const ev = captured.find((e) => e.type === 'worktree_missing') as Extract<AgentEvent, { type: 'worktree_missing' }>
      expect(ev).toMatchObject({ worktreePath: '/tmp/proj/.worktrees/feat', fallbackCwd: '/tmp/proj' })
      await expect(session.send({ content: 'again' })).rejects.toBeInstanceOf(SessionWorktreeRemovedError)

      await session.markWorktreeRemoved()
      expect(captured.filter((e) => e.type === 'worktree_missing')).toHaveLength(1)
    })

    it('markWorktreeRemoved ignores a session running in the project root', async () => {
      const { session } = makeSession()
      await session.markWorktreeRemoved()
      expect(session.snapshot.worktreeMissing).toBe(false)
    })
  })

  describe('init_ready event lifecycle', () => {
    function makeResources(cwd: string) {
      return {
        cwd,
        skills: [{ name: `skill@${cwd}`, description: 'd', argumentHint: '', isSkill: true }],
        projectCommands: [{ name: `cmd@${cwd}`, description: '', argumentHint: '', isSkill: false }],
        projectAgents: [{ name: `agent@${cwd}`, description: '', source: 'project' as const }],
      }
    }

    it('emits init_ready synchronously during construction with discovered resources', () => {
      const captured: AgentEvent[] = []
      const backend = new FakeBackend()
      const session = new Session({
        id: 'sess-init',
        projectPath: '/proj',
        cwd: '/proj',
        providerId: 'claude-base',
        harnessId: 'claude',
        providerConfig: { apiKey: 'sk-x' },
        backend,
        homedir: '/home/u',
        getProjectResources: makeResources,
      })
      session.on((e) => captured.push(e))
      const initEvent = captured.find((e) => e.type === 'init_ready')
      expect(initEvent).toBeDefined()
      const ev = initEvent as Extract<AgentEvent, { type: 'init_ready' }>
      expect(ev.cwd).toBe('/proj')
      expect(ev.homedir).toBe('/home/u')
      expect(ev.skills[0].name).toBe('skill@/proj')
      // init_ready reports the session's effective set, not a cwd-scoped config read.
      expect(ev.additionalDirectories).toEqual([])
    })

    it('does NOT emit init_ready for codex harness', () => {
      const backend = new FakeBackend()
      const session = new Session({
        id: 'sess-codex',
        projectPath: '/p',
        cwd: '/p',
        providerId: 'codex-base',
        harnessId: 'codex',
        providerConfig: {},
        backend,
        homedir: '/home/u',
        getProjectResources: makeResources,
      })
      const captured: AgentEvent[] = []
      session.on((e) => captured.push(e))
      expect(captured.find((e) => e.type === 'init_ready')).toBeUndefined()
    })

    it('switchCwd re-emits init_ready with new cwd resources', async () => {
      const backend = new FakeBackend()
      const session = new Session({
        id: 'sess-sw',
        projectPath: '/proj',
        cwd: '/proj',
        providerId: 'claude-base',
        harnessId: 'claude',
        providerConfig: {},
        backend,
        homedir: '/h',
        getProjectResources: makeResources,
      })
      const captured: AgentEvent[] = []
      session.on((e) => { if (e.type === 'init_ready') captured.push(e) })
      expect(captured).toHaveLength(1)
      expect((captured[0] as Extract<AgentEvent, { type: 'init_ready' }>).cwd).toBe('/proj')

      await session.switchCwd('/proj/wt-1')
      expect(captured).toHaveLength(2)
      expect((captured[1] as Extract<AgentEvent, { type: 'init_ready' }>).cwd).toBe('/proj/wt-1')
      expect((captured[1] as Extract<AgentEvent, { type: 'init_ready' }>).skills[0].name).toBe('skill@/proj/wt-1')
    })

    it('on() subscribed AFTER construction still receives init_ready (replay)', () => {
      const backend = new FakeBackend()
      const session = new Session({
        id: 'sess-replay',
        projectPath: '/proj',
        cwd: '/proj',
        providerId: 'claude-base',
        harnessId: 'claude',
        providerConfig: {},
        backend,
        homedir: '/h',
        getProjectResources: makeResources,
      })
      const captured: AgentEvent[] = []
      session.on((e) => captured.push(e))
      expect(captured.find((e) => e.type === 'init_ready')).toBeDefined()
    })

    it('getReplayEvents returns latest cached init_ready after switchCwd', async () => {
      const backend = new FakeBackend()
      const session = new Session({
        id: 'sess-rep',
        projectPath: '/proj',
        cwd: '/proj',
        providerId: 'claude-base',
        harnessId: 'claude',
        providerConfig: {},
        backend,
        homedir: '/h',
        getProjectResources: makeResources,
      })
      await session.switchCwd('/proj/wt-after')
      const replays = session.getReplayEvents()
      expect(replays).toHaveLength(1)
      const ev = replays[0] as Extract<AgentEvent, { type: 'init_ready' }>
      expect(ev.cwd).toBe('/proj/wt-after')
    })

    it('init_ready event is tagged with sessionId and projectPath', () => {
      const backend = new FakeBackend()
      const session = new Session({
        id: 'sess-tagged',
        projectPath: '/proj-tag',
        cwd: '/proj-tag',
        providerId: 'claude-base',
        harnessId: 'claude',
        providerConfig: {},
        backend,
        homedir: '/h',
        getProjectResources: makeResources,
      })
      const captured: AgentEvent[] = []
      session.on((e) => captured.push(e))
      const ev = captured.find((e) => e.type === 'init_ready') as AgentEvent & { sessionId?: string; projectPath?: string }
      expect(ev.sessionId).toBe('sess-tagged')
      expect(ev.projectPath).toBe('/proj-tag')
    })
  })

  it('rebuilds backend with new config after updateProviderConfig on next send', async () => {
    const { session, backend } = makeSession()
    const p0 = session.send({ content: 'boot', clientMessageId: 'u0' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p0
    expect(backend.rebuildCalls).toHaveLength(0)

    session.updateProviderConfig({ apiKey: 'sk-new', baseUrl: 'https://new.example' })

    const p1 = session.send({ content: 'after rotate', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    expect(backend.rebuildCalls[0].config).toEqual({ apiKey: 'sk-new', baseUrl: 'https://new.example' })
    backend.resolveSend?.()
    await p1

    const p2 = session.send({ content: 'again', clientMessageId: 'u2' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    backend.resolveSend?.()
    await p2
  })

  it('markNeedsRebuild forces backend rebuild on next send even when provider config is unchanged', async () => {
    const { session, backend } = makeSession()
    const p0 = session.send({ content: 'boot', clientMessageId: 'u0' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await p0
    expect(backend.rebuildCalls).toHaveLength(0)

    session.markNeedsRebuild()

    const p1 = session.send({ content: 'after mini-app toggle', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    backend.resolveSend?.()
    await p1

    const p2 = session.send({ content: 'again', clientMessageId: 'u2' })
    await new Promise((r) => setTimeout(r, 0))
    expect(backend.rebuildCalls).toHaveLength(1)
    backend.resolveSend?.()
    await p2
  })

  it('fires onProviderSessionIdChange when backend emits new provider session id', () => {
    const calls: Array<[string, string]> = []
    const { backend } = makeSession({
      onProviderSessionIdChange: (sid, providerSessionId) => calls.push([sid, providerSessionId]),
    })
    backend.fireProviderSessionId('prov-abc')
    expect(calls).toEqual([['sess-1', 'prov-abc']])
    backend.fireProviderSessionId('prov-abc')
    expect(calls).toEqual([['sess-1', 'prov-abc']])
    backend.fireProviderSessionId('prov-xyz')
    expect(calls).toEqual([['sess-1', 'prov-abc'], ['sess-1', 'prov-xyz']])
  })

  it('includes providerSessionId in onStateChange so first-message save can cold-resume', async () => {
    const calls: SessionStateChange[] = []
    const { session, backend } = makeSession({
      onStateChange: (s) => calls.push(s),
    })
    // Prewarm resolves Grok id before any messages exist.
    backend.fireProviderSessionId('019fa-grok')
    expect(session.snapshot.providerSessionId).toBe('019fa-grok')
    expect(calls).toHaveLength(0)
    const p = session.send({ content: 'hi', clientMessageId: 'u1' })
    await new Promise((r) => setTimeout(r, 0))
    backend.emit({
      type: 'message_start',
      message: {
        id: 'a1',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: '',
        providerId: 'acp',
      },
    })
    backend.emit({ type: 'message_complete', messageId: 'a1', metadata: {} })
    backend.resolveSend?.()
    await p
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.some((c) => c.providerSessionId === '019fa-grok')).toBe(true)
  })

  it('persists an empty voice session after attaching its Codex thread', async () => {
    const calls: SessionStateChange[] = []
    const { session, backend } = makeSession({
      providerId: 'codex-base',
      harnessId: 'codex',
      onStateChange: (state) => calls.push(state),
    })

    await session.startRealtimeVoice({ sdp: 'offer', additionalDirs: ['/extra'] })

    expect(backend.startOpts?.additionalDirectories).toEqual(['/extra'])
    expect(backend.realtimeCalls).toEqual([{ sdp: 'offer', additionalDirs: ['/extra'] }])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      providerId: 'codex-base',
      providerSessionId: 'thread-realtime',
      messages: [],
    })
  })

  it('starts voice with the displayed backing model, effort and Fast selection', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex', model: 'old', effort: 'low', apiProviderId: 'codex-account:cli' })
    await session.startRealtimeVoice({ sdp: 'offer', selection: {
      model: 'displayed', reasoningEffort: 'ultra', serviceTier: 'fast', apiProviderId: 'codex-account:cli',
    } })
    expect(backend.startOpts).toMatchObject({ model: 'displayed', effort: 'ultra', serviceTier: 'fast', apiProviderId: 'codex-account:cli' })
    expect(session.snapshot.messages).toEqual([])
    expect(session.getUiSettings()).toMatchObject({ selectedCodexModel: 'displayed', selectedCodexReasoningEffort: 'ultra', selectedCodexServiceTier: 'fast' })
  })

  it('rebuilds a started backing thread for voice effort changes and rejects custom defaults', async () => {
    const { session, backend } = makeSession({ harnessId: 'codex', model: 'old', effort: 'low' })
    await session.getRealtimeTimeline()
    await session.startRealtimeVoice({ sdp: 'offer', selection: { model: 'displayed', reasoningEffort: 'high', serviceTier: null } })
    expect(backend.rebuildCalls).toMatchObject([{ model: 'displayed', effort: 'high', serviceTier: null }])
    const custom = makeSession({ harnessId: 'codex', getActiveDefaultApiProviderId: () => 'custom' })
    await expect(custom.session.startRealtimeVoice({ sdp: 'offer' })).rejects.toThrow(/official Codex account/)
    expect(custom.backend.realtimeCalls).toEqual([])
  })

  it('moves a live delegated Codex turn timeline stamp from start to completion', () => {
    const { session, backend } = makeSession({
      providerId: 'codex-base',
      harnessId: 'codex',
    })
    backend.emit({
      type: 'message_start',
      message: {
        id: 'delegated-1',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: '',
        providerId: 'codex',
        metadata: {
          codexTimeline: {
            provenance: 'realtime-delegated',
            turnId: 'turn-1',
          },
        },
      },
    })
    const startOrder = session.snapshot.messages[0]?.metadata?.codexTimeline?.localOrder

    backend.emit({
      type: 'message_complete',
      messageId: 'delegated-1',
      metadata: {
        codex: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          usage: null,
          items: [],
        },
      },
    })

    const completed = session.snapshot.messages[0]
    expect(completed?.metadata?.codexTimeline?.localOrder).toBeGreaterThan(startOrder ?? 0)
    expect(completed?._lastAppliedSeq).toBe(completed?.metadata?.codexTimeline?.localOrder)
  })

  it('persists a backend-originated delegation prompt with a timeline stamp before its turn', () => {
    const { session, backend } = makeSession({
      providerId: 'codex-base',
      harnessId: 'codex',
    })
    backend.emit({
      type: 'user_message_appended',
      message: {
        id: 'user-item-1',
        role: 'user',
        status: 'complete',
        content: [{ type: 'text', text: '<realtime_delegation>Check the diff</realtime_delegation>' }],
        createdAt: '',
        providerId: 'codex',
        metadata: { codexTimeline: { provenance: 'realtime-delegated', turnId: 'turn-1' } },
      },
    })
    backend.emit({
      type: 'message_start',
      message: {
        id: 'delegated-1',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: '',
        providerId: 'codex',
        metadata: { codexTimeline: { provenance: 'realtime-delegated', turnId: 'turn-1' } },
      },
    })

    const [prompt, turn] = session.snapshot.messages
    expect(prompt?.id).toBe('user-item-1')
    expect(prompt?.metadata?.codexTimeline?.localOrder).toBe(prompt?._lastAppliedSeq)
    expect(turn?.metadata?.codexTimeline?.localOrder).toBeGreaterThan(prompt?.metadata?.codexTimeline?.localOrder ?? 0)
    // Re-delivery (reconnect, replay) must not duplicate the row.
    backend.emit({
      type: 'user_message_appended',
      message: {
        id: 'user-item-1', role: 'user', status: 'complete', content: [], createdAt: '', providerId: 'codex',
      },
    })
    expect(session.snapshot.messages).toHaveLength(2)
  })

  it('places a delegation prompt that arrives after turn/started ahead of its assistant row', () => {
    const { session, backend } = makeSession({
      providerId: 'codex-base',
      harnessId: 'codex',
    })
    const delegation = (id: string, text: string) => ({
      id, role: 'user' as const, status: 'complete' as const, createdAt: '', providerId: 'codex' as const,
      content: [{ type: 'text' as const, text: `<realtime_delegation><input>${text}</input></realtime_delegation>` }],
      metadata: { codexTimeline: { provenance: 'realtime-delegated' as const, turnId: 'turn-1' } },
    })
    // Codex announces the turn before the user item that opened it.
    backend.emit({
      type: 'message_start',
      message: {
        id: 'delegated-1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'codex',
        metadata: { codexTimeline: { provenance: 'realtime-delegated', turnId: 'turn-1' } },
      },
    })
    backend.emit({ type: 'user_message_appended', message: delegation('prompt-1', 'Open the tab') })
    // A mid-turn steer from the voice agent joins the prompts, still ahead of the row.
    backend.emit({ type: 'user_message_appended', message: delegation('prompt-2', 'And search for it') })

    const ids = session.snapshot.messages.map((message) => message.id)
    expect(ids).toEqual(['prompt-1', 'prompt-2', 'delegated-1'])
    const orders = session.snapshot.messages.map((message) => message.metadata?.codexTimeline?.localOrder)
    expect(orders[0]).toBe(orders[2])
    expect(orders[1]).toBe(orders[2])
  })

  it('waits for cold backend startup shared with timeline before starting voice', async () => {
    const { session, backend } = makeSession({
      providerId: 'codex-base',
      harnessId: 'codex',
      resumedProviderSessionId: 'thread-existing',
    })
    backend.startBlocked = true

    const timeline = session.getRealtimeTimeline()
    await vi.waitFor(() => expect(session.getStatus()).toBe('starting'))
    const voice = session.startRealtimeVoice({ sdp: 'offer' })

    backend.resolveStart?.()

    await expect(Promise.all([timeline, voice])).resolves.toBeDefined()
    expect(backend.startOpts?.providerSessionId).toBe('thread-existing')
    expect(backend.realtimeCalls).toEqual([{ sdp: 'offer' }])
  })

  it('still rejects voice while a text turn is active', async () => {
    const { session, backend } = makeSession({
      providerId: 'codex-base',
      harnessId: 'codex',
    })
    const turn = session.send({ content: 'Inspect the logs' })
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(1))

    await expect(session.startRealtimeVoice({ sdp: 'offer' })).rejects.toThrow(
      'Wait for the current turn to finish before starting voice.',
    )

    backend.resolveSend?.()
    await turn
    expect(backend.realtimeCalls).toHaveLength(0)
  })

  it('titles a new voice-only session from the first complete user utterance', async () => {
    const events: AgentEvent[] = []
    const { session, backend } = makeSession({
      providerId: 'codex-base',
      harnessId: 'codex',
    })
    session.on((event) => events.push(event))

    await session.startRealtimeVoice({ sdp: 'offer' })
    backend.emit({ type: 'realtime_transcript', role: 'assistant', text: 'Hello', final: true })
    backend.emit({ type: 'realtime_transcript', role: 'user', text: '  Inspect   the logs  ', final: false })
    expect(session.snapshot.title).toBeNull()

    backend.emit({ type: 'realtime_transcript', role: 'user', text: '  Inspect   the logs  ', final: true })
    backend.emit({ type: 'realtime_transcript', role: 'user', text: 'Then fix it', final: true })

    expect(session.snapshot.title).toBe('Inspect the logs')
    expect(backend.setTitleCalls).toEqual(['Inspect the logs'])
    expect(events.filter((event) => event.type === 'session_title_changed')).toMatchObject([
      { title: 'Inspect the logs', source: 'agent' },
    ])
  })

  it('does not fire onStateChange when accumulated message list is empty', () => {
    const calls: SessionStateChange[] = []
    const { backend } = makeSession({ onStateChange: (s) => calls.push(s) })
    // message_complete referring to a message that was never started: reducer
    // leaves messages empty, so nothing to persist (no stale-reconcile flag).
    backend.emit({ type: 'message_complete', messageId: 'ghost', metadata: {} })
    expect(calls).toHaveLength(0)
  })

  it('still fires onStateChange for empty transcript after truncate (stale reconcile)', () => {
    const calls: SessionStateChange[] = []
    const { session } = makeSession({
      onStateChange: (s) => calls.push(s),
      initialMessages: [
        {
          id: 'u0',
          role: 'user',
          status: 'complete',
          content: [{ type: 'text', text: 'first' }],
          createdAt: '',
          providerId: 'local',
          checkpointId: 'cp-0',
        },
      ],
    })
    calls.length = 0
    session.truncateMessagesAt('cp-0')
    expect(session.snapshot.messages).toHaveLength(0)
    expect(calls).toHaveLength(1)
    expect(calls[0].messages).toEqual([])
  })

  it('retains stale-reconcile flag when empty-transcript persist fails', () => {
    let failOnce = true
    const calls: SessionStateChange[] = []
    const { session } = makeSession({
      onStateChange: (s) => {
        calls.push(s)
        if (failOnce) {
          failOnce = false
          throw new Error('db down')
        }
      },
      initialMessages: [
        {
          id: 'u0',
          role: 'user',
          status: 'complete',
          content: [{ type: 'text', text: 'first' }],
          createdAt: '',
          providerId: 'local',
          checkpointId: 'cp-0',
        },
      ],
    })
    calls.length = 0
    session.truncateMessagesAt('cp-0')
    expect(calls).toHaveLength(1)
    // Metadata-only notify with empty messages should retry empty persist.
    session.setApiProviderId('retry-provider')
    expect(calls).toHaveLength(2)
    expect(calls[1].messages).toEqual([])
  })
})

describe('Session frontend control', () => {
  it('starts without a frontend control grant', () => {
    const { session } = makeSession()
    expect(session.lease.current).toBeNull()
  })
  it('refuses a local-origin send while a phone holds the native grant', async () => {
    const { session } = makeSession()
    grantPhone(session, 'dev-A')
    await expect(session.send({ content: 'hi' }, { providerOrigin: 'local' })).rejects.toThrow(/controlled by remote/)
  })

  it('host-origin task notification bypasses remote ownership locks', async () => {
    const { session, backend } = makeSession()
    grantPhone(session, 'dev-A')
    const sendPromise = session.send(
      { content: 'mailbox ready', source: 'task-notification' },
      { providerOrigin: 'host' },
    )
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await sendPromise
    expect(backend.sendCalls).toHaveLength(1)
    expect(backend.sendCalls[0].content).toBe('mailbox ready')
  })

  it('injectTaskNotification reaches backend while remote-owned', async () => {
    const { session, backend } = makeSession()
    grantPhone(session, 'dev-A')
    const injectPromise = session.injectTaskNotification('mailbox ready')
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await injectPromise
    expect(backend.sendCalls).toHaveLength(1)
    expect(backend.sendCalls[0].source).toBe('task-notification')
  })

  it.each([
    'A collaboration mailbox message is ready. Call session_collab_retrieve.',
    'A user-approved collaboration link is active with SuperOne session peer.',
    '<task_notification source="browser_download" task_id="bdl_1" status="completed">\npath: /tmp/a.usdz\n</task_notification>',
    '<task_notification source="artifact_sync" status="completed">\n- "/tmp/run.mp4"\n</task_notification>',
    'Your collaboration child SuperOne session c ("C") stopped (idle) without sending you a message.',
    'The background download has completed.',
  ])('backend-inlined host wake stays out of the transcript: %s', async (prompt) => {
    const { session, backend } = makeSession()
    backend.injectTaskNotification = vi.fn(async () => 'sent-inline' as const)
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((event) => events.push(event))
    await session.injectTaskNotification(prompt)
    expect(backend.injectTaskNotification).toHaveBeenCalledWith(prompt)
    expect(events.some((event) => event.type === 'user_message_appended' && event.message.id === 'collab-message:1')).toBe(false)
    expect(session.snapshot.messages).toEqual([])
  })

  it('keeps a user-authored wake in the transcript', async () => {
    const { session, backend } = makeSession()
    const sendPromise = session.send(
      { content: '/pr-babysit check', source: 'task-notification', userAuthored: true, clientMessageId: 'tn-cron' },
      { providerOrigin: 'host' },
    )
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await sendPromise
    expect(session.snapshot.messages).toEqual([
      expect.objectContaining({
        role: 'user',
        content: [{ type: 'text', text: '/pr-babysit check' }],
        metadata: { source: 'task-notification', userAuthored: true },
      }),
    ])
  })

  it('backend-deferred wake does not append a bubble (the later flush does)', async () => {
    const { session, backend } = makeSession()
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    backend.injectTaskNotification = async () => 'deferred'

    await session.injectTaskNotification('A collaboration mailbox message is ready.')

    expect(backend.sendCalls).toHaveLength(0)
    expect(events.some((e) => e.type === 'user_message_appended')).toBe(false)
  })

  it('admitTaskNotification answers once the idle wake turn is queued, not when it ends', async () => {
    const { session, backend } = makeSession()
    await session.admitTaskNotification('<task_notification source="artifact_sync" status="completed" />')
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(1))
    expect(backend.sendCalls[0].source).toBe('task-notification')
    backend.resolveSend?.()
  })

  it('admitTaskNotification rejects a wake the session cannot take', async () => {
    const { session, backend } = makeSession()
    backend.startShouldFail = new Error('harness unavailable')
    await expect(session.admitTaskNotification('wake')).rejects.toThrow('harness unavailable')
    const removed = makeSession({ missingWorktreePath: '/tmp/proj/.worktrees/gone' })
    await expect(removed.session.admitTaskNotification('wake')).rejects.toBeInstanceOf(SessionWorktreeRemovedError)
    expect([...backend.sendCalls, ...removed.backend.sendCalls]).toEqual([])
  })

  it('queued mailbox wake reaches the agent without entering the transcript', async () => {
    const { session, backend } = makeSession()
    const prompt = 'A collaboration mailbox message is ready. It is from SuperOne session parent. Call session_collab_retrieve to receive it.'
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    const sendPromise = session.send(
      { content: prompt, source: 'task-notification', clientMessageId: 'tn-1' },
      { providerOrigin: 'host' },
    )
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await sendPromise
    // Agent still receives full prompt
    expect(backend.sendCalls[0].content).toContain(prompt)
    expect(events.some((event) => event.type === 'user_message_appended' && event.message.id === 'collab-message:1')).toBe(false)
    expect(session.snapshot.messages.filter((message) => message.role === 'user')).toEqual([])
  })

  it('concurrent ensureStarted shares one backend.start (notification + user send)', async () => {
    const { session, backend } = makeSession()
    let releaseStart!: () => void
    const startGate = new Promise<void>((r) => { releaseStart = r })
    let startCalls = 0
    backend.start = async (opts) => {
      startCalls += 1
      await startGate
      backend.started = true
      backend.activeRuntime = true
      backend.startOpts = opts
    }
    // Auto-resolve sends so the test focuses on start coalescing.
    backend.send = async (request) => {
      backend.sendCalls.push(request)
    }

    const notify = session.injectTaskNotification('wake')
    const user = session.send({ content: 'hello' })
    await new Promise((r) => setTimeout(r, 0))
    expect(startCalls).toBe(1)
    expect(backend.sendCalls).toHaveLength(0)

    releaseStart()
    await Promise.all([notify, user])
    expect(startCalls).toBe(1)
    expect(backend.sendCalls.length).toBeGreaterThanOrEqual(1)
  })

  it('a fenced phone send uses its admitted proof', async () => {
    const { session, backend } = makeSession()
    grantPhone(session, 'dev-A')
    const proof = session.lease.current!
    const sendPromise = runFencedSessionControl(session.id, 'phone:dev-A', proof, () => session.send({ content: 'hi' }, { providerOrigin: 'remote' }))
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await sendPromise
    expect(backend.sendCalls).toHaveLength(1)
  })

  it('remote-origin send forwards user_message_appended so desktop UI can echo the message', async () => {
    const { session, backend } = makeSession()
    grantPhone(session, 'dev-A')
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    const proof = session.lease.current!
    const sendPromise = runFencedSessionControl(session.id, 'phone:dev-A', proof, () => session.send({ content: 'hello from mobile' }, { providerOrigin: 'remote' }))
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await sendPromise
    const userEvent = events.find((e) => e.type === 'user_message_appended')
    expect(userEvent).toBeDefined()
    if (userEvent && userEvent.type === 'user_message_appended') {
      expect(userEvent.message.role).toBe('user')
    }
  })

  it('local-origin send forwards user_message_appended so other windows stay in sync (sender dedups by id)', async () => {
    const { session, backend } = makeSession()
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    const sendPromise = session.send({ content: 'local' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
    await sendPromise
    const userEvent = events.find((e) => e.type === 'user_message_appended')
    expect(userEvent).toBeDefined()
    if (userEvent && userEvent.type === 'user_message_appended') {
      expect(userEvent.message.role).toBe('user')
    }
  })

  it('setPermissionMode emits both permission_mode_change AND agent_setting_change patch (multi-window broadcast)', async () => {
    const { session } = makeSession()
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    const afterSubscribe = events.length
    await session.setPermissionMode('plan')
    const fresh = events.slice(afterSubscribe)
    const legacyEvent = fresh.find((e) => e.type === 'permission_mode_change')
    const patchEvent = fresh.find((e) => e.type === 'agent_setting_change')
    expect(legacyEvent).toBeDefined()
    expect(patchEvent).toBeDefined()
    if (patchEvent && patchEvent.type === 'agent_setting_change') {
      expect(patchEvent.patch?.permissionMode).toBe('plan')
    }
  })

  it('setSelectedSettings emits agent_setting_change with both legacy and patch fields', async () => {
    const { session } = makeSession()
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    const afterSubscribe = events.length
    session.setSelectedSettings({ model: 'claude-opus-4-8', effort: 'high' })
    const settingEvent = events.slice(afterSubscribe).find((e) => e.type === 'agent_setting_change')
    expect(settingEvent).toBeDefined()
    if (settingEvent && settingEvent.type === 'agent_setting_change') {
      expect(settingEvent.selectedModel).toBe('claude-opus-4-8')
      expect(settingEvent.selectedEffort).toBe('high')
      expect(settingEvent.patch?.selectedModel).toBe('claude-opus-4-8')
      expect(settingEvent.patch?.selectedEffort).toBe('high')
    }
  })

  it('setSandboxMode emits agent_setting_change patch with sandboxInfo (broadcast for cross-window)', async () => {
    const { session } = makeSession()
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    const afterSubscribe = events.length
    await session.setSandboxMode('off')
    const patchEvent = events.slice(afterSubscribe).find((e) => e.type === 'agent_setting_change')
    expect(patchEvent).toBeDefined()
    if (patchEvent && patchEvent.type === 'agent_setting_change') {
      expect(patchEvent.patch?.sandboxInfo).toEqual({ enabled: false, autoAllowBash: false })
    }
  })

  it('broadcastSettingsPatch forwards arbitrary patch fields (harness-agnostic transport)', async () => {
    const { session } = makeSession()
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    // on() replays cached UI settings as agent_setting_change — only count post-subscribe emits.
    const afterSubscribe = events.length
    session.broadcastSettingsPatch({ selectedCodexModel: 'gpt-5', selectedCodexCollaborationMode: 'plan' })
    const patchEvent = events.slice(afterSubscribe).find((e) => e.type === 'agent_setting_change')
    expect(patchEvent).toBeDefined()
    if (patchEvent && patchEvent.type === 'agent_setting_change') {
      expect(patchEvent.patch?.selectedCodexModel).toBe('gpt-5')
      expect(patchEvent.patch?.selectedCodexCollaborationMode).toBe('plan')
    }
  })

  it('broadcastSettingsPatch applies Codex selection picks to the live backend', async () => {
    const { session, backend } = makeSession({ providerId: 'codex', harnessId: 'codex' })

    session.broadcastSettingsPatch({
      selectedCodexModel: 'gpt-6-astra',
      selectedCodexReasoningEffort: 'ultra',
      selectedCodexServiceTier: 'priority',
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(session.snapshot.selectedModel).toBe('gpt-6-astra')
    expect(session.snapshot.selectedEffort).toBe('ultra')
    expect(backend.setModelCalls).toEqual([])
    expect(backend.setCodexSelectionCalls).toEqual([{
      model: 'gpt-6-astra',
      reasoningEffort: 'ultra',
      serviceTier: 'priority',
    }])
  })

  it('broadcastSettingsPatch clears Codex service tier on the live backend', async () => {
    const { session, backend } = makeSession({ providerId: 'codex', harnessId: 'codex' })

    session.broadcastSettingsPatch({ selectedCodexServiceTier: null })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(backend.setCodexSelectionCalls).toEqual([{ serviceTier: null }])
  })

  it('broadcastSettingsPatch with empty patch is a no-op', async () => {
    const { session } = makeSession()
    const events: import('@superone/shared/agent-types').AgentEvent[] = []
    session.on((e) => events.push(e))
    const afterSubscribe = events.length
    session.broadcastSettingsPatch({})
    expect(events.slice(afterSubscribe).find((e) => e.type === 'agent_setting_change')).toBeUndefined()
  })

  it('getUiSettings accumulates permission/model and is exposed for live snapshots', async () => {
    const { session } = makeSession()
    await session.setPermissionMode('plan')
    session.setSelectedSettings({ model: 'grok-4.5', effort: 'high' })
    session.broadcastSettingsPatch({ selectedCodexPermissionPreset: 'full-access' })
    const ui = session.getUiSettings()
    expect(ui.permissionMode).toBe('plan')
    expect(ui.selectedModel).toBe('grok-4.5')
    expect(ui.selectedEffort).toBe('high')
    expect(ui.selectedCodexPermissionPreset).toBe('full-access')
  })

  it('replaying a session that has no model yet omits selectedModel instead of advertising null', () => {
    // The first send on a renderer draft creates this Session *before* send() learns the
    // model, so the replay ran with model=undefined. Emitting selectedModel: null there
    // made the renderer clear the composer label ("?? ''") — the model name vanished.
    const { session } = makeSession({ permissionMode: 'acceptEdits' })

    const replayed = session.getReplayEvents().filter((e) => e.type === 'agent_setting_change')

    expect(replayed).toHaveLength(1)
    const event = replayed[0]
    if (event.type !== 'agent_setting_change') throw new Error('unreachable')
    expect(event.patch?.permissionMode).toBe('acceptEdits')
    expect(event.selectedModel).toBeUndefined()
    expect(event.selectedEffort).toBeUndefined()
    expect(event.patch && 'selectedModel' in event.patch).toBe(false)
    expect(event.patch && 'selectedEffort' in event.patch).toBe(false)
  })

  it('replays selectedModel/selectedEffort once the session knows them', () => {
    const { session } = makeSession({ model: 'opus', effort: 'max' })

    const event = session.getReplayEvents().find((e) => e.type === 'agent_setting_change')

    expect(event).toBeDefined()
    if (!event || event.type !== 'agent_setting_change') throw new Error('unreachable')
    expect(event.selectedModel).toBe('opus')
    expect(event.selectedEffort).toBe('max')
    expect(event.patch?.selectedModel).toBe('opus')
    expect(event.patch?.selectedEffort).toBe('max')
  })

  it('replaying a session with no known Codex tier omits selectedCodexServiceTier', () => {
    // Same failure shape as selectedModel above, one field over. A resumed session
    // is built without a tier, so seeding null here made every resume replay
    // "Fast is off" and wipe the composer's Fast toggle.
    const { session } = makeSession({ model: 'gpt-5.4-codex' })

    const event = session.getReplayEvents().find((e) => e.type === 'agent_setting_change')

    expect(event).toBeDefined()
    if (!event || event.type !== 'agent_setting_change') throw new Error('unreachable')
    expect(event.patch && 'selectedCodexServiceTier' in event.patch).toBe(false)
  })

  it('replays selectedCodexServiceTier once the session knows it', () => {
    const { session } = makeSession({ model: 'gpt-5.4-codex', codexServiceTier: 'priority' })

    const event = session.getReplayEvents().find((e) => e.type === 'agent_setting_change')

    expect(event).toBeDefined()
    if (!event || event.type !== 'agent_setting_change') throw new Error('unreachable')
    expect(event.patch?.selectedCodexServiceTier).toBe('priority')
  })

  it('turning Fast off is replayed as an explicit null, not an omission', () => {
    const { session } = makeSession({ model: 'gpt-5.4-codex', codexServiceTier: 'priority' })
    session.broadcastSettingsPatch({ selectedCodexServiceTier: null })

    const event = session.getReplayEvents().find((e) => e.type === 'agent_setting_change')

    if (!event || event.type !== 'agent_setting_change') throw new Error('unreachable')
    expect(event.patch && 'selectedCodexServiceTier' in event.patch).toBe(true)
    expect(event.patch?.selectedCodexServiceTier).toBeNull()
  })

  it('dispose revokes native control and emits closed', async () => {
    const { session } = makeSession()
    grantPhone(session, 'dev-A')
    const events: import('./types').SessionLifecycleEvent[] = []
    session.onLifecycle((e) => events.push(e))
    await session.dispose()
    expect(session.lease.current).toBeNull()
    expect(events.map((e) => e.type)).toContain('closed')
  })

  it('dispose projects the revoked exact proof before closing its listeners', async () => {
    const { session } = makeSession()
    grantPhone(session, 'dev-A')
    const events: import('./types').SessionLifecycleEvent[] = []
    session.onLifecycle(event => events.push(event))
    await session.dispose()
    expect(events).toEqual([{ type: 'control_changed', sessionId: session.id, lease: null }, { type: 'closed', sessionId: session.id }])
  })
})

describe('pending interactions survive window reopen', () => {
  it('restores host confirmations before a backend starts and removes resolved requests', () => {
    const { session } = makeSession({ id: 'host-prompt', projectPath: '/project' })
    session.emitHostEvent({ type: 'permission_request', request: {
      requestId: 'host-1', toolName: 'config_apply', input: {},
    } } as AgentEvent)
    expect(session.getPendingInteractions()).toEqual([expect.objectContaining({
      type: 'permission_request', sessionId: 'host-prompt', projectPath: '/project',
    })])
    session.emitHostEvent({ type: 'interaction_resolved', interactionType: 'permission', requestId: 'host-1' })
    expect(session.getPendingInteractions()).toEqual([])
  })

  async function startBackend(session: Session, backend: FakeBackend): Promise<void> {
    void session.send({ content: 'go' })
    await new Promise((r) => setTimeout(r, 0))
    backend.resolveSend?.()
  }

  it('tags backend pending interactions with sessionId and projectPath so the renderer can route them after a fresh window load', async () => {
    const { session, backend } = makeSession({ id: 'sess-7', projectPath: '/tmp/proj-7' })
    backend.pendingInteractions = [
      { type: 'permission_request', request: { requestId: 'req-1', toolName: 'Bash', input: {} } } as AgentEvent,
      { type: 'ask_user_question', request: { requestId: 'q-1', questions: [] } } as AgentEvent,
      { type: 'plan_approval', request: { requestId: 'p-1', plan: 'do it' } } as AgentEvent,
    ]
    await startBackend(session, backend)

    const pending = session.getPendingInteractions()

    expect(pending).toHaveLength(3)
    for (const ev of pending) {
      expect((ev as { sessionId?: string }).sessionId).toBe('sess-7')
      expect((ev as { projectPath?: string }).projectPath).toBe('/tmp/proj-7')
    }
  })
})

describe('Session plugin notice transcript row', () => {
  it('lets a draining backend save its exit warning before aborting the spawn', async () => {
    const { session, backend } = makeSession()
    Object.assign(backend, { drainsOnClose: true })
    const sending = session.send({ content: 'hello' })
    await vi.waitFor(() => expect(backend.startOpts).not.toBeNull())
    const controller = backend.startOpts!.abortController
    backend.close = async () => {
      expect(controller.signal.aborted).toBe(false)
      backend.emit({ type: 'user_message_appended', message: { id: 'exit', role: 'assistant', providerId: 'system', status: 'complete', content: [],
        createdAt: new Date().toISOString(), metadata: { systemNotice: { source: 'Claude Code', level: 'warning' } } } })
      backend.resolveSend?.()
    }
    await session.dispose()
    await sending.catch(() => undefined)
    expect(controller.signal.aborted).toBe(true)
    expect(session.snapshot.messages.some(message => message.id === 'exit')).toBe(true)
  })

  it('persists a system warning between turns and deduplicates its replay', () => {
    const stateChanges: SessionStateChange[] = []
    const { session, backend } = makeSession({ onStateChange: state => stateChanges.push(state) })
    const message: ChatMessage = { id: 'native-warning', role: 'assistant', providerId: 'system', status: 'complete',
      content: [{ type: 'text', text: 'Transcript could not be saved' }], createdAt: new Date().toISOString(),
      metadata: { systemNotice: { source: 'Claude Code', level: 'warning', code: 'ENOSPC' } } }
    backend.emit({ type: 'user_message_appended', message })
    backend.emit({ type: 'user_message_appended', message })
    expect(session.snapshot.messages.filter(row => row.id === message.id)).toEqual([message])
    expect(stateChanges.length).toBeGreaterThan(0)
    expect(session.snapshot.status).toBe('idle')
  })

  it('appends a plugin log line to the transcript, between turns too', () => {
    const { session, backend } = makeSession()
    const events: AgentEvent[] = []
    session.on((e) => events.push(e))

    backend.emit({ type: 'plugin_notice', kind: 'log', plugin: 'blast-radius', text: 'held rm -rf dist' })

    const rows = session.snapshot.messages.filter((m) => m.metadata?.pluginNotice)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      role: 'assistant',
      providerId: 'system',
      content: [{ type: 'text', text: 'held rm -rf dist' }],
      metadata: { pluginNotice: { plugin: 'blast-radius' } },
    })
    expect(events.filter((e) => e.type === 'user_message_appended')).toHaveLength(1)
  })

  it('keeps toasts and status lines out of the transcript', () => {
    const { session, backend } = makeSession()

    backend.emit({ type: 'plugin_notice', kind: 'toast', plugin: 'p', text: 'hi' })
    backend.emit({ type: 'plugin_notice', kind: 'status', plugin: 'p', text: 'busy' })

    expect(session.snapshot.messages.filter((m) => m.metadata?.pluginNotice)).toHaveLength(0)
  })
})

describe('Session model fallback transcript row', () => {
  function fallback(overrides: Partial<Extract<AgentEvent, { type: 'model_fallback' }>> = {}): AgentEvent {
    return {
      type: 'model_fallback',
      trigger: 'overloaded',
      fromModel: 'claude-fable-5',
      toModel: 'claude-opus-5',
      ...overrides,
    } as AgentEvent
  }

  function fallbackRows(session: Session) {
    return session.snapshot.messages.filter((m) => m.metadata?.modelFallback)
  }

  function startTurn(backend: FakeBackend, id: string) {
    backend.emit({
      type: 'message_start',
      message: { id, role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' },
    })
  }

  it('appends the swap to the transcript so it outlives the turn it happened in', () => {
    const { session, backend } = makeSession()
    const events: AgentEvent[] = []
    session.on((e) => events.push(e))

    backend.emit(fallback())
    backend.emit({ type: 'status_change', status: 'idle' })

    expect(fallbackRows(session)).toHaveLength(1)
    expect(fallbackRows(session)[0].metadata?.modelFallback).toEqual({
      trigger: 'overloaded',
      fromModel: 'claude-fable-5',
      toModel: 'claude-opus-5',
    })
    // Re-emitted as an append so the renderer and mobile both pick the row up
    // without either having to reduce model_fallback a second time.
    expect(events.filter((e) => e.type === 'user_message_appended')).toHaveLength(1)
  })

  it('lands after the messages already in the transcript, where the swap happened', () => {
    const { session, backend } = makeSession()
    startTurn(backend, 'a1')
    backend.emit({ type: 'content_delta', messageId: 'a1', delta: { type: 'text', text: 'partial' } })

    backend.emit(fallback())

    const ids = session.snapshot.messages.map((m) => m.id)
    expect(ids[ids.length - 2]).toBe('a1')
    expect(session.snapshot.messages[ids.length - 1].metadata?.modelFallback).toBeDefined()
  })

  it('announces each chain hop but not a retry re-announcing the same hop', () => {
    const { session, backend } = makeSession()
    startTurn(backend, 'a1')

    backend.emit(fallback())
    backend.emit(fallback())
    backend.emit(fallback({ fromModel: 'claude-opus-5', toModel: 'claude-sonnet-5' }))

    expect(fallbackRows(session).map((m) => m.metadata?.modelFallback?.toModel)).toEqual([
      'claude-opus-5',
      'claude-sonnet-5',
    ])
  })

  it('re-announces the same swap in a later turn — it is news again', () => {
    const { session, backend } = makeSession()
    startTurn(backend, 'a1')
    backend.emit(fallback())
    startTurn(backend, 'a2')
    backend.emit(fallback())

    expect(fallbackRows(session)).toHaveLength(2)
  })
})

describe('attachment admission before normal and queued turns', () => {
  it('confirms admitted sends before the provider completes and never confirms rejected sends', async () => {
    const { session, backend } = makeSession()
    const onAccepted = vi.fn()
    await expect(session.send({ content: 'bad', images: [{ id: 'bad', name: 'bad.png', mimeType: 'image/png', base64: 'not-base64' }] }, { onAccepted })).rejects.toThrow('base64')
    expect(onAccepted).not.toHaveBeenCalled()
    const sending = session.send({ content: 'hello' }, { onAccepted })
    expect(onAccepted).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(1))
    backend.resolveSend?.()
    await sending
    session.dispose()
    onAccepted.mockClear()
    await expect(session.send({ content: 'too late' }, { onAccepted })).rejects.toThrow()
    expect(onAccepted).not.toHaveBeenCalled()
  })

  it('rejects invalid bytes before recording a message or calling the backend', async () => {
    const { session, backend } = makeSession()
    const images = [{ id: 'bad', name: 'bad.png', mimeType: 'image/png', base64: 'not-base64' }]
    await expect(session.send({ content: 'describe', images })).rejects.toThrow('base64')
    expect(backend.sendCalls).toHaveLength(0)
    expect(session.snapshot.messages).toHaveLength(0)
    const sending = session.send({ content: 'hello' })
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(1))
    backend.emit({ type: 'message_start', message: { id: 'live', role: 'assistant', content: [], status: 'streaming', createdAt: '', providerId: 'claude' } })
    await expect(session.send({ content: 'next', images, priority: 'next', clientMessageId: 'queued' })).rejects.toThrow('base64')
    expect(backend.sendCalls).toHaveLength(1)
    backend.resolveSend?.()
    await sending
    session.dispose()
  })
})


describe('Session transient voice signaling', () => {
  it('pins the runtime while voice startup has an interest but no realtime-started event yet', () => {
    const { session, backend } = makeSession()
    backend.activeRuntime = true
    const now = Date.now() + 120_000
    expect(session.isRuntimeIdle(now, 30_000)).toBe(true)
    const release = runWindowControl(7, () => session.retainRealtimeVoice())
    expect(session.isRuntimeIdle(now, 30_000)).toBe(false)
    release()
    expect(session.isRuntimeIdle(now, 30_000)).toBe(true)
  })
  it('directs raw SDP before normal fanout, trace, replay, or message reduction', () => {
    const { session, backend } = makeSession()
    const signals = vi.fn(); const broadcast = vi.fn()
    session.onRealtimeSignal(signals); session.on(broadcast)
    traceMock.mockClear(); broadcast.mockClear()
    backend.emit({ type: 'realtime_sdp', sdp: 'private-answer' })
    expect(signals).toHaveBeenCalledWith({ type: 'realtime_sdp', sdp: 'private-answer' })
    expect(broadcast).not.toHaveBeenCalled()
    expect(traceMock).not.toHaveBeenCalled()
    expect(JSON.stringify(session.getReplayEvents())).not.toContain('private-answer')
    expect(session.snapshot.messages).toEqual([])
  })
})

describe('Session fenced asynchronous admission', () => {
  it('rejects a window send taken over while the backend starts, before sending input', async () => {
    const { session, backend } = makeSession()
    backend.startBlocked = true
    const sending = runWindowControl(7, () => session.send({ content: 'old grant', clientMessageId: 'old' }))
    const rejected = expect(sending).rejects.toThrow('stale lease')
    await vi.waitFor(() => expect(backend.resolveStart).not.toBeNull())
    grantPhone(session, 'phone')
    backend.resolveStart!()
    await rejected
    expect(backend.sendCalls).toEqual([])
    expect(session.snapshot.messages.find((message) => message.id === 'old')?.metadata?.sendFailure).toBeDefined()
  })

  it('rejects settings and pending answers from a window while the phone holds control', async () => {
    const { session, backend } = makeSession()
    grantPhone(session, 'phone')
    await expect(runWindowControl(7, () => session.setPermissionMode('bypassPermissions'))).rejects.toThrow('held by another device')
    expect(() => runWindowControl(7, () => session.respondToQuestion('q', {}))).toThrow('held by another device')
    expect(() => runWindowControl(7, () => session.setApiProviderId('other'))).toThrow('held by another device')
    expect(backend.setPermissionModeCalls).toEqual([])
  })
})

describe('resolveSendModelMetadata', () => {
  const msg = (role: 'user' | 'assistant', model?: string, providerId: 'local' | 'system' = 'local'): ChatMessage => ({
    id: `${role}-${Math.random()}`,
    role,
    status: 'complete',
    content: [],
    createdAt: new Date().toISOString(),
    providerId,
    ...(model ? { metadata: { model } } : {}),
  })

  it('records only model on the first send and ignores identical models', () => {
    expect(resolveSendModelMetadata([], 'gpt-5.4')).toEqual({ model: 'gpt-5.4' })
    expect(resolveSendModelMetadata([msg('user', 'gpt-5.4')], 'gpt-5.4')).toEqual({ model: 'gpt-5.4' })
  })

  it('records modelChange when the user sends with a different model', () => {
    const history = [msg('user', 'deepseek-v4-pro'), msg('assistant', 'deepseek-v4-pro'), msg('assistant', 'ignored', 'system')]
    expect(resolveSendModelMetadata(history, 'gemini-3.1-flash')).toEqual({
      model: 'gemini-3.1-flash',
      modelChange: { fromModel: 'deepseek-v4-pro', toModel: 'gemini-3.1-flash' },
    })
  })

  it('persists modelChange across harnesses on Session.send', async () => {
    const { session, backend } = makeSession({ harnessId: 'dsh' })
    const first = session.send({ content: 'first', model: 'deepseek-v4-pro' })
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(1))
    backend.resolveSend!()
    await first

    const second = session.send({ content: 'second', model: 'gemini-3.1-flash' })
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(2))
    backend.resolveSend!()
    await second

    const userMessages = session.snapshot.messages.filter((m) => m.role === 'user')
    expect(userMessages).toHaveLength(2)
    expect(userMessages[0]?.metadata?.modelChange).toBeUndefined()
    expect(userMessages[1]?.metadata?.model).toBe('gemini-3.1-flash')
    expect(userMessages[1]?.metadata?.modelChange).toEqual({
      fromModel: 'deepseek-v4-pro',
      toModel: 'gemini-3.1-flash',
    })
  })
})

describe('urgent collaboration mail on a running turn', () => {
  /** A Claude turn in progress; `next` sends park in the backend queue, as Claude's do. */
  async function runningTurn(steer: 'takes' | 'refuses') {
    const { session, backend } = makeSession()
    let parked: import('./types').SendDelivery | undefined
    const send = backend.send.bind(backend)
    backend.send = async (request: SendMessageRequest, delivery?: import('./types').SendDelivery) => {
      if (request.priority !== 'next') {
        delivery?.onInputAccepted()
        return send(request)
      }
      backend.sendCalls.push(request)
      parked = delivery
    }
    backend.handleCommand = async (cmd) => {
      backend.commandCalls.push(cmd)
      if (steer === 'refuses') throw new Error('Queued message can only steer an active turn')
      parked?.onInputAccepted()
    }
    backend.dequeueMessage = () => steer === 'refuses'
    const events: AgentEvent[] = []
    session.on((event, replay) => { if (!replay) events.push(event) })
    const turn = session.send({ content: 'long task', clientMessageId: 'u1' })
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(1))
    backend.emit({ type: 'status_change', status: 'streaming' })
    return { session, backend, events, turn }
  }

  const wake = { clientMessageId: 'collab-message:1', onInputAccepted: vi.fn() }
  beforeEach(() => { wake.onInputAccepted.mockReset() })

  it('steers the notice into the turn without a queued chip or a chat bubble', async () => {
    const { session, backend, events, turn } = await runningTurn('takes')
    await runHostReaction(() => admitUrgentTaskNotification(session, 'A collaboration mailbox message is ready.', wake))
    expect(wake.onInputAccepted).toHaveBeenCalledOnce()
    expect(backend.sendCalls[1]).toMatchObject({ clientMessageId: 'collab-message:1', priority: 'next', source: 'task-notification' })
    expect(backend.commandCalls).toEqual([{ kind: 'claude.steer_queued', clientMessageId: 'collab-message:1' }])
    expect(backend.interruptCalls).toBe(0)
    expect(events.filter((event) => event.type === 'queued_messages_changed').flatMap((event) => event.messages)).toEqual([])
    expect(events.some((event) => event.type === 'user_message_appended' && event.message.id === 'collab-message:1')).toBe(false)
    backend.resolveSend?.()
    await turn
  })

  it('stops a turn that refuses the steer and delivers the same notice next', async () => {
    const { session, backend, turn } = await runningTurn('refuses')
    const delivered = runHostReaction(() => admitUrgentTaskNotification(session, 'A collaboration mailbox message is ready.', wake))
    await vi.waitFor(() => expect(backend.interruptCalls).toBe(1))
    backend.resolveInterrupt?.()
    backend.emit({ type: 'status_change', status: 'idle' })
    backend.resolveSend?.()
    await turn
    await vi.waitFor(() => expect(backend.sendCalls).toHaveLength(3))
    expect(backend.sendCalls[2]).toMatchObject({ clientMessageId: 'collab-message:1', source: 'task-notification' })
    expect(backend.sendCalls[2].priority).not.toBe('next')
    backend.resolveSend?.()
    await delivered
    expect(wake.onInputAccepted).toHaveBeenCalledOnce()
  })
})

describe('Session sleep replay', () => {
  it('replays agent_sleep to late subscribers and clears it when the turn becomes idle', () => {
    const { session, backend } = makeSession()
    backend.emit({ type: 'status_change', status: 'streaming' })
    backend.emit({ type: 'agent_sleep', sleeping: true })

    const replayedDuringSleep: AgentEvent[] = []
    const unsub1 = session.on((event, replay) => { if (replay) replayedDuringSleep.push(event) })
    unsub1()
    expect(replayedDuringSleep).toContainEqual(expect.objectContaining({ type: 'agent_sleep', sleeping: true }))

    backend.emit({ type: 'status_change', status: 'idle' })
    const replayedAfterIdle: AgentEvent[] = []
    const unsub2 = session.on((event, replay) => { if (replay) replayedAfterIdle.push(event) })
    unsub2()
    expect(replayedAfterIdle.some((event) => event.type === 'agent_sleep')).toBe(false)
  })
})
