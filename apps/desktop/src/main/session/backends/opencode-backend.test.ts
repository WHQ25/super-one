import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import type { OpenCodeRuntime, OpenCodeRuntimeEvent, OpenCodeRuntimeOptions } from '../../opencode/opencode-runtime'

vi.mock('../../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../../mcp/mcp-config-service', () => ({ listMcpConfigs: () => [] }))
vi.mock('../../shell-path', async (original) => ({ ...(await original<typeof import('../../shell-path')>()), ensureShellPath: async () => {}, isShellPathReady: () => true }))
vi.mock('../../mcp/superone-mcp-stdio-state', () => ({ getSuperoneMcpStdioConfig: () => null }))
const mockGateTerminalTabsCall = vi.fn()
vi.mock('../../mcp/terminal-tabs-harness-gate', () => ({
  gateTerminalTabsCall: (...args: unknown[]) => mockGateTerminalTabsCall(...args),
}))
const mockGateAutomationCall = vi.fn()
vi.mock('../../mcp/automation-harness-gate', () => ({
  gateAutomationCall: (...args: unknown[]) => mockGateAutomationCall(...args),
}))

import { OpenCodeBackend, setOpenCodeRuntimeFactory } from './opencode-backend'
import { parseSessionSettings } from '@superone/runtime/server/session-settings'
import { applyDesktopSessionSettings } from '../../node-host/desktop-session-mutations'
import { Session } from '../session'
import type { BackendStartOptions } from '../types'

function startOptions(overrides: Partial<BackendStartOptions> = {}): BackendStartOptions {
  return {
    sessionId: 'superone-session',
    projectPath: '/project',
    cwd: '/project',
    config: {},
    permissionMode: 'default',
    abortController: new AbortController(),
    ...overrides,
  }
}

describe('OpenCodeBackend', () => {
  let route: (event: OpenCodeRuntimeEvent) => void
  let runtime: OpenCodeRuntime
  let setTitle: ReturnType<typeof vi.fn>
  let prompt: ReturnType<typeof vi.fn>
  let command: ReturnType<typeof vi.fn>
  let shell: ReturnType<typeof vi.fn>
  let init: ReturnType<typeof vi.fn>
  let compact: ReturnType<typeof vi.fn>
  let share: ReturnType<typeof vi.fn>
  let unshare: ReturnType<typeof vi.fn>
  let getContextUsage: ReturnType<typeof vi.fn>
  let diff: ReturnType<typeof vi.fn>
  let revert: ReturnType<typeof vi.fn>
  let unrevert: ReturnType<typeof vi.fn>
  let permissionReply: ReturnType<typeof vi.fn>
  let questionReply: ReturnType<typeof vi.fn>
  let questionReject: ReturnType<typeof vi.fn>
  let getMcpServerStatus: ReturnType<typeof vi.fn>
  let authenticateMcp: ReturnType<typeof vi.fn>
  let reconnectMcp: ReturnType<typeof vi.fn>
  let toggleMcpServer: ReturnType<typeof vi.fn>
  let reloadMcpServers: ReturnType<typeof vi.fn>
  let close: ReturnType<typeof vi.fn>

  beforeEach(() => {
    route = () => undefined
    setTitle = vi.fn(async () => undefined)
    prompt = vi.fn(async () => undefined)
    command = vi.fn(async () => undefined)
    shell = vi.fn(async () => undefined)
    init = vi.fn(async () => undefined)
    compact = vi.fn(async () => undefined)
    share = vi.fn(async () => 'https://opncd.ai/share/demo')
    unshare = vi.fn(async () => undefined)
    getContextUsage = vi.fn(async () => ({
      categories: [{ name: 'Input', tokens: 20, color: '#22c55e' }],
      totalTokens: 20,
      maxTokens: 400_000,
      percentage: 0.005,
      model: 'openai/gpt-5',
    }))
    diff = vi.fn(async () => [
      { file: 'src/app.ts', additions: 3, deletions: 1, status: 'modified' as const },
      { file: 'src/new.ts', additions: 5, deletions: 0, status: 'added' as const },
    ])
    revert = vi.fn(async () => undefined)
    unrevert = vi.fn(async () => undefined)
    permissionReply = vi.fn(async () => undefined)
    questionReply = vi.fn(async () => undefined)
    questionReject = vi.fn(async () => undefined)
    getMcpServerStatus = vi.fn(async () => [{ name: 'github', status: 'connected' as const }])
    authenticateMcp = vi.fn(async () => undefined)
    reconnectMcp = vi.fn(async () => undefined)
    toggleMcpServer = vi.fn(async () => undefined)
    reloadMcpServers = vi.fn(async () => undefined)
    close = vi.fn(async () => undefined)
    runtime = {
      sessionId: 'oc-session',
      models: [{ id: 'openai/gpt-5', name: 'GPT-5', description: '', contextWindow: 400_000 }],
      agents: [],
      commands: [{ name: 'review', description: '', argumentHint: '', isSkill: false }],
      snapshotEvents: [] as OpenCodeRuntimeEvent[],
      setTitle,
      prompt,
      command,
      shell,
      init,
      compact,
      share,
      unshare,
      getContextUsage,
      diff,
      revert,
      unrevert,
      setModel: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
      permissionReply,
      questionReply,
      questionReject,
      getMcpServerStatus,
      authenticateMcp,
      reconnectMcp,
      toggleMcpServer,
      reloadMcpServers,
      close,
    }
    setOpenCodeRuntimeFactory(async (opts: OpenCodeRuntimeOptions) => {
      route = opts.onEvent
      return runtime
    })
  })

  afterEach(() => {
    setOpenCodeRuntimeFactory(null)
  })

  it('releases an idle runtime through the shared runtime contract', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())
    expect(backend.hasActiveRuntime()).toBe(true)

    await backend.releaseRuntime('idle')

    expect(close).toHaveBeenCalledOnce()
    expect(backend.hasActiveRuntime()).toBe(false)
  })

  it('finishes a native turn and cancels its scoped HTTP transport after a lost receipt', async () => {
    let signal: AbortSignal | undefined
    runtime.prepareTurn = async (_id, delivery) => { signal = delivery?.signal }
    prompt.mockImplementation(() => new Promise<void>(() => {}))
    const backend = new OpenCodeBackend()
    try {
      await backend.start(startOptions())
      const send = backend.send({ content: 'hi', clientMessageId: 'user', assistantMessageId: 'assistant' })
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
      const native = (type: string, data: Record<string, unknown>) => route({ type: 'v2', event: { id: type, type, data: { sessionID: 'oc-session', ...data } } } as OpenCodeRuntimeEvent)
      native('session.inbox.enqueued', { inboxID: 'native-user', item: { type: 'user', payload: { metadata: { superoneClientMessageId: 'user' } } } })
      native('session.execution.started', {})
      native('session.inbox.delivered', { inboxID: 'native-user' })
      native('session.execution.succeeded', {})
      expect(await Promise.race([send.then(() => 'settled'), new Promise(resolve => setTimeout(() => resolve('still waiting for HTTP'), 200))])).toBe('settled')
      expect(signal?.aborted).toBe(true)
    } finally { await backend.close() }
  })

  it('forwards a captured OAuth proof and refuses a revoked one before calling the runtime', async () => {
    const backend = new OpenCodeBackend()
    try {
      await backend.start(startOptions())
      const guard = vi.fn()
      await backend.authenticateMcp('github', guard)
      expect(authenticateMcp).toHaveBeenCalledWith('github', guard)
      authenticateMcp.mockClear()
      await expect(backend.authenticateMcp('github', () => { throw new Error('stale lease') })).rejects.toThrow('stale lease')
      expect(authenticateMcp).not.toHaveBeenCalled()
    } finally { await backend.close() }
  })

  it('reports the runtime project agents once the runtime is ready', async () => {
    runtime = { ...runtime, agents: [{ id: 'build', name: 'Build' }, { id: 'local-docs', name: 'Local Docs' }] }
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOptions())
    expect(events).toContainEqual(expect.objectContaining({ type: 'session_agents', agents: runtime.agents }))
    await backend.close()
  })

  it('preserves a new runtime created while an old pending runtime is released', async () => {
    const oldClose = vi.fn(async () => undefined)
    const oldRuntime = { ...runtime, close: oldClose }
    const newRuntime = runtime
    let resolveOld!: (value: OpenCodeRuntime) => void
    let callCount = 0
    setOpenCodeRuntimeFactory(async (opts: OpenCodeRuntimeOptions) => {
      route = opts.onEvent
      callCount += 1
      if (callCount === 1) return new Promise<OpenCodeRuntime>((resolve) => { resolveOld = resolve })
      return newRuntime
    })
    const backend = new OpenCodeBackend()

    backend.prewarm(startOptions())
    const release = backend.releaseRuntime('idle')
    await backend.start(startOptions())
    resolveOld(oldRuntime)
    await release

    expect(oldClose).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
    expect(backend.hasActiveRuntime()).toBe(true)
  })

  it('aborts a runtime initialization that never settles on its own', async () => {
    let aborted = false
    setOpenCodeRuntimeFactory(async (opts) => new Promise<OpenCodeRuntime>((_resolve, reject) => {
      opts.signal?.addEventListener('abort', () => {
        aborted = true
        reject(new Error('aborted'))
      }, { once: true })
    }))
    const backend = new OpenCodeBackend()

    backend.prewarm(startOptions())
    await backend.releaseRuntime('idle')

    expect(aborted).toBe(true)
    expect(backend.hasActiveRuntime()).toBe(false)
  })

  it('maps assistant text, reasoning, tools and terminal metadata', async () => {
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOptions())

    const send = backend.send({ content: 'hello', model: 'openai/gpt-5', assistantMessageId: 'assistant-local' })
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())

    route({
      id: 'event-user-message',
      type: 'message.updated',
      properties: {
        sessionID: 'oc-session',
        info: {
          id: 'user-message',
          sessionID: 'oc-session',
          role: 'user',
          time: { created: 1 },
          agent: 'build',
          model: { providerID: 'openai', modelID: 'gpt-5' },
        },
      },
    } as OpenCodeRuntimeEvent)
    route({
      id: 'event-user-part',
      type: 'message.part.updated',
      properties: {
        sessionID: 'oc-session',
        part: { id: 'user-part', sessionID: 'oc-session', messageID: 'user-message', type: 'text', text: 'hello' },
        time: 1,
      },
    } as OpenCodeRuntimeEvent)
    route({
      id: 'event-assistant-message',
      type: 'message.updated',
      properties: {
        sessionID: 'oc-session',
        info: {
          id: 'assistant-message',
          sessionID: 'oc-session',
          role: 'assistant',
          time: { created: 2, completed: 8 },
          parentID: 'user-message',
          modelID: 'gpt-5',
          providerID: 'openai',
          mode: 'build',
          agent: 'build',
          path: { cwd: '/project', root: '/project' },
          cost: 0.01,
          tokens: { input: 10, output: 4, reasoning: 2, cache: { read: 3, write: 1 }, total: 20 },
          finish: 'stop',
        },
      },
    } as OpenCodeRuntimeEvent)
    route({
      id: 'event-reasoning',
      type: 'message.part.updated',
      properties: {
        sessionID: 'oc-session',
        part: {
          id: 'reasoning-part',
          sessionID: 'oc-session',
          messageID: 'assistant-message',
          type: 'reasoning',
          text: 'Think',
          time: { start: 3 },
        },
        time: 3,
      },
    } as OpenCodeRuntimeEvent)
    route({
      id: 'event-text',
      type: 'message.part.updated',
      properties: {
        sessionID: 'oc-session',
        part: {
          id: 'text-part',
          sessionID: 'oc-session',
          messageID: 'assistant-message',
          type: 'text',
          text: 'Hi',
          time: { start: 4 },
        },
        time: 4,
      },
    } as OpenCodeRuntimeEvent)
    route({
      id: 'event-text-delta',
      type: 'message.part.delta',
      properties: {
        sessionID: 'oc-session',
        messageID: 'assistant-message',
        partID: 'text-part',
        field: 'text',
        delta: ' there',
      },
    } as OpenCodeRuntimeEvent)
    const completedTool = {
      id: 'tool-part',
      sessionID: 'oc-session',
      messageID: 'assistant-message',
      type: 'tool' as const,
      callID: 'tool-call',
      tool: 'task',
      state: {
        status: 'completed' as const,
        input: { description: 'Inspect' },
        output: 'Done',
        title: 'Inspect',
        metadata: {},
        time: { start: 5, end: 6 },
      },
    }
    route({
      id: 'event-tool',
      type: 'message.part.updated',
      properties: { sessionID: 'oc-session', part: completedTool, time: 6 },
    } as OpenCodeRuntimeEvent)
    route({
      id: 'event-tool-repeat',
      type: 'message.part.updated',
      properties: { sessionID: 'oc-session', part: completedTool, time: 7 },
    } as OpenCodeRuntimeEvent)
    route({ id: 'event-idle', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await send

    const deltas = events.filter((event): event is Extract<AgentEvent, { type: 'content_delta' }> => event.type === 'content_delta')
    expect(deltas.map((event) => event.delta)).toEqual([
      { type: 'thinking', thinking: 'Think', startedAt: 3, endedAt: undefined },
      { type: 'text', text: 'Hi' },
      { type: 'text', text: ' there' },
      {
        type: 'tool_use',
        toolName: 'Agent',
        toolUseId: 'tool-call',
        input: '{"description":"Inspect"}',
        status: 'complete',
        startedAt: 5,
      },
      { type: 'tool_result', toolUseId: 'tool-call', summary: 'Done', isError: false },
      {
        type: 'tool_use',
        toolName: 'Agent',
        toolUseId: 'tool-call',
        input: '{"description":"Inspect"}',
        status: 'complete',
        startedAt: 5,
      },
    ])
    const complete = events.find((event): event is Extract<AgentEvent, { type: 'message_complete' }> => event.type === 'message_complete')
    expect(complete?.metadata).toMatchObject({
      model: 'openai/gpt-5',
      costUsd: 0.01,
      stopReason: 'stop',
      forkAnchorId: 'assistant-message',
    })
    expect(events).toContainEqual({
      type: 'checkpoint_captured',
      messageId: 'assistant-local',
      checkpointId: 'user-message',
      resumePointId: 'user-message',
    })
    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_usage',
      contextTokens: 20,
      contextWindow: 400_000,
    }))
    expect(deltas.some((event) => event.delta.type === 'text' && event.delta.text === 'hello')).toBe(false)
    await backend.close()
  })

  it('restores todo and pending interaction snapshots on session resume', async () => {
    runtime.snapshotEvents = [
      {
        id: 'snapshot-todos',
        type: 'todo.updated',
        properties: { sessionID: 'oc-session', todos: [{ content: 'Resume work', status: 'in_progress', priority: 'high' }] },
      },
      {
        id: 'snapshot-permission',
        type: 'permission.v2.asked',
        properties: {
          id: 'permission-snapshot',
          sessionID: 'oc-session',
          action: 'bash',
          resources: ['git status'],
          save: ['git *'],
        },
      },
      {
        id: 'snapshot-question',
        type: 'question.v2.asked',
        properties: {
          id: 'question-snapshot',
          sessionID: 'oc-session',
          questions: [{ question: 'Continue?', header: 'Continue', options: [], multiple: false }],
        },
      },
    ] as OpenCodeRuntimeEvent[]
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOptions({ providerSessionId: 'oc-session' }))

    expect(events).toContainEqual({
      type: 'todos_updated',
      todos: [{ id: '1', subject: 'Resume work', description: '', status: 'in_progress' }],
    })
    expect(events).toContainEqual(expect.objectContaining({
      type: 'permission_request',
      request: expect.objectContaining({ requestId: 'permission-snapshot', toolName: 'bash' }),
    }))
    expect(events).toContainEqual(expect.objectContaining({
      type: 'ask_user_question',
      request: expect.objectContaining({ requestId: 'question-snapshot' }),
    }))
    expect(backend.getPendingInteractions()).toHaveLength(2)
    await backend.close()
  })

  it('signals input delivery only once the prompt goes to OpenCode', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())
    await backend.releaseRuntime('idle')
    setOpenCodeRuntimeFactory(async () => { throw new Error('environment is not connected') })
    const unsent = { onInputAccepted: vi.fn() }
    await backend.send({ content: 'hello' }, unsent)
    expect(unsent.onInputAccepted).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()

    setOpenCodeRuntimeFactory(async (opts: OpenCodeRuntimeOptions) => {
      route = opts.onEvent
      return runtime
    })
    // The request went out; only its answer was lost.
    prompt.mockRejectedValueOnce(new Error('socket hang up'))
    const sent = { onInputAccepted: vi.fn() }
    await backend.send({ content: 'hello' }, sent)
    expect(sent.onInputAccepted).toHaveBeenCalledOnce()
    expect(prompt).toHaveBeenCalledOnce()
    await backend.close()
  })

  it('initializes project instructions through the native session endpoint', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())

    const send = backend.send({ content: '/init', model: 'openai/gpt-5' })
    await vi.waitFor(() => expect(init).toHaveBeenCalledWith('openai/gpt-5'))
    route({ id: 'idle-init', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await send
    expect(prompt).not.toHaveBeenCalled()
    expect(command).not.toHaveBeenCalled()
    await backend.close()
  })

  it('answers a terminal_tabs permission from the host gate using the tool part input', async () => {
    mockGateTerminalTabsCall.mockReset()
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOptions())
    const send = backend.send({ content: 'start dev', model: 'openai/gpt-5', assistantMessageId: 'assistant-local' })
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    // OpenCode publishes the running tool part (with input) before it asks.
    route({
      id: 'event-terminal-tool',
      type: 'message.part.updated',
      properties: {
        sessionID: 'oc-session',
        part: {
          id: 'terminal-part',
          sessionID: 'oc-session',
          messageID: 'assistant-message',
          type: 'tool',
          callID: 'terminal-call',
          tool: 'superone_terminal_tabs',
          state: { status: 'running', input: { action: 'run', command: 'bun run dev' }, time: { start: 5 } },
        },
        time: 5,
      },
    } as OpenCodeRuntimeEvent)

    mockGateTerminalTabsCall.mockResolvedValueOnce({ status: 'allowed' })
    route({
      id: 'permission-terminal',
      type: 'permission.asked',
      properties: {
        id: 'permission-t1',
        sessionID: 'oc-session',
        permission: 'superone_terminal_tabs',
        patterns: ['*'],
        metadata: {},
        always: ['*'],
        tool: { callID: 'terminal-call', messageID: 'assistant-message' },
      },
    } as OpenCodeRuntimeEvent)
    expect(mockGateTerminalTabsCall).toHaveBeenCalledWith('superone-session', { action: 'run', command: 'bun run dev' }, { signal: expect.any(AbortSignal) })
    await vi.waitFor(() => expect(permissionReply).toHaveBeenCalledWith('permission-t1', 'once'))
    // Allow-once only, and no generic permission_request for the tool name.
    expect(backend.getPendingInteractions()).toHaveLength(0)
    expect(events.some((e) => e.type === 'permission_request')).toBe(false)

    mockGateTerminalTabsCall.mockResolvedValueOnce({ status: 'rejected', reason: 'no' })
    route({
      id: 'permission-terminal-2',
      type: 'permission.v2.asked',
      properties: {
        id: 'permission-t2',
        sessionID: 'oc-session',
        action: 'superone_terminal_tabs',
        resources: ['*'],
        metadata: {},
        save: ['*'],
        source: { callID: 'terminal-call', messageID: 'assistant-message' },
      },
    } as OpenCodeRuntimeEvent)
    await vi.waitFor(() => expect(permissionReply).toHaveBeenCalledWith('permission-t2', 'reject'))

    route({
      type: 'message.part.updated',
      properties: {
        part: {
          id: 'part-auto', sessionID: 'oc-session', messageID: 'assistant-message', type: 'tool',
          callID: 'auto-call', tool: 'superone_automation_apply',
          state: { status: 'running', input: { action: 'update', id: 'a1', enabled: false }, time: { start: 1 } },
        },
      },
    } as OpenCodeRuntimeEvent)
    mockGateAutomationCall.mockReset()
    mockGateAutomationCall.mockResolvedValueOnce({ status: 'allowed' })
    route({
      id: 'permission-auto-1',
      type: 'permission.asked',
      properties: {
        id: 'permission-a1',
        sessionID: 'oc-session',
        permission: 'superone_automation_apply',
        patterns: ['*'],
        metadata: {},
        always: ['*'],
        tool: { callID: 'auto-call', messageID: 'assistant-message' },
      },
    } as OpenCodeRuntimeEvent)
    expect(mockGateAutomationCall).toHaveBeenCalledWith(
      'superone-session',
      'mcp__superone__automation_apply',
      { action: 'update', id: 'a1', enabled: false },
      { signal: expect.any(AbortSignal) },
    )
    await vi.waitFor(() => expect(permissionReply).toHaveBeenCalledWith('permission-a1', 'once'))

    await backend.interrupt()
    await send
    await backend.close()
  })

  it.each(['interrupt', 'close'] as const)('aborts terminal approvals on %s and ignores a late answer', async (action) => {
    let resolveGate!: (value: { status: string }) => void
    let signal: AbortSignal | undefined
    mockGateTerminalTabsCall.mockReset()
    mockGateTerminalTabsCall.mockImplementation((_session, _input, opts) => {
      signal = opts.signal
      return new Promise((resolve) => { resolveGate = resolve })
    })
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())
    const send = backend.send({ content: 'run', assistantMessageId: 'old-turn' })
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    route({ type: 'message.part.updated', properties: { sessionID: 'oc-session', part: {
      id: 'terminal-part', sessionID: 'oc-session', messageID: 'assistant-message', type: 'tool',
      callID: 'terminal-call', tool: 'superone_terminal_tabs',
      state: { status: 'running', input: { action: 'run', command: 'bun run dev' }, time: { start: 5 } },
    } } } as OpenCodeRuntimeEvent)
    route({ type: 'permission.asked', properties: {
      id: 'old-approval', sessionID: 'oc-session', permission: 'superone_terminal_tabs',
      patterns: ['*'], metadata: {}, always: ['*'],
      tool: { callID: 'terminal-call', messageID: 'assistant-message' },
    } } as OpenCodeRuntimeEvent)
    expect(signal?.aborted).toBe(false)
    await backend[action]()
    await send
    expect(signal?.aborted).toBe(true)
    resolveGate({ status: 'allowed' })
    await Promise.resolve()
    await Promise.resolve()
    expect(permissionReply).not.toHaveBeenCalled()
    await backend.close()
  })

  it('routes permissions, questions and live permission mode changes', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())

    route({
      id: 'permission-event',
      type: 'permission.asked',
      properties: {
        id: 'permission-1',
        sessionID: 'oc-session',
        permission: 'bash',
        patterns: ['git status'],
        metadata: { command: 'git status' },
        always: ['git *'],
      },
    } as OpenCodeRuntimeEvent)
    expect(backend.getPendingInteractions()).toHaveLength(1)
    expect(backend.respondToPermission('permission-1', true, true)).toBe(true)
    expect(permissionReply).toHaveBeenCalledWith('permission-1', 'always')

    route({
      id: 'question-event',
      type: 'question.asked',
      properties: {
        id: 'question-1',
        sessionID: 'oc-session',
        questions: [
          { question: 'Pick values', header: 'Values', options: [], multiple: true },
          { question: 'Name it', header: 'Name', options: [], multiple: false },
        ],
      },
    } as OpenCodeRuntimeEvent)
    backend.respondToQuestion('question-1', { 'Pick values': 'A, B', 'Name it': 'One, Two' })
    expect(questionReply).toHaveBeenCalledWith('question-1', [['A', 'B'], ['One, Two']])

    await backend.close()
    expect(questionReject).not.toHaveBeenCalled()
  })

  it('retires a legacy Plan mode once and reports the agent only when it differs from the request', async () => {
    runtime = { ...runtime, agent: 'plan' }
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    const applied = vi.fn()
    backend.onPermissionModeApplied(applied)
    await backend.start(startOptions({ permissionMode: 'plan' }))

    const seeded = backend.send({ content: 'plan it', assistantMessageId: 'asst-1' })
    await vi.waitFor(() => expect(applied).toHaveBeenCalledWith('default'))
    route({ id: 'idle-1', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await seeded
    expect(events).toContainEqual({ type: 'agent_setting_change', patch: { openCodeAgentId: 'plan' } })

    events.length = 0
    const explicit = backend.send({ content: 'again', agent: 'plan', assistantMessageId: 'asst-2' })
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    route({ id: 'idle-2', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await explicit
    expect(applied).toHaveBeenCalledOnce()
    expect(events.some((event) => event.type === 'agent_setting_change')).toBe(false)
    await backend.close()
  })

  it('runs omitted host sends with the agent saved through the settings API', async () => {
    const session = new Session({
      id: 'session', projectPath: '/project', cwd: '/project', providerId: 'opencode-base', harnessId: 'opencode',
      providerConfig: {}, backend: new OpenCodeBackend(),
    })
    await applyDesktopSessionSettings(session, parseSessionSettings({ agent: 'plan' }))

    // The first send starts the runtime; the second reaches it warm.
    for (const [index, content] of ['First turn', 'Warm turn'].entries()) {
      const sending = session.send({ content })
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(index + 1))
      route({ id: `idle-${index}`, type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
      await sending
    }

    // runtime.prompt(content, model, effort, images, agent)
    expect(prompt.mock.calls.map((call) => call[4])).toEqual(['plan', 'plan'])
    await session.dispose()
  })

  it('routes MCP status and lifecycle calls through the runtime', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())

    expect(await backend.getMcpServerStatus()).toEqual([{ name: 'github', status: 'connected' }])
    await backend.authenticateMcp('github')
    await backend.reconnectMcp('github')
    await backend.toggleMcpServer('github', false)
    await backend.reloadMcpServers()
    expect(authenticateMcp).toHaveBeenCalledWith('github', undefined)
    expect(reconnectMcp).toHaveBeenCalledWith('github')
    expect(toggleMcpServer).toHaveBeenCalledWith('github', false)
    expect(reloadMcpServers).toHaveBeenCalledOnce()
    await backend.close()
  })

  it('syncs title changes only through an active runtime', async () => {
    const backend = new OpenCodeBackend()
    await backend.setTitle('Before start')
    expect(setTitle).not.toHaveBeenCalled()

    await backend.start(startOptions())
    await backend.setTitle('Renamed session')
    expect(setTitle).toHaveBeenCalledWith('Renamed session')
    await backend.close()
  })

  it('injectTaskNotification queues while busy and flushes after the turn ends', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())

    const first = backend.send({ content: 'first', model: 'openai/gpt-5', assistantMessageId: 'asst-1' })
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1))

    await backend.injectTaskNotification('wake once')
    await backend.injectTaskNotification('wake once')
    expect(prompt).toHaveBeenCalledTimes(1)

    route({ id: 'idle-1', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await first
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    // The wake omits a model; it runs on the one the previous turn selected.
    expect(prompt).toHaveBeenLastCalledWith('wake once', 'openai/gpt-5', undefined, undefined, undefined)

    route({ id: 'idle-2', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await vi.waitFor(() => expect(backend.hasActiveRuntime()).toBe(true))
    await backend.close()
  })

  it('injectTaskNotification returns unhandled when idle so Session.send owns the turn', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())

    const handled = await backend.injectTaskNotification('idle wake')
    expect(handled).toBe('unhandled')
    expect(prompt).not.toHaveBeenCalled()
    await backend.close()
  })

  it('dispatches known slash commands through the SDK and keeps unknown commands as prompts', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())

    const commandSend = backend.send({ content: '/review working tree', model: 'openai/gpt-5' })
    await vi.waitFor(() => expect(command).toHaveBeenCalledWith('review', 'working tree', 'openai/gpt-5', undefined, undefined, undefined))
    route({ id: 'idle-command', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await commandSend

    const promptSend = backend.send({ content: '/unknown keep this literal', model: 'openai/gpt-5' })
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledWith('/unknown keep this literal', 'openai/gpt-5', undefined, undefined, undefined))
    route({ id: 'idle-prompt', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await promptSend
    await backend.close()
  })

  it('routes native shell mode through the runtime and completes on idle', async () => {
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOptions())

    const send = backend.send({
      content: '!git status',
      model: 'openai/gpt-5',
      agent: 'build',
      assistantMessageId: 'shell-message',
    })
    await vi.waitFor(() => expect(shell).toHaveBeenCalledWith('git status', 'openai/gpt-5', 'build'))
    route({
      id: 'event-shell-idle',
      type: 'session.idle',
      properties: { sessionID: 'oc-session' },
    })
    await send

    expect(prompt).not.toHaveBeenCalled()
    expect(events).toContainEqual({ type: 'message_complete', messageId: 'shell-message' })
    await backend.close()
  })

  it('completes local share commands without waiting for a model idle event', async () => {
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOptions())

    await expect(backend.send({ content: '/share', assistantMessageId: 'share-message' })).resolves.toBeUndefined()

    expect(share).toHaveBeenCalledOnce()
    expect(events).toContainEqual({
      type: 'slash_command_output',
      messageId: 'share-message',
      content: '[Open shared session](https://opncd.ai/share/demo)\n\nThis link is public.',
    })
    expect(events).toContainEqual({ type: 'message_complete', messageId: 'share-message' })
    await backend.close()
  })

  it('maps retry and todo status without completing the active turn', async () => {
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOptions())

    const send = backend.send({ content: 'work' })
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    route({
      id: 'retry',
      type: 'session.status',
      properties: {
        sessionID: 'oc-session',
        status: { type: 'retry', attempt: 2, message: 'rate limited', next: Date.now() + 1000 },
      },
    } as OpenCodeRuntimeEvent)
    route({
      id: 'todos',
      type: 'todo.updated',
      properties: {
        sessionID: 'oc-session',
        todos: [
          { content: 'Inspect', status: 'in_progress', priority: 'high' },
          { content: 'Old task', status: 'cancelled', priority: 'low' },
        ],
      },
    } as OpenCodeRuntimeEvent)

    expect(events.some((event) => event.type === 'message_complete')).toBe(false)
    expect(events).toContainEqual(expect.objectContaining({ type: 'api_retry', attempt: 2, message: 'rate limited' }))
    expect(events).toContainEqual({
      type: 'todos_updated',
      todos: [
        { id: '1', subject: 'Inspect', description: '', status: 'in_progress' },
        { id: '2', subject: 'Old task', description: '', status: 'completed' },
      ],
    })

    route({ id: 'idle', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await send
    await backend.close()
  })

  it('compacts through summarize and emits the existing compact UI events', async () => {
    const backend = new OpenCodeBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOptions())

    const send = backend.send({ content: '/compact', model: 'openai/gpt-5', assistantMessageId: 'compact-message' })
    await vi.waitFor(() => expect(compact).toHaveBeenCalledWith('openai/gpt-5'))
    route({ id: 'compacted', type: 'session.compacted', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    route({ id: 'idle', type: 'session.idle', properties: { sessionID: 'oc-session' } } as OpenCodeRuntimeEvent)
    await send

    expect(events).toContainEqual({ type: 'status_indicator', indicator: 'compacting' })
    expect(events).toContainEqual({ type: 'slash_command_output', messageId: 'compact-message', content: '' })
    expect(events).toContainEqual(expect.objectContaining({
      type: 'compact_boundary', trigger: 'manual', preTokens: 20,
    }))
    expect(events).toContainEqual({ type: 'status_indicator', indicator: null, compactResult: 'success' })
    await backend.close()
  })

  it('previews and reverts files using the provider user message checkpoint', async () => {
    const backend = new OpenCodeBackend()
    await backend.start(startOptions())

    expect(await backend.rewindFiles('user-message', { dryRun: true })).toEqual({
      canRewind: true,
      supportsCodeOnly: false,
      filesChanged: ['src/app.ts', 'src/new.ts'],
      insertions: 8,
      deletions: 1,
    })
    expect(revert).not.toHaveBeenCalled()

    expect(await backend.rewindFiles('user-message')).toEqual(expect.objectContaining({ canRewind: true }))
    expect(revert).toHaveBeenCalledWith('user-message')
    await backend.close()
  })

  // Regression: the terminal event is emitted after `runtime.cancel()`, so a
  // provider that stops answering used to strand Stop — the IPC never resolved
  // and the session never left `streaming`.
  it('still settles the turn when runtime.cancel() never answers', async () => {
    vi.useFakeTimers()
    try {
      runtime.cancel = vi.fn(() => new Promise<void>(() => {}))
      const backend = new OpenCodeBackend()
      const events: AgentEvent[] = []
      backend.onEvent((event) => events.push(event))
      await backend.start(startOptions())

      void backend.send({ content: 'hello', assistantMessageId: 'assistant-local' })
      await vi.advanceTimersByTimeAsync(0)

      const interrupted = backend.interrupt()
      await vi.advanceTimersByTimeAsync(30_000)

      await expect(interrupted).resolves.toBeUndefined()
      expect(events.some((e) => e.type === 'message_interrupted' && e.messageId === 'assistant-local')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
