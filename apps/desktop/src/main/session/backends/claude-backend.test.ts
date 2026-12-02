import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import { hoisted, proxyHoisted, permissionHoisted, makeStartOpts } from './claude-backend.fixture'
import { ClaudeBackend } from './claude-backend'

describe('ClaudeBackend', () => {
  beforeEach(() => {
    hoisted.captured.emit = null
    hoisted.captured.onSessionId = null
    hoisted.captured.onQueuedTurnStart = null
    hoisted.captured.onStepBoundary = null
    hoisted.captured.getInterrupted = null
    hoisted.captured.getCurrentMessageId = null
    hoisted.captured.bridge = null
    hoisted.captured.iterationDone = null
    hoisted.captured.createSessionQueryMock.mockClear()
    hoisted.captured.buildClaudeOptionsMock.mockClear()
    hoisted.captured.warmupPrewarm.mockClear()
    hoisted.captured.warmupDispose.mockClear()
    hoisted.captured.mockQueryInterrupt.mockClear()
    hoisted.captured.mockQueryCancelAsyncMessage.mockClear()
    hoisted.captured.mockQueryClose.mockClear()
    hoisted.captured.mockQuerySetModel.mockClear()
    hoisted.captured.mockQueryRewindFiles.mockClear()
    hoisted.captured.mockQueryGetContextUsage.mockClear()
    hoisted.captured.mockQueryMcpServerStatus.mockClear()
    hoisted.captured.mockQueryReconnectMcpServer.mockClear()
    hoisted.captured.mockQueryToggleMcpServer.mockClear()
    hoisted.captured.mockQueryReloadPlugins.mockClear()
    permissionHoisted.createCanUseToolMock.mockClear()
    permissionHoisted.createCanUseToolMock.mockImplementation(() => ({ canUseTool: vi.fn(), trackPlanFile: vi.fn() }))
    permissionHoisted.rejectAllPendingMock.mockClear()
    proxyHoisted.ensureProxyMock.mockClear()
  })

  describe('lifecycle', () => {
    it('starts a fresh runtime when retrying after an error result and process exit', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const first = backend.send({ content: 'first' })
      await vi.waitFor(() => expect(hoisted.captured.getCurrentMessageId?.()).toBeTruthy())
      hoisted.captured.emit?.({ type: 'message_error', messageId: hoisted.captured.getCurrentMessageId!(),
        error: 'Restore configuration', errorInfo: { raw: 'Restore configuration', startupFailureReason: 'config_file_invalid' } })
      hoisted.captured.iterationDone?.resolve()
      await first
      await vi.waitFor(() => expect(backend.hasActiveRuntime()).toBe(false))

      const retry = backend.send({ content: 'retry after repairing config' })
      await vi.waitFor(() => expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(2))
      hoisted.captured.emit?.({ type: 'message_complete', messageId: hoisted.captured.getCurrentMessageId!() })
      await retry
      hoisted.captured.iterationDone?.resolve()
      await backend.close()
    })

    it('keeps the output sink alive until input EOF warnings have drained', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent(event => events.push(event))
      await backend.start(makeStartOpts())
      const bridge = hoisted.captured.bridge as { close: () => void }
      vi.spyOn(bridge, 'close').mockImplementation(() => {
        if (!hoisted.captured.mockQueryClose.mock.calls.length) hoisted.captured.emit?.({ type: 'user_message_appended',
          message: { id: 'exit-warning', role: 'assistant', providerId: 'system', status: 'complete', content: [], createdAt: new Date().toISOString(),
            metadata: { systemNotice: { source: 'Claude Code', level: 'warning', code: 'EDQUOT' } } } })
        hoisted.captured.iterationDone?.resolve()
      })
      await backend.close()
      expect(events).toContainEqual(expect.objectContaining({ type: 'user_message_appended' }))
      expect(hoisted.captured.mockQueryClose).toHaveBeenCalledOnce()
    })

    it('start() spawns a session query via createSessionQuery', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledOnce()
    })

    it('start() throws if called twice without close', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      await expect(backend.start(makeStartOpts())).rejects.toThrow(/already started/)
    })

    it('close() releases bridge and query', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      await backend.close()
      expect(hoisted.captured.mockQueryClose).toHaveBeenCalled()
    })

    it('maps apiKey and baseUrl from config into env', async () => {
      const backend = new ClaudeBackend()
      await backend.start({
        ...makeStartOpts(),
        config: { apiKey: 'sk-abc', baseUrl: 'https://proxy.example.com', extraEnv: { CUSTOM_VAR: 'x' } },
      })
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      const env = (opts as { env?: Record<string, string | undefined> }).env
      expect(env).toMatchObject({
        ANTHROPIC_API_KEY: 'sk-abc',
        ANTHROPIC_BASE_URL: 'https://proxy.example.com',
        CUSTOM_VAR: 'x',
      })
      expect(env?.PATH?.split(':')).toEqual(expect.arrayContaining(process.env.PATH!.split(':')))
    })

    it('inherits PATH so spawned bash can find git under a custom provider', async () => {
      const backend = new ClaudeBackend()
      await backend.start({
        ...makeStartOpts(),
        config: { baseUrl: 'https://proxy.example.com' },
      })
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      const env = (opts as { env?: Record<string, string | undefined> }).env
      expect(env?.PATH?.split(':')).toEqual(expect.arrayContaining(process.env.PATH!.split(':')))
      expect(env?.ANTHROPIC_BASE_URL).toBe('https://proxy.example.com')
    })

    it('leaves env undefined when provider config carries no env keys (SDK inherits process.env)', async () => {
      const backend = new ClaudeBackend()
      await backend.start({ ...makeStartOpts(), config: {} })
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      expect((opts as { env?: unknown }).env).toBeUndefined()
    })

    it('mirrors only the provider keys into settingsEnv and blanks a foreign ANTHROPIC_AUTH_TOKEN', async () => {
      const backend = new ClaudeBackend()
      await backend.start({
        ...makeStartOpts(),
        config: { apiKey: 'sk-abc', baseUrl: 'https://proxy.example.com', extraEnv: { CUSTOM_VAR: 'x' } },
      })
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      expect((opts as { settingsEnv?: unknown }).settingsEnv).toEqual({
        ANTHROPIC_API_KEY: 'sk-abc',
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_BASE_URL: 'https://proxy.example.com',
        CUSTOM_VAR: 'x',
      })
    })

    it('sends no settingsEnv for the first-party account so user settings files apply as-is', async () => {
      const backend = new ClaudeBackend()
      await backend.start({ ...makeStartOpts(), config: {} })
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      expect((opts as { settingsEnv?: unknown }).settingsEnv).toBeUndefined()
    })
  })

  describe('event forwarding', () => {
    it('onEvent subscribers receive events emitted via the SDK loop', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      hoisted.captured.emit?.({ type: 'status_change', status: 'streaming' })
      expect(events).toHaveLength(1)
      expect(events[0]?.type).toBe('status_change')
    })

    it('onEvent returns an unsubscribe function', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      const unsub = backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      unsub()
      hoisted.captured.emit?.({ type: 'status_change', status: 'idle' })
      expect(events).toHaveLength(0)
    })

    it('onProviderSessionId fires when SDK emits system.init sessionId', async () => {
      const backend = new ClaudeBackend()
      const ids: string[] = []
      backend.onProviderSessionId((id) => ids.push(id))
      await backend.start(makeStartOpts())
      hoisted.captured.onSessionId?.('sdk-sid-abc')
      expect(ids).toEqual(['sdk-sid-abc'])
      expect(backend.getCurrentProviderSessionId()).toBe('sdk-sid-abc')
    })

    it('keeps the resumed provider session id while a replacement run has produced no content', async () => {
      const backend = new ClaudeBackend()
      const ids: string[] = []
      backend.onProviderSessionId((id) => ids.push(id))
      await backend.start({ ...makeStartOpts(), providerSessionId: 'sdk-known-good' })

      hoisted.captured.onSessionId?.('sdk-fresh-empty')

      expect(ids).toEqual([])
      expect(backend.getCurrentProviderSessionId()).toBe('sdk-known-good')
    })

    it('adopts the replacement provider session id once the run streams content', async () => {
      const backend = new ClaudeBackend()
      const ids: string[] = []
      backend.onProviderSessionId((id) => ids.push(id))
      await backend.start({ ...makeStartOpts(), providerSessionId: 'sdk-known-good' })
      hoisted.captured.onSessionId?.('sdk-fresh-real')

      hoisted.captured.emit?.({
        type: 'content_delta',
        messageId: 'msg-1',
        delta: { type: 'text', text: 'hi' },
      } as AgentEvent)

      expect(ids).toEqual(['sdk-fresh-real'])
      expect(backend.getCurrentProviderSessionId()).toBe('sdk-fresh-real')
    })

    it('drops the staged provider session id when the runtime is released before any content', async () => {
      const backend = new ClaudeBackend()
      await backend.start({ ...makeStartOpts(), providerSessionId: 'sdk-known-good' })
      hoisted.captured.onSessionId?.('sdk-fresh-empty')
      hoisted.captured.iterationDone?.resolve()
      await backend.close()

      expect(backend.getCurrentProviderSessionId()).toBe('sdk-known-good')
    })
  })

  describe('openai-chat proxy provider', () => {
    it('authenticates to the sidecar with the key returned alongside its URL', async () => {
      const backend = new ClaudeBackend()
      await backend.start({
        ...makeStartOpts(),
        config: {
          extraEnv: { ANTHROPIC_AUTH_TOKEN: 'user-token' },
          proxy: { name: 'p', api_base_url: 'https://up/chat/completions', api_key: 'k', models: ['m'] },
        },
      })

      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      const env = (opts as { env?: Record<string, string | undefined> }).env
      expect(env?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:45001')
      expect(env?.ANTHROPIC_API_KEY).toBe('local-proxy-key')
      expect(env?.ANTHROPIC_AUTH_TOKEN).toBe('local-proxy-key')
      hoisted.captured.iterationDone?.resolve()
      await backend.close()
    })

    it('stops routing through the sidecar after switching back to a provider without a proxy', async () => {
      const backend = new ClaudeBackend()
      await backend.start({
        ...makeStartOpts(),
        config: { proxy: { name: 'p', api_base_url: 'https://up/chat/completions', api_key: 'k', models: ['m'] } },
      })
      hoisted.captured.iterationDone?.resolve()
      await backend.close()

      await backend.start({ ...makeStartOpts(), config: {} })

      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[1]!
      const env = (opts as { env?: Record<string, string | undefined> }).env
      expect(env?.ANTHROPIC_BASE_URL).toBeUndefined()
    })
  })

  describe('send()', () => {
    it('emits message_start and status_change, pushes user message, resolves on message_complete', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())

      const sendPromise = backend.send({ content: 'hello' })
      await new Promise((r) => setTimeout(r, 0))

      const startEvt = events.find((e) => e.type === 'message_start') as Extract<AgentEvent, { type: 'message_start' }> | undefined
      expect(startEvt).toBeDefined()
      expect(events.some((e) => e.type === 'status_change' && e.status === 'streaming')).toBe(true)

      const messageId = startEvt!.message.id
      hoisted.captured.emit?.({ type: 'message_complete', messageId, metadata: {} })
      await sendPromise
    })

    it('reports a live model switch the SDK refuses and revives on the requested model', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.mockQuerySetModel.mockRejectedValueOnce(new Error('model refused'))

      await expect(backend.setModel('claude-opus-4-8')).rejects.toThrow('model refused')

      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')
      void backend.send({ content: 'hi' })
      await new Promise((r) => setTimeout(r, 0))
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls.at(-1)!
      expect((opts as { model?: string }).model).toBe('claude-opus-4-8')
    })

    it('send() throws if backend not started', async () => {
      const backend = new ClaudeBackend()
      await expect(backend.send({ content: 'x' })).rejects.toThrow(/not started/)
    })

    it('onQueuedTurnStart transfers the pending resolver so message_complete(queuedMessageId) unblocks send()', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())

      const sendPromise = backend.send({ content: 'turn 2' })
      await new Promise((r) => setTimeout(r, 0))

      const originalStart = events.find(
        (e) => e.type === 'message_start',
      ) as Extract<AgentEvent, { type: 'message_start' }> | undefined
      const originalId = originalStart!.message.id

      const queuedMessageId = 'msg_queued_xyz'
      hoisted.captured.onQueuedTurnStart?.(queuedMessageId)

      hoisted.captured.emit?.({ type: 'message_complete', messageId: queuedMessageId, metadata: {} })

      await expect(sendPromise).resolves.toBeUndefined()
      expect(queuedMessageId).not.toBe(originalId)
    })

    it('message_complete with the original messageId still resolves when no queued turn happened', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())

      const sendPromise = backend.send({ content: 'turn 1' })
      await new Promise((r) => setTimeout(r, 0))

      const startEvt = events.find(
        (e) => e.type === 'message_start',
      ) as Extract<AgentEvent, { type: 'message_start' }> | undefined
      hoisted.captured.emit?.({ type: 'message_complete', messageId: startEvt!.message.id, metadata: {} })

      await expect(sendPromise).resolves.toBeUndefined()
    })
  })

  describe('stageInstruction()', () => {
    it('pushes a non-querying transcript entry ahead of the user message', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const pushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')

      backend.stageInstruction('YOU ARE A SIDE CHAT')
      const sendPromise = backend.send({ content: 'why is this slow?' })
      await new Promise((r) => setTimeout(r, 0))

      expect(pushSpy).toHaveBeenCalledTimes(2)
      const [instruction] = pushSpy.mock.calls[0]! as [Record<string, unknown>]
      // shouldQuery:false is what makes this an append rather than a turn — the
      // SDK merges it into the next message that does query.
      expect(instruction.shouldQuery).toBe(false)
      expect(instruction.message).toEqual({ role: 'user', content: 'YOU ARE A SIDE CHAT' })
      const [userMsg] = pushSpy.mock.calls[1]! as [{ message: { content: unknown } }]
      expect(userMsg.message.content).toBe('why is this slow?')

      const startEvt = events.find((e) => e.type === 'message_start') as Extract<AgentEvent, { type: 'message_start' }>
      hoisted.captured.emit?.({ type: 'message_complete', messageId: startEvt.message.id, metadata: {} })
      await sendPromise
    })

    it('delivers once — a second turn pushes only the user message', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const pushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')

      backend.stageInstruction('YOU ARE A SIDE CHAT')
      const first = backend.send({ content: 'a' })
      await new Promise((r) => setTimeout(r, 0))
      let startEvt = events.find((e) => e.type === 'message_start') as Extract<AgentEvent, { type: 'message_start' }>
      hoisted.captured.emit?.({ type: 'message_complete', messageId: startEvt.message.id, metadata: {} })
      await first

      events.length = 0
      pushSpy.mockClear()
      const second = backend.send({ content: 'b' })
      await new Promise((r) => setTimeout(r, 0))

      expect(pushSpy).toHaveBeenCalledTimes(1)

      startEvt = events.find((e) => e.type === 'message_start') as Extract<AgentEvent, { type: 'message_start' }>
      hoisted.captured.emit?.({ type: 'message_complete', messageId: startEvt.message.id, metadata: {} })
      await second
    })
  })

  describe('task-notification wake on a rebuilt runtime', () => {
    /**
     * The idle reaper releases the runtime between turns. A mailbox wake is the
     * first traffic on the replacement runtime, and it opens no turn of its own
     * — `iterateMessages` seeds its turn id from `getCurrentMessageId()`. If the
     * finished turn's id survives the release, the fresh loop treats that closed
     * bubble as the open turn: the wake reply streams into the previous message
     * and no `message_start` / `streaming` is ever emitted.
     */
    it('does not carry the completed turn id into the replacement runtime', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())

      const sendPromise = backend.send({ content: 'turn 1' })
      await new Promise((r) => setTimeout(r, 0))
      const startEvt = events.find(
        (e) => e.type === 'message_start',
      ) as Extract<AgentEvent, { type: 'message_start' }> | undefined
      hoisted.captured.emit?.({ type: 'message_complete', messageId: startEvt!.message.id, metadata: {} })
      await sendPromise
      expect(hoisted.captured.getCurrentMessageId?.()).toBe(startEvt!.message.id)

      hoisted.captured.iterationDone?.resolve()
      await backend.releaseRuntime('idle')

      await backend.injectTaskNotification('mailbox ready')

      expect(hoisted.captured.getCurrentMessageId?.()).toBe('')
    })
  })

  describe('interrupt()', () => {
    it('calls query.interrupt()', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      await backend.interrupt()
      expect(hoisted.captured.mockQueryInterrupt).toHaveBeenCalledOnce()
    })

    it('cancels SDK messages that survived the interrupted turn', async () => {
      hoisted.captured.mockQueryInterrupt.mockResolvedValueOnce({ still_queued: ['queued-1', 'queued-2'] })
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())

      await backend.interrupt()

      expect(hoisted.captured.mockQueryCancelAsyncMessage).toHaveBeenCalledTimes(2)
      expect(hoisted.captured.mockQueryCancelAsyncMessage).toHaveBeenCalledWith('queued-1')
      expect(hoisted.captured.mockQueryCancelAsyncMessage).toHaveBeenCalledWith('queued-2')
    })
  })

  // Regression: a turn interrupted while the CLI is wedged (network stall) never
  // produces a `result`, so the `interrupted` latch stays set forever and
  // iterateMessages swallows every later SDK message — the session looks frozen
  // in the UI while the agent keeps working in the background.
  describe('interrupt that the CLI never settles', () => {
    it('does not hang interrupt() when query.interrupt() never resolves, and rebuilds the wedged runtime', async () => {
      vi.useFakeTimers()
      try {
        hoisted.captured.mockQueryInterrupt.mockImplementationOnce(() => new Promise(() => {}))
        const backend = new ClaudeBackend()
        await backend.start(makeStartOpts())

        const interrupted = backend.interrupt()
        await vi.advanceTimersByTimeAsync(30_000)

        await expect(interrupted).resolves.toBeUndefined()
        expect(hoisted.captured.mockQueryClose).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('synthesises message_interrupted and rebuilds when the acked interrupt yields no terminal event', async () => {
      vi.useFakeTimers()
      try {
        const backend = new ClaudeBackend()
        const events: AgentEvent[] = []
        backend.onEvent((e) => events.push(e))
        await backend.start(makeStartOpts())

        const sendPromise = backend.send({ content: 'hello' })
        await vi.advanceTimersByTimeAsync(0)
        const startEvt = events.find((e) => e.type === 'message_start') as Extract<AgentEvent, { type: 'message_start' }>

        await backend.interrupt()
        // CLI acked the interrupt but never emits `result`.
        await vi.advanceTimersByTimeAsync(30_000)

        const terminal = events.find(
          (e) => e.type === 'message_interrupted' && e.messageId === startEvt.message.id,
        )
        expect(terminal).toBeDefined()
        expect(hoisted.captured.mockQueryClose).toHaveBeenCalled()
        await expect(sendPromise).resolves.toBeUndefined()
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps the interrupted latch off once the turn ends normally', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())

      const sendPromise = backend.send({ content: 'hello' })
      await new Promise((r) => setTimeout(r, 0))
      const startEvt = events.find((e) => e.type === 'message_start') as Extract<AgentEvent, { type: 'message_start' }>

      await backend.interrupt()
      expect(hoisted.captured.getInterrupted?.()).toBe(true)

      hoisted.captured.emit?.({ type: 'message_interrupted', messageId: startEvt.message.id, metadata: {} })
      await sendPromise

      expect(hoisted.captured.getInterrupted?.()).toBe(false)
    })

    it('clears the interrupted latch when a queued send starts a new turn', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())

      await backend.interrupt()
      expect(hoisted.captured.getInterrupted?.()).toBe(true)

      // The renderer still believes the session is streaming, so the next user
      // message arrives as priority=next. It must not inherit the stale latch.
      const nextSend = backend.send({ content: 'next turn', priority: 'next', clientMessageId: 'cm-1' })
      await new Promise((r) => setTimeout(r, 0))

      expect(hoisted.captured.getInterrupted?.()).toBe(false)
      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: {},
      })
      await nextSend
    })
  })

  describe('queued send (priority=next)', () => {
    it('keeps user messages host-owned across step boundaries and starts one after the turn settles', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())

      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))

      const bridgePushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')
      await backend.send({ content: 'queued', clientMessageId: 'user_2', priority: 'next' })

      expect(bridgePushSpy).not.toHaveBeenCalled()

      hoisted.captured.onStepBoundary?.()
      expect(bridgePushSpy).not.toHaveBeenCalled()

      const startEvt = events.find((e) => e.type === 'message_start') as Extract<AgentEvent, { type: 'message_start' }> | undefined
      hoisted.captured.emit?.({ type: 'message_complete', messageId: startEvt!.message.id, metadata: {} })
      await firstSend
      await new Promise((r) => setTimeout(r, 0))

      expect(bridgePushSpy).toHaveBeenCalledTimes(1)
      const [message, tag] = bridgePushSpy.mock.calls[0]!
      expect(tag).toBeUndefined()
      expect(message).toMatchObject({ message: { content: 'queued' }, priority: undefined })
      expect(events).toContainEqual({ type: 'queued_message_consumed', clientMessageId: 'user_2' })

      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: {},
      })
    })

    it('promotes an idle queued request to a normal SDK turn without queue priority', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const bridgePushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')

      const sendPromise = backend.send({ content: 'queued', clientMessageId: 'user_q', priority: 'next' })
      await new Promise((r) => setTimeout(r, 0))

      expect(bridgePushSpy).toHaveBeenCalledTimes(1)
      const [message, tag] = bridgePushSpy.mock.calls[0]!
      expect(tag).toBeUndefined()
      expect(message).toMatchObject({ priority: undefined })
      expect(events[0]).toEqual({ type: 'queued_message_consumed', clientMessageId: 'user_q' })
      expect(events.some((e) => e.type === 'message_start')).toBe(true)

      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: {},
      })
      await sendPromise
    })

    it('releases queued user messages one turn at a time', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))
      await backend.send({ content: 'turn 2', clientMessageId: 'user_2', priority: 'next' })
      await backend.send({ content: 'turn 3', clientMessageId: 'user_3', priority: 'later' })
      const bridgePushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')

      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: {},
      })
      await firstSend
      await new Promise((r) => setTimeout(r, 0))

      expect(bridgePushSpy).toHaveBeenCalledTimes(1)
      expect(bridgePushSpy.mock.calls[0]?.[0]).toMatchObject({ message: { content: 'turn 2' } })
      hoisted.captured.onStepBoundary?.()
      expect(bridgePushSpy).toHaveBeenCalledTimes(1)

      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: {},
      })
      await new Promise((r) => setTimeout(r, 0))

      expect(bridgePushSpy).toHaveBeenCalledTimes(2)
      expect(bridgePushSpy.mock.calls[1]?.[0]).toMatchObject({ message: { content: 'turn 3' } })
      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: {},
      })
    })

    it('dequeueMessage removes a host-owned queued send before the current turn settles', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))

      await backend.send({ content: 'queued', clientMessageId: 'user_2', priority: 'next' })

      const bridgePushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')
      const removed = backend.dequeueMessage('user_2')
      expect(removed).toBe(true)

      hoisted.captured.onStepBoundary?.()
      expect(bridgePushSpy).not.toHaveBeenCalled()

      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: {},
      })
      await firstSend
      await new Promise((r) => setTimeout(r, 0))
      expect(bridgePushSpy).not.toHaveBeenCalled()
    })

    it('converts one host-owned queued message to SDK priority next', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))
      await backend.send({ content: 'steer this', clientMessageId: 'user_2', priority: 'next' })

      const bridgePushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')
      await backend.handleCommand({ kind: 'claude.steer_queued', clientMessageId: 'user_2' })

      expect(bridgePushSpy).toHaveBeenCalledTimes(1)
      const [message, tag] = bridgePushSpy.mock.calls[0]!
      expect(tag).toBe('user_2')
      expect(message).toMatchObject({ message: { content: 'steer this' }, priority: 'next' })

      hoisted.captured.onStepBoundary?.()
      expect(bridgePushSpy).toHaveBeenCalledTimes(1)

      const bridge = hoisted.captured.bridge as AsyncIterable<unknown>
      const iterator = bridge[Symbol.asyncIterator]()
      await iterator.next()
      await iterator.next()
      expect(events).toContainEqual({ type: 'queued_message_consumed', clientMessageId: 'user_2' })

      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: {},
      })
      await firstSend
    })

    it('keeps reporting aborted_tools after a steer, which cancels nothing', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))
      await backend.send({ content: 'steer this', clientMessageId: 'user_2', priority: 'next' })
      await backend.handleCommand({ kind: 'claude.steer_queued', clientMessageId: 'user_2' })

      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: { terminalReason: 'aborted_tools', durationMs: 42 },
      })
      await firstSend

      const complete = events.find((e) => e.type === 'message_complete') as Extract<AgentEvent, { type: 'message_complete' }>
      expect(complete.metadata?.terminalReason).toBe('aborted_tools')
      expect(complete.metadata?.durationMs).toBe(42)
    })

    it('still reports an aborted_tools turn that no steer caused', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const send = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))

      hoisted.captured.emit?.({
        type: 'message_complete',
        messageId: hoisted.captured.getCurrentMessageId?.() ?? '',
        metadata: { terminalReason: 'aborted_tools' },
      })
      await send

      const complete = events.find((e) => e.type === 'message_complete') as Extract<AgentEvent, { type: 'message_complete' }>
      expect(complete.metadata?.terminalReason).toBe('aborted_tools')
    })

    it('keeps the host queue closed while a steered message runs its continuation turn', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))
      await backend.send({ content: 'steer this', clientMessageId: 'user_2', priority: 'next' })
      await backend.handleCommand({ kind: 'claude.steer_queued', clientMessageId: 'user_2' })

      hoisted.captured.emit?.({ type: 'message_complete', messageId: hoisted.captured.getCurrentMessageId?.() ?? '', metadata: {} })
      await firstSend
      hoisted.captured.onQueuedTurnStart?.('msg_continuation')
      hoisted.captured.emit?.({
        type: 'message_start',
        message: { id: 'msg_continuation', role: 'assistant', status: 'streaming', content: [], createdAt: new Date().toISOString(), providerId: 'claude' },
      })
      hoisted.captured.emit?.({ type: 'status_change', status: 'streaming' })

      const bridgePushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')
      await backend.send({ content: 'queued', clientMessageId: 'user_3', priority: 'next' })
      expect(bridgePushSpy).not.toHaveBeenCalled()
      expect(events).not.toContainEqual({ type: 'queued_message_consumed', clientMessageId: 'user_3' })

      hoisted.captured.emit?.({ type: 'message_complete', messageId: 'msg_continuation', metadata: {} })
      await new Promise((r) => setTimeout(r, 0))

      expect(bridgePushSpy).toHaveBeenCalledTimes(1)
      expect(bridgePushSpy.mock.calls[0]?.[0]).toMatchObject({ message: { content: 'queued' }, priority: undefined })
      expect(events).toContainEqual({ type: 'queued_message_consumed', clientMessageId: 'user_3' })
      hoisted.captured.emit?.({ type: 'message_complete', messageId: hoisted.captured.getCurrentMessageId?.() ?? '', metadata: {} })
    })

    it('splits the live assistant when a steer is consumed', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))
      const sealedId = hoisted.captured.getCurrentMessageId?.() ?? ''
      await backend.send({ content: 'steer this', clientMessageId: 'user_2', priority: 'next' })
      await backend.send({ content: 'queued', clientMessageId: 'user_3', priority: 'later' })
      await backend.handleCommand({ kind: 'claude.steer_queued', clientMessageId: 'user_2' })

      const bridge = hoisted.captured.bridge as AsyncIterable<unknown> & { consumedTags: readonly string[] }
      const iterator = bridge[Symbol.asyncIterator]()
      await iterator.next()
      await iterator.next()

      const continuationId = hoisted.captured.getCurrentMessageId?.() ?? ''
      const consumeIdx = events.findIndex((e) => e.type === 'queued_message_consumed' && e.clientMessageId === 'user_2')
      expect(consumeIdx).toBeGreaterThan(0)
      expect(events[consumeIdx - 1]).toMatchObject({
        type: 'message_complete',
        messageId: sealedId,
        metadata: { queuedTurnCount: 1 },
      })
      expect(events[consumeIdx + 1]).toMatchObject({
        type: 'message_start',
        message: { id: continuationId, role: 'assistant', status: 'streaming', providerId: 'claude', content: [] },
      })
      expect(events[consumeIdx + 2]).toEqual({ type: 'status_change', status: 'streaming' })
      expect(continuationId).not.toBe(sealedId)
      expect(bridge.consumedTags).not.toContain('user_2')

      const bridgePushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')
      await new Promise((r) => setTimeout(r, 0))
      expect(bridgePushSpy).not.toHaveBeenCalled()
      let settled = false
      void firstSend.then(() => { settled = true })
      await new Promise((r) => setTimeout(r, 0))
      expect(settled).toBe(false)

      hoisted.captured.emit?.({ type: 'message_complete', messageId: continuationId, metadata: {} })
      await firstSend
    })

    it('does not split the assistant when a task notification is consumed', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))
      const sealedId = hoisted.captured.getCurrentMessageId?.() ?? ''
      await backend.injectTaskNotification('mailbox ready')
      hoisted.captured.onStepBoundary?.()

      const bridge = hoisted.captured.bridge as AsyncIterable<unknown>
      const iterator = bridge[Symbol.asyncIterator]()
      await iterator.next()
      await iterator.next()

      expect(events.filter((e) => e.type === 'message_complete')).toEqual([])
      expect(hoisted.captured.getCurrentMessageId?.()).toBe(sealedId)
      const consumed = events.filter((e) => e.type === 'queued_message_consumed')
      expect(consumed).toHaveLength(1)
      expect(consumed[0]).toMatchObject({ clientMessageId: expect.stringMatching(/^task-notify-/) })

      hoisted.captured.emit?.({ type: 'message_complete', messageId: sealedId, metadata: {} })
      await firstSend
    })

    it('holds queued messages while a consumed steer awaits its continuation turn', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const firstSend = backend.send({ content: 'turn 1', clientMessageId: 'user_1' })
      await new Promise((r) => setTimeout(r, 0))
      const sealedId = hoisted.captured.getCurrentMessageId?.() ?? ''
      await backend.send({ content: 'steer this', clientMessageId: 'user_2', priority: 'next' })
      await backend.send({ content: 'queued', clientMessageId: 'user_3', priority: 'later' })
      await backend.handleCommand({ kind: 'claude.steer_queued', clientMessageId: 'user_2' })

      const bridge = hoisted.captured.bridge as AsyncIterable<unknown>
      const iterator = bridge[Symbol.asyncIterator]()
      await iterator.next()
      await iterator.next()

      const continuationId = hoisted.captured.getCurrentMessageId?.() ?? ''
      expect(continuationId).not.toBe(sealedId)

      const bridgePushSpy = vi.spyOn(hoisted.captured.bridge as { push: (...args: unknown[]) => void }, 'push')
      await backend.send({ content: 'typed mid-steer', clientMessageId: 'user_4', priority: 'next' })
      expect(bridgePushSpy).not.toHaveBeenCalled()

      hoisted.captured.emit?.({ type: 'message_complete', messageId: continuationId, metadata: {} })
      await firstSend
      await new Promise((r) => setTimeout(r, 0))
      expect(bridgePushSpy).toHaveBeenCalledTimes(1)
      expect(bridgePushSpy.mock.calls[0]?.[0]).toMatchObject({ message: { content: 'queued' }, priority: undefined })

      hoisted.captured.emit?.({ type: 'message_complete', messageId: hoisted.captured.getCurrentMessageId?.() ?? '', metadata: {} })
      await new Promise((r) => setTimeout(r, 0))
      expect(bridgePushSpy).toHaveBeenCalledTimes(2)
      expect(bridgePushSpy.mock.calls[1]?.[0]).toMatchObject({ message: { content: 'typed mid-steer' } })
      hoisted.captured.emit?.({ type: 'message_complete', messageId: hoisted.captured.getCurrentMessageId?.() ?? '', metadata: {} })
    })

    it('rejects queued steer when there is no active Claude turn', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())

      await expect(backend.handleCommand({ kind: 'claude.steer_queued', clientMessageId: 'missing' }))
        .rejects.toThrow('active Claude turn')
    })
  })

  describe('prewarm()', () => {
    it('rejects start when a remote project key reaches the local backend', async () => {
      const backend = new ClaudeBackend()

      await expect(backend.start({
        ...makeStartOpts(),
        projectPath: 'remote:env-1:/srv/project',
        cwd: 'remote:env-1:/srv/project',
      })).rejects.toThrow('remote project key')

      expect(hoisted.captured.createSessionQueryMock).not.toHaveBeenCalled()
    })

    it('rejects start when cwd is not absolute', async () => {
      const backend = new ClaudeBackend()

      await expect(backend.start({
        ...makeStartOpts(),
        cwd: 'relative/project',
      })).rejects.toThrow('absolute')

      expect(hoisted.captured.createSessionQueryMock).not.toHaveBeenCalled()
    })

    it('rejects a remote project key before building local SDK spawn options', () => {
      const backend = new ClaudeBackend()

      backend.prewarm({
        ...makeStartOpts(),
        projectPath: 'remote:env-1:/srv/project',
        cwd: 'remote:env-1:/srv/project',
      })

      expect(hoisted.captured.buildClaudeOptionsMock).not.toHaveBeenCalled()
      expect(hoisted.captured.warmupPrewarm).not.toHaveBeenCalled()
    })

    it('skips prewarm when cwd is not absolute', () => {
      const backend = new ClaudeBackend()

      backend.prewarm({
        ...makeStartOpts(),
        cwd: 'relative/project',
      })

      expect(hoisted.captured.buildClaudeOptionsMock).not.toHaveBeenCalled()
      expect(hoisted.captured.warmupPrewarm).not.toHaveBeenCalled()
    })

    it('forwards buildClaudeOptions(opts) to warmupManager.prewarm', () => {
      const backend = new ClaudeBackend()
      backend.prewarm({
        sessionId: 'sess-prewarm',
        projectPath: '/tmp/proj',
        cwd: '/tmp/proj',
        config: { apiKey: 'sk-test' },
        permissionMode: 'default',
        effort: 'high',
        model: 'claude-opus',
        abortController: new AbortController(),
      })
      expect(hoisted.captured.buildClaudeOptionsMock).toHaveBeenCalledOnce()
      expect(hoisted.captured.warmupPrewarm).toHaveBeenCalledOnce()
      expect(hoisted.captured.warmupPrewarm).toHaveBeenCalledWith(
        expect.any(Object),
        'sess-prewarm',
      )
      const builtOpts = hoisted.captured.buildClaudeOptionsMock.mock.calls[0]![0] as {
        cwd: string
        model: string
        effort: string
        env?: Record<string, string>
      }
      expect(builtOpts.cwd).toBe('/tmp/proj')
      expect(builtOpts.model).toBe('claude-opus')
      expect(builtOpts.effort).toBe('high')
      expect(builtOpts.env?.ANTHROPIC_API_KEY).toBe('sk-test')
    })

    it('skips prewarm when active runtime already matches the requested key (no wasted warmup process)', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.warmupPrewarm.mockClear()
      backend.prewarm(makeStartOpts())
      expect(hoisted.captured.warmupPrewarm).not.toHaveBeenCalled()
    })

    it('still forwards prewarm when key changes after start (rebuild-ahead: e.g. model/effort change)', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.warmupPrewarm.mockClear()
      backend.prewarm({ ...makeStartOpts(), model: 'claude-opus' })
      expect(hoisted.captured.warmupPrewarm).toHaveBeenCalledOnce()
    })

    it('start() passes the warmupManager into createSessionQuery', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      expect((opts as { warmupManager?: unknown }).warmupManager).toBeDefined()
    })

    it('close() does NOT dispose the global warmupManager (would clobber other sessions sharing it)', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      hoisted.captured.warmupDispose.mockClear()
      await backend.close()
      expect(hoisted.captured.warmupDispose).not.toHaveBeenCalled()
    })

    it('prewarm() passes a real canUseTool into buildClaudeOptions (not undefined)', () => {
      const backend = new ClaudeBackend()
      backend.prewarm(makeStartOpts())
      const builtOpts = hoisted.captured.buildClaudeOptionsMock.mock.calls[0]![0] as { canUseTool?: unknown; trackPlanFile?: unknown }
      expect(builtOpts.canUseTool).toBeTypeOf('function')
      expect(builtOpts.trackPlanFile).toBeTypeOf('function')
    })

    it('prewarm() then start() reuse the same canUseTool instance (SDK warm process binds to prewarm callback)', async () => {
      const sentinelCanUseTool = vi.fn()
      const sentinelTrackPlanFile = vi.fn()
      permissionHoisted.createCanUseToolMock.mockImplementation(() => ({ canUseTool: sentinelCanUseTool, trackPlanFile: sentinelTrackPlanFile }))
      const backend = new ClaudeBackend()
      backend.prewarm(makeStartOpts())
      const prewarmOpts = hoisted.captured.buildClaudeOptionsMock.mock.calls[0]![0] as { canUseTool?: unknown }
      await backend.start(makeStartOpts())
      const startOpts = hoisted.captured.createSessionQueryMock.mock.calls[0]![1] as { canUseTool?: unknown }
      expect(permissionHoisted.createCanUseToolMock).toHaveBeenCalledTimes(1)
      expect(prewarmOpts.canUseTool).toBe(sentinelCanUseTool)
      expect(startOpts.canUseTool).toBe(sentinelCanUseTool)
    })
  })

  describe('rebuild()', () => {
    it.each(['send-first', 'rebuild-first'])('serializes %s while an old runtime drains', async order => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const oldIteration = hoisted.captured.iterationDone!
      const release = backend.releaseRuntime('idle')
      const changed = { ...makeStartOpts(), cwd: '/tmp/proj/.worktrees/changed' }
      const operations = order === 'send-first'
        ? [backend.send({ content: 'retry' }), backend.rebuild(changed)]
        : [backend.rebuild(changed), backend.send({ content: 'retry' })]
      // Attach rejection handlers immediately so a failed serialization is an
      // assertion failure, not an unhandled rejection during the test.
      const settled = Promise.allSettled([release, ...operations])
      oldIteration.resolve()
      await vi.waitFor(() => expect(hoisted.captured.getCurrentMessageId?.()).toBeTruthy())
      hoisted.captured.emit?.({ type: 'message_complete', messageId: hoisted.captured.getCurrentMessageId!() })
      expect((await settled).map(result => result.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled'])
      const cwds = hoisted.captured.createSessionQueryMock.mock.calls.map(([, opts]) => (opts as { cwd?: string }).cwd)
      expect(cwds).toEqual(['/tmp/proj', changed.cwd])
      hoisted.captured.iterationDone?.resolve()
      await backend.close()
    })

    it('starts the backend when called before start()', async () => {
      const backend = new ClaudeBackend()
      await backend.rebuild(makeStartOpts())
      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledOnce()
    })

    it('closes old query/bridge and re-spawns createSessionQuery with preserved providerSessionId', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.onSessionId?.('sdk-sid-original')

      const firstIterationDone = hoisted.captured.iterationDone!
      firstIterationDone.resolve()

      hoisted.captured.createSessionQueryMock.mockClear()
      await backend.rebuild({ ...makeStartOpts(), effort: 'xhigh' })

      expect(hoisted.captured.mockQueryClose).toHaveBeenCalledOnce()
      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledOnce()
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      expect((opts as { resume?: string; effort?: string }).resume).toBe('sdk-sid-original')
      expect((opts as { resume?: string; effort?: string }).effort).toBe('xhigh')
    })

    it('a runtime revived while a rebuild is releasing starts in the rebuilt cwd, not the replaced one', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const oldIteration = hoisted.captured.iterationDone!
      hoisted.captured.createSessionQueryMock.mockClear()

      // The old iteration is still draining when the renderer asks for context usage.
      const rebuild = backend.rebuild({ ...makeStartOpts(), cwd: '/tmp/proj/.worktrees/wt' })
      const usage = backend.getContextUsage()
      oldIteration.resolve()
      await Promise.all([rebuild, usage])

      const cwds = hoisted.captured.createSessionQueryMock.mock.calls.map(([, opts]) => (opts as { cwd?: string }).cwd)
      expect(cwds).toEqual(['/tmp/proj/.worktrees/wt'])
    })

    it('does NOT dispose the warmupManager (slot survives rebuild)', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      await backend.rebuild(makeStartOpts())
      expect(hoisted.captured.warmupDispose).not.toHaveBeenCalled()
    })
  })

  describe('rejectAllPending reason tagging', () => {
    it('interrupt() tags rejectAllPending with backend.interrupt', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      permissionHoisted.rejectAllPendingMock.mockClear()
      await backend.interrupt()
      expect(permissionHoisted.rejectAllPendingMock).toHaveBeenCalledWith(expect.any(Map), expect.any(Map), expect.any(Map), expect.any(Map), 'backend.interrupt')
    })

    it('close() tags rejectAllPending with backend.close', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      permissionHoisted.rejectAllPendingMock.mockClear()
      await backend.close()
      expect(permissionHoisted.rejectAllPendingMock).toHaveBeenCalledWith(expect.any(Map), expect.any(Map), expect.any(Map), expect.any(Map), 'backend.close')
    })

    it('rebuild() tags rejectAllPending with backend.rebuild', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      permissionHoisted.rejectAllPendingMock.mockClear()
      await backend.rebuild(makeStartOpts())
      expect(permissionHoisted.rejectAllPendingMock).toHaveBeenCalledWith(expect.any(Map), expect.any(Map), expect.any(Map), expect.any(Map), 'backend.rebuild')
    })
  })

  describe('idle dispose', () => {
    it('reports whether it owns an active runtime', async () => {
      const backend = new ClaudeBackend()
      expect(backend.hasActiveRuntime()).toBe(false)
      await backend.start(makeStartOpts())
      expect(backend.hasActiveRuntime()).toBe(true)
    })

    it('send() lazy-revives runtime after idle release', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(1)

      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')

      expect(backend.hasActiveRuntime()).toBe(false)

      void backend.send({ content: 'hi again' })
      await new Promise((r) => setTimeout(r, 0))

      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(2)
    })

    it('releaseRuntime preserves providerSessionId for resume', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.onSessionId?.('sdk-sid-resume')
      expect(backend.getCurrentProviderSessionId()).toBe('sdk-sid-resume')

      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')

      expect(backend.getCurrentProviderSessionId()).toBe('sdk-sid-resume')

      void backend.send({ content: 'after release' })
      await new Promise((r) => setTimeout(r, 0))

      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[1]!
      expect((opts as { resume?: string }).resume).toBe('sdk-sid-resume')
    })

    it('revives with the newest result usage as the baseline, not the original start options', async () => {
      const usage = (cacheReadInputTokens: number) => ({ 'claude-x': { inputTokens: 1, outputTokens: 1, cacheReadInputTokens, cacheCreationInputTokens: 0, costUSD: 0 } })
      const backend = new ClaudeBackend()
      await backend.start({ ...makeStartOpts(), modelUsageBaseline: usage(10) })
      hoisted.captured.onSessionId?.('sdk-sid-usage')
      hoisted.captured.emit?.({ type: 'message_complete', messageId: 'm1', metadata: { modelUsage: usage(500) } })

      hoisted.captured.iterationDone?.resolve()
      await backend.releaseRuntime('idle')
      void backend.send({ content: 'after release' })
      await new Promise((r) => setTimeout(r, 0))

      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[1]!
      expect((opts as { modelUsageBaseline?: unknown }).modelUsageBaseline).toEqual(usage(500))
    })

    it('does not release while background tasks are active', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.activeBackgroundTasks!.set('task-1', { toolUseId: 'tu-1', description: 'dev server' })
      await backend.releaseRuntime('idle')
      expect(backend.hasActiveRuntime()).toBe(true)

      hoisted.captured.activeBackgroundTasks!.delete('task-1')
      hoisted.captured.iterationDone?.resolve()
      await backend.releaseRuntime('idle')
      expect(backend.hasActiveRuntime()).toBe(false)
    })

    it('does not release while the CLI holds session crons, and forgets them with the runtime', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      const report = (opts as { onSessionCrons: (crons: unknown[]) => void }).onSessionCrons
      report([{ id: 'c1', schedule: '*/30 * * * *', recurring: true, prompt: 'ping' }])
      hoisted.captured.iterationDone?.resolve()

      await backend.releaseRuntime('idle')
      expect(backend.hasActiveRuntime()).toBe(true)
      expect(backend.hasScheduledWakeups()).toBe(true)

      report([])
      await backend.releaseRuntime('idle')
      expect(backend.hasActiveRuntime()).toBe(false)
    })

    it('emits session_schedules only when the reported set changes, and [] when the process goes', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      const report = (opts as { onSessionCrons: (crons: unknown[]) => void }).onSessionCrons
      const cron = { id: 'c1', schedule: '*/30 * * * *', recurring: true, prompt: 'ping' }
      const scheduleEvents = () => events.filter((e) => e.type === 'session_schedules')

      report([cron])
      report([cron])
      expect(scheduleEvents()).toEqual([expect.objectContaining({ schedules: [cron] })])

      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'rebuild') => Promise<void> }).releaseRuntime('rebuild')
      expect(scheduleEvents().at(-1)).toEqual(expect.objectContaining({ schedules: [] }))
    })

    it('a non-idle release drops the crons along with the CLI process', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      ;(opts as { onSessionCrons: (crons: unknown[]) => void }).onSessionCrons([{ id: 'c1', schedule: '0 9 * * *', recurring: true, prompt: 'daily' }])
      hoisted.captured.iterationDone?.resolve()

      await backend.releaseRuntime('close')
      expect(backend.hasActiveRuntime()).toBe(false)
      expect(backend.hasScheduledWakeups()).toBe(false)
    })

    it('releaseRuntime(rebuild) emits a stopped task_notification for each live background task', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.activeBackgroundTasks!.set('task-1', { toolUseId: 'tu-1', description: 'dev server' })
      hoisted.captured.activeBackgroundTasks!.set('task-2', { toolUseId: 'tu-2', description: 'test watcher' })
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))

      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'rebuild') => Promise<void> }).releaseRuntime('rebuild')

      const notifications = events.filter((e) => e.type === 'task_notification')
      expect(notifications).toHaveLength(2)
      expect(notifications[0]).toMatchObject({ taskId: 'task-1', toolUseId: 'tu-1', taskStatus: 'stopped' })
      expect(notifications[1]).toMatchObject({ taskId: 'task-2', toolUseId: 'tu-2', taskStatus: 'stopped' })
      expect(backend.hasActiveBackgroundTasks()).toBe(false)
    })

    it('releaseRuntime(close) does not emit task notifications for live background tasks', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.activeBackgroundTasks!.set('task-1', { toolUseId: 'tu-1', description: 'dev server' })
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))

      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'close') => Promise<void> }).releaseRuntime('close')

      expect(events.filter((e) => e.type === 'task_notification')).toHaveLength(0)
    })

    it('does not release while an interaction is pending', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const pp = (backend as unknown as { pendingPermissions: Map<string, unknown> }).pendingPermissions
      pp.set('req-1', {})
      await backend.releaseRuntime('idle')
      expect(backend.hasActiveRuntime()).toBe(true)
    })

    it('releaseRuntime tags rejectAllPending with backend.idle', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      permissionHoisted.rejectAllPendingMock.mockClear()

      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')

      expect(permissionHoisted.rejectAllPendingMock).toHaveBeenCalledWith(
        expect.any(Map), expect.any(Map), expect.any(Map), expect.any(Map), 'backend.idle',
      )
    })
  })

  describe('idle revival for bypass operations', () => {
    async function startThenIdleRelease(): Promise<ClaudeBackend> {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')
      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(1)
      return backend
    }

    it('rewindFiles() revives the runtime after idle release instead of returning No active session', async () => {
      const backend = await startThenIdleRelease()

      const result = await backend.rewindFiles('msg-1')

      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(2)
      expect(result.canRewind).toBe(true)
      expect(result.error).toBeUndefined()
      expect(hoisted.captured.mockQueryRewindFiles).toHaveBeenCalledWith('msg-1', undefined)
    })

    it('getContextUsage() revives the runtime after idle release instead of returning null', async () => {
      const backend = await startThenIdleRelease()

      const usage = await backend.getContextUsage()

      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(2)
      expect(usage).not.toBeNull()
      expect(usage?.totalTokens).toBe(5)
    })

    it('getMcpServerStatus() revives the runtime after idle release', async () => {
      const backend = await startThenIdleRelease()

      await backend.getMcpServerStatus()

      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(2)
      expect(hoisted.captured.mockQueryMcpServerStatus).toHaveBeenCalledOnce()
    })

    it('reconnectMcp() revives the runtime after idle release instead of throwing No active session', async () => {
      const backend = await startThenIdleRelease()

      await expect(backend.reconnectMcp('server-a')).resolves.toBeUndefined()
      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(2)
      expect(hoisted.captured.mockQueryReconnectMcpServer).toHaveBeenCalledWith('server-a')
    })

    it('toggleMcpServer() revives the runtime after idle release instead of throwing No active session', async () => {
      const backend = await startThenIdleRelease()

      await expect(backend.toggleMcpServer('server-a', false)).resolves.toBeUndefined()
      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(2)
      expect(hoisted.captured.mockQueryToggleMcpServer).toHaveBeenCalledWith('server-a', false)
    })

    it('reloadPlugins() revives the runtime after idle release instead of returning false', async () => {
      const backend = await startThenIdleRelease()

      await expect(backend.reloadPlugins()).resolves.toBe(true)
      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledTimes(2)
      expect(hoisted.captured.mockQueryReloadPlugins).toHaveBeenCalledOnce()
    })

    it('reloadSkills() calls query.reloadSkills() and emits refreshed commands', async () => {
      const backend = new ClaudeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((e) => events.push(e))
      await backend.start(makeStartOpts())
      const internals = backend as unknown as { query: { reloadSkills?: () => Promise<unknown>; supportedCommands?: () => Promise<Array<{ name: string; description: string; argumentHint: string }>> } }
      const reloadSkills = vi.fn(async () => ({ skills: [] }))
      const supportedCommands = vi.fn(async () => [{ name: 'triage', description: 'Triage', argumentHint: '' }])
      internals.query.reloadSkills = reloadSkills
      internals.query.supportedCommands = supportedCommands

      await backend.reloadSkills()

      expect(reloadSkills).toHaveBeenCalledOnce()
      expect(supportedCommands).toHaveBeenCalledOnce()
      expect(events).toContainEqual(expect.objectContaining({ type: 'session_commands' }))
    })

    it('reloadMcpServers() calls query.setMcpServers when bot servers exist or were attached', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      const internals = backend as unknown as {
        superoneMcpServer: unknown
        hasBotMcpServers: boolean
        query: { setMcpServers?: (servers: Record<string, unknown>) => Promise<{ added: string[]; removed: string[]; errors: Record<string, string> }> }
      }
      const setMcpServers = vi.fn(async () => ({ added: [], removed: [], errors: { broken: 'spawn failed' } }))
      internals.superoneMcpServer = { type: 'sdk', name: 'superone', instance: {} }
      internals.hasBotMcpServers = true
      internals.query.setMcpServers = setMcpServers

      await backend.reloadMcpServers()

      expect(setMcpServers).toHaveBeenCalledOnce()
      hoisted.captured.mockQueryMcpServerStatus.mockResolvedValueOnce([])
      expect(await backend.getMcpServerStatus()).toEqual([{ name: 'broken', status: 'failed', error: 'spawn failed' }])
    })

    it('reloadMcpServers() is a no-op when query is null and never revives an idle-released session', async () => {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')
      const callsBefore = hoisted.captured.createSessionQueryMock.mock.calls.length

      await backend.reloadMcpServers()

      expect(hoisted.captured.createSessionQueryMock.mock.calls.length).toBe(callsBefore)
    })
  })

  describe('setter write-through survives idle release', () => {
    async function startThenIdleRelease(): Promise<ClaudeBackend> {
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')
      return backend
    }

    it('setPermissionMode while idle-released applies the new mode to the revived runtime', async () => {
      const backend = await startThenIdleRelease()

      await backend.setPermissionMode('plan')
      void backend.send({ content: 'hi' })
      await new Promise((r) => setTimeout(r, 0))

      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[1]!
      expect((opts as { permissionMode?: string }).permissionMode).toBe('plan')
    })

    it('setSandbox while idle-released applies the new sandbox to the revived runtime', async () => {
      const backend = await startThenIdleRelease()

      await backend.setSandbox({ enabled: true, autoAllowBash: false })
      void backend.send({ content: 'hi' })
      await new Promise((r) => setTimeout(r, 0))

      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[1]!
      expect((opts as { sandboxInfo?: unknown }).sandboxInfo).toEqual({ enabled: true, autoAllowBash: false })
    })

    it('setUltracode while idle-released applies Ultracode to the revived runtime', async () => {
      const backend = await startThenIdleRelease()

      await backend.setUltracode(true)
      void backend.send({ content: 'hi' })
      await new Promise((r) => setTimeout(r, 0))

      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[1]!
      expect((opts as { ultracode?: boolean }).ultracode).toBe(true)
    })

    it('setModel while idle-released applies the new model to the revived runtime', async () => {
      const backend = await startThenIdleRelease()

      await backend.setModel('claude-opus-4-8')
      void backend.send({ content: 'hi' })
      await new Promise((r) => setTimeout(r, 0))

      const [, opts] = hoisted.captured.createSessionQueryMock.mock.calls[1]!
      expect((opts as { model?: string }).model).toBe('claude-opus-4-8')
    })
  })

  describe('subprocess cleanup on release (SIGTERM via spawn-AbortController)', () => {
    it('aborts the spawn-time AbortController on close so spawn({ signal }) delivers SIGTERM — cold-start path', async () => {
      const backend = new ClaudeBackend()
      const opts = makeStartOpts()
      await backend.start(opts)
      expect(opts.abortController.signal.aborted).toBe(false)
      hoisted.captured.iterationDone?.resolve()
      await backend.close()
      expect(opts.abortController.signal.aborted).toBe(true)
    })

    it('aborts the spawn-time AbortController on idle release too (not only close)', async () => {
      const backend = new ClaudeBackend()
      const opts = makeStartOpts()
      await backend.start(opts)
      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')
      expect(opts.abortController.signal.aborted).toBe(true)
    })

    it('aborts the WARMUP-time AbortController (not opts.abortController) when consume returned a slot', async () => {
      const warmupAC = new AbortController()
      hoisted.captured.createSessionQueryMock.mockImplementationOnce(
        (bridge: unknown, _opts: unknown, emit: (e: AgentEvent) => void, _gMid: () => string, _gTs: () => number, _gI: () => boolean, onSid: (id: string) => void, onQTS: (id: string) => void, onSB: () => void) => {
          hoisted.captured.emit = emit
          hoisted.captured.onSessionId = onSid
          hoisted.captured.onQueuedTurnStart = onQTS
          hoisted.captured.onStepBoundary = onSB
          hoisted.captured.bridge = bridge
          let resolveIter: () => void = () => {}
          const promise = new Promise<void>((r) => { resolveIter = r })
          hoisted.captured.iterationDone = { resolve: resolveIter, promise }
          return {
            query: {
              interrupt: hoisted.captured.mockQueryInterrupt,
              close: hoisted.captured.mockQueryClose,
              setModel: hoisted.captured.mockQuerySetModel,
              rewindFiles: hoisted.captured.mockQueryRewindFiles,
              getContextUsage: hoisted.captured.mockQueryGetContextUsage,
              mcpServerStatus: hoisted.captured.mockQueryMcpServerStatus,
              reconnectMcpServer: hoisted.captured.mockQueryReconnectMcpServer,
              toggleMcpServer: hoisted.captured.mockQueryToggleMcpServer,
              reloadPlugins: hoisted.captured.mockQueryReloadPlugins,
            },
            iterationDone: promise,
            spawnAbortController: warmupAC,
          }
        }
      )
      const backend = new ClaudeBackend()
      await backend.start(makeStartOpts())
      hoisted.captured.iterationDone?.resolve()
      await backend.close()
      expect(warmupAC.signal.aborted).toBe(true)
    })

    it('uses a fresh AbortController when ensureRuntime respawns after release (no reuse of aborted AC)', async () => {
      const backend = new ClaudeBackend()
      const opts = makeStartOpts()
      await backend.start(opts)
      hoisted.captured.iterationDone?.resolve()
      await (backend as unknown as { releaseRuntime: (r: 'idle') => Promise<void> }).releaseRuntime('idle')

      opts.abortController.abort()

      hoisted.captured.createSessionQueryMock.mockClear()
      void backend.send({ content: 'after release' })
      await new Promise((r) => setTimeout(r, 0))

      expect(hoisted.captured.createSessionQueryMock).toHaveBeenCalledOnce()
      const [, secondOpts] = hoisted.captured.createSessionQueryMock.mock.calls[0]!
      const respawnAC = (secondOpts as { abortController?: AbortController }).abortController
      expect(respawnAC).toBeInstanceOf(AbortController)
      expect(respawnAC?.signal.aborted).toBe(false)
    })
  })
})
