import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'

vi.mock('../../logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}))

// acp-runtime reaches resolve-cli (for the MCP bridge node runtime), which imports electron.
vi.mock('../../agent/resolve-cli', () => ({
  getNodeRuntime: () => ({ executable: '/fake/node', env: {} }),
}))

const { recordGrokFromUsageMock } = vi.hoisted(() => ({
  recordGrokFromUsageMock: vi.fn(),
}))
vi.mock('../../usage-stats-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../usage-stats-service')>()
  return {
    ...actual,
    recordGrokFromUsage: recordGrokFromUsageMock,
  }
})

const mockTerminalGate = vi.fn()
vi.mock('../../mcp/terminal-tabs-harness-gate', () => ({
  isTerminalTabsTool: (name: string) => name === 'mcp__superone__terminal_tabs',
  gateTerminalTabsCall: (...args: unknown[]) => mockTerminalGate(...args),
}))
const mockAutomationGate = vi.fn()
vi.mock('../../mcp/automation-harness-gate', () => ({
  isAutomationTool: (name: string) =>
    name === 'mcp__superone__automation_apply' || name === 'mcp__superone__automation_delete',
  gateAutomationCall: (...args: unknown[]) => mockAutomationGate(...args),
}))

vi.mock('@superone/acp/antigravity-account-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@superone/acp/antigravity-account-store')>()),
  antigravityAccountStore: () => ({ get: (id?: string | null) => ({ id: id ?? 'cli' }) }),
}))
import { AcpBackend, setAcpRuntimeFactory } from './acp-backend'
import type { DesktopAcpRuntimeOptions } from '../../acp/desktop-acp-runtime'
import { acpStartOpts as startOpts, mockAcpRuntime as mockRuntime } from '../../../test/fixtures/acp-backend-fixtures'
import * as acpMcp from '@superone/acp/acp-mcp'

describe('AcpBackend', () => {
  beforeEach(() => {
    recordGrokFromUsageMock.mockClear()
    setAcpRuntimeFactory(async () => mockRuntime())
  })

  afterEach(() => {
    setAcpRuntimeFactory(null)
  })

  it.each(['interrupt', 'close'] as const)('cancels terminal approvals on %s', async (action) => {
    let captured: DesktopAcpRuntimeOptions | undefined
    let signal: AbortSignal | undefined
    mockTerminalGate.mockImplementationOnce((_session, _input, options) => {
      signal = options.signal
      return new Promise((resolve) => signal!.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true }))
    })
    setAcpRuntimeFactory(async (opts) => { captured = opts; return mockRuntime() })
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const approval = captured!.permission.request({
      sessionId: 'acp-sess-1',
      toolCall: { toolCallId: 'terminal-call', title: 'mcp__superone__terminal_tabs', rawInput: { action: 'run', command: 'bun run dev' } },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    })
    expect(signal?.aborted).toBe(false)
    await backend[action]()
    expect(signal?.aborted).toBe(true)
    expect(await approval).toEqual({ outcome: { outcome: 'cancelled' } })
    await backend.close()
  })

  it('routes automation_apply through the host automation gate', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    mockAutomationGate.mockReset()
    mockAutomationGate.mockResolvedValueOnce({ status: 'allowed' })
    setAcpRuntimeFactory(async (opts) => { captured = opts; return mockRuntime() })
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const approval = await captured!.permission.request({
      sessionId: 'acp-sess-1',
      toolCall: { toolCallId: 'auto-call', title: 'mcp__superone__automation_apply', rawInput: { action: 'update', id: 'a1', enabled: false } },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    })
    expect(mockAutomationGate).toHaveBeenCalledWith(
      'sess-1',
      'mcp__superone__automation_apply',
      { action: 'update', id: 'a1', enabled: false },
      { signal: expect.any(AbortSignal) },
    )
    expect(approval).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    await backend.close()
  })

  it('starts and reports kind acp', async () => {
    const backend = new AcpBackend()
    expect(backend.kind).toBe('acp-grok')
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.close()
  })

  it('passes startOpts.effort as session/new reasoningEffort', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime()
    })
    const backend = new AcpBackend()
    await backend.start({ ...startOpts({ agentId: 'grok-build' }), effort: 'xhigh' })
    expect(captured?.reasoningEffort).toBe('xhigh')
    expect(captured?.consentNotice).toBeDefined()
    expect(captured?.mcpElicit).toBeDefined()
    expect(captured?.scheduledTaskInject).toBeDefined()
    await backend.close()
  })

  it('stamps setSessionMode effort even when picked before runtime exists', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime()
    })
    const backend = new AcpBackend()
    await backend.setSessionMode('low')
    await backend.start({ ...startOpts({ agentId: 'grok-build' }), effort: 'ask' })
    expect(captured?.reasoningEffort).toBe('low')
    await backend.close()
  })

  it('keeps contextWindows when configOptions have no window list', async () => {
    setAcpRuntimeFactory(async () => mockRuntime({
      getConfigOptions: () => [{
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'grok-4.6',
        options: [{ value: 'grok-4.6', name: 'Grok 4.6' }],
      }],
      getModelConfig: () => ({
        configId: null,
        selectedModelId: 'grok-4.6',
        models: [{
          id: 'grok-4.6',
          name: 'Grok 4.6',
          description: '',
          contextWindows: [128_000, 256_000],
        }],
      }),
    }))
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const ready = events.filter((e): e is Extract<AgentEvent, { type: 'acp_models' }> =>
      e.type === 'acp_models' && e.status === 'ready' && e.models.length > 0)
    expect(ready.at(-1)?.models[0]?.contextWindows).toEqual([128_000, 256_000])
    await backend.close()
  })

  it('ignores OpenCode mode ids as session/new reasoningEffort', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime()
    })
    const backend = new AcpBackend()
    await backend.start({ ...startOpts({ agentId: 'opencode' }), effort: 'ask' })
    expect(captured?.reasoningEffort).toBeUndefined()
    await backend.close()
  })

  it('parks a consent notice as ask_user_question and resolves accept', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime()
    })
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const pending = captured?.consentNotice?.request({
      id: 'tos',
      version: 2,
      title: 'Terms',
      body: 'Please accept.',
      acceptLabel: 'I agree',
    })
    const question = events.find((e): e is Extract<AgentEvent, { type: 'ask_user_question' }> =>
      e.type === 'ask_user_question')
    expect(question?.request.requestId).toBe('acp_consent_tos_2')
    expect(question?.request.questions[0]?.options[0]?.label).toBe('I agree')
    backend.respondToQuestion('acp_consent_tos_2', { 'Terms\n\nPlease accept.': 'I agree' })
    await expect(pending).resolves.toBe(true)
    await backend.close()
  })

  it('records Grok turn usage with the selected model', async () => {
    setAcpRuntimeFactory(async () => mockRuntime({
      getConfigOptions: () => [],
      getModelConfig: () => ({
        configId: null,
        selectedModelId: 'grok-4.5',
        models: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
      }),
      prompt: async (_text, messageId, onEvent) => {
        onEvent({ type: 'agent_setting_change', selectedModel: 'grok-4.6' })
        onEvent({
          type: 'message_usage',
          messageId,
          inputTokens: 800,
          outputTokens: 300,
          cacheReadTokens: 400,
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))

    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: 'hello', assistantMessageId: 'a1' })

    expect(recordGrokFromUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({ inputTokens: 800, outputTokens: 300, cacheReadTokens: 400 }),
      'grok-4.6',
      expect.any(Date),
    )
    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_usage',
      messageId: 'a1',
      model: 'grok-4.6',
    }))
    await backend.close()
  })

  it('records only deltas across cumulative mid-turn Grok message_usage events', async () => {
    setAcpRuntimeFactory(async () => mockRuntime({
      getConfigOptions: () => [],
      getModelConfig: () => ({
        configId: null,
        selectedModelId: 'grok-4.5',
        models: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
      }),
      prompt: async (_text, messageId, onEvent) => {
        // Provisional response_started-style cumulative snapshot
        onEvent({
          type: 'message_usage',
          messageId,
          inputTokens: 1000,
          outputTokens: 0,
          cacheReadTokens: 200,
        })
        // First response_completed (same totals + output)
        onEvent({
          type: 'message_usage',
          messageId,
          inputTokens: 1000,
          outputTokens: 150,
          cacheReadTokens: 200,
        })
        // Second response_completed (running cumulative)
        onEvent({
          type: 'message_usage',
          messageId,
          inputTokens: 1800,
          outputTokens: 200,
          cacheReadTokens: 300,
        })
        // Authoritative turn_completed (same absolute totals)
        onEvent({
          type: 'message_usage',
          messageId,
          inputTokens: 1800,
          outputTokens: 200,
          cacheReadTokens: 300,
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: 'hello', assistantMessageId: 'a1' })

    expect(recordGrokFromUsageMock.mock.calls.map((c) => c[0])).toEqual([
      { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 200 },
      { inputTokens: 0, outputTokens: 150, cacheReadTokens: 0 },
      { inputTokens: 800, outputTokens: 50, cacheReadTokens: 100 },
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    ])
    await backend.close()
  })

  it('records Grok workflow tokens only after the spawning prompt returns', async () => {
    let phase: 'first' | 'second' = 'first'
    let sessionEvent: DesktopAcpRuntimeOptions['onSessionEvent'] | undefined
    setAcpRuntimeFactory(async (opts) => {
      sessionEvent = opts.onSessionEvent
      return mockRuntime({
        getConfigOptions: () => [],
        prompt: async (_text, messageId, onEvent) => {
          if (phase === 'first') {
            onEvent({
              type: 'task_started',
              taskId: 'wf_1',
              description: 'parity',
              taskType: 'workflow',
            })
            onEvent({
              type: 'task_progress',
              taskId: 'wf_1',
              description: 'parity',
              usage: { totalTokens: 1000, toolUses: 1, durationMs: 10 },
            })
            onEvent({
              type: 'message_usage',
              messageId,
              inputTokens: 100,
              outputTokens: 40,
            })
            onEvent({ type: 'message_complete', messageId })
            onEvent({ type: 'status_change', status: 'idle' })
            return
          }
          // A later prompt must not swallow session-only workflow growth.
          onEvent({
            type: 'task_progress',
            taskId: 'wf_1',
            description: 'parity',
            usage: { totalTokens: 4000, toolUses: 3, durationMs: 30 },
          })
          onEvent({
            type: 'message_usage',
            messageId,
            inputTokens: 20,
            outputTokens: 8,
          })
          onEvent({ type: 'message_complete', messageId })
          onEvent({ type: 'status_change', status: 'idle' })
        },
      })
    })
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: 'run workflow', assistantMessageId: 'a1' })

    expect(recordGrokFromUsageMock.mock.calls.map((c) => c[0])).toEqual([
      { inputTokens: 100, outputTokens: 40, cacheReadTokens: 0 },
    ])

    sessionEvent?.({
      type: 'task_progress',
      taskId: 'wf_1',
      description: 'parity',
      usage: { totalTokens: 1000, toolUses: 1, durationMs: 10 },
    })
    sessionEvent?.({
      type: 'task_progress',
      taskId: 'wf_1',
      description: 'parity',
      usage: { totalTokens: 2500, toolUses: 2, durationMs: 20 },
    })
    sessionEvent?.({
      type: 'task_progress',
      taskId: 'wf_1',
      description: 'parity',
      usage: { totalTokens: 2500, toolUses: 2, durationMs: 20 },
    })
    sessionEvent?.({
      type: 'task_started',
      taskId: 'sub_1',
      description: 'child',
      taskType: 'subagent',
    })
    sessionEvent?.({
      type: 'task_progress',
      taskId: 'sub_1',
      description: 'child',
      usage: { totalTokens: 9999, toolUses: 1, durationMs: 1 },
    })

    expect(recordGrokFromUsageMock.mock.calls.map((c) => c[0])).toEqual([
      { inputTokens: 100, outputTokens: 40, cacheReadTokens: 0 },
      { inputTokens: 0, outputTokens: 1500, cacheReadTokens: 0 },
    ])

    phase = 'second'
    await backend.send({ content: 'continue', assistantMessageId: 'a2' })
    sessionEvent?.({
      type: 'task_notification',
      taskId: 'wf_1',
      taskStatus: 'completed',
      outputFile: '',
      summary: 'done',
      usage: { totalTokens: 4000, toolUses: 4, durationMs: 40 },
    })
    sessionEvent?.({
      type: 'task_notification',
      taskId: 'wf_1',
      taskStatus: 'completed',
      outputFile: '',
      summary: 'done',
      usage: { totalTokens: 4500, toolUses: 5, durationMs: 50 },
    })

    expect(recordGrokFromUsageMock.mock.calls.map((c) => c[0])).toEqual([
      { inputTokens: 100, outputTokens: 40, cacheReadTokens: 0 },
      { inputTokens: 0, outputTokens: 1500, cacheReadTokens: 0 },
      { inputTokens: 0, outputTokens: 1500, cacheReadTokens: 0 },
      { inputTokens: 20, outputTokens: 8, cacheReadTokens: 0 },
      { inputTokens: 0, outputTokens: 500, cacheReadTokens: 0 },
    ])
    expect(recordGrokFromUsageMock.mock.calls.every((c) => c[1] === 'm1')).toBe(true)
    await backend.close()
  })

  it('does not record workflow token totals for a non-Grok ACP agent', async () => {
    let sessionEvent: DesktopAcpRuntimeOptions['onSessionEvent'] | undefined
    setAcpRuntimeFactory(async (opts) => {
      sessionEvent = opts.onSessionEvent
      return mockRuntime({
        prompt: async (_text, messageId, onEvent) => {
          onEvent({
            type: 'task_started',
            taskId: 'wf_1',
            description: 'parity',
            taskType: 'workflow',
          })
          onEvent({ type: 'message_complete', messageId })
          onEvent({ type: 'status_change', status: 'idle' })
        },
      })
    })
    const backend = new AcpBackend('acp-antigravity')
    await backend.start(startOpts({ agentId: 'antigravity' }))
    await backend.send({ content: 'run', assistantMessageId: 'a1' })
    sessionEvent?.({
      type: 'task_progress',
      taskId: 'wf_1',
      description: 'parity',
      usage: { totalTokens: 800, toolUses: 1, durationMs: 5 },
    })
    expect(recordGrokFromUsageMock).not.toHaveBeenCalled()
    await backend.close()
  })

  it('reports the Antigravity account its live runtime signed in with', async () => {
    setAcpRuntimeFactory(async () => mockRuntime())
    const pinned = new AcpBackend('acp-antigravity')
    await pinned.start(startOpts({ agentId: 'antigravity', accountId: 'acct-b' }))
    await vi.waitFor(() => expect(pinned.hasActiveRuntime()).toBe(true))
    expect(pinned.runtimeAccountId()).toBe('acct-b')
    await pinned.releaseRuntime('idle')
    expect(pinned.runtimeAccountId()).toBeNull()

    const followsDefault = new AcpBackend('acp-antigravity')
    await followsDefault.start(startOpts({ agentId: 'antigravity' }))
    await vi.waitFor(() => expect(followsDefault.hasActiveRuntime()).toBe(true))
    expect(followsDefault.runtimeAccountId()).toBe('cli')

    const grok = new AcpBackend()
    await grok.start(startOpts({ agentId: 'grok-build' }))
    await vi.waitFor(() => expect(grok.hasActiveRuntime()).toBe(true))
    expect(grok.runtimeAccountId()).toBeNull()
    await Promise.all([followsDefault.close(), grok.close()])
  })

  it('releases an idle runtime through the shared runtime contract', async () => {
    const close = vi.fn(async () => {})
    setAcpRuntimeFactory(async () => mockRuntime({ close }))
    const backend = new AcpBackend()

    await backend.start(startOpts({ agentId: 'grok-build' }))
    await vi.waitFor(() => expect(backend.hasActiveRuntime()).toBe(true))
    await backend.releaseRuntime('idle')

    expect(close).toHaveBeenCalledOnce()
    expect(backend.hasActiveRuntime()).toBe(false)
  })

  it('does not idle-release while a Grok workflow is live', async () => {
    const close = vi.fn(async () => {})
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime({ close })
    })
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await vi.waitFor(() => expect(captured?.onSessionEvent).toBeDefined())

    captured!.onSessionEvent!({
      type: 'task_started',
      taskId: 'wf_1',
      description: 'parity',
      taskType: 'workflow',
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(true)
    await backend.releaseRuntime('idle')
    expect(close).not.toHaveBeenCalled()
    expect(backend.hasActiveRuntime()).toBe(true)

    captured!.onSessionEvent!({
      type: 'task_notification',
      taskId: 'wf_1',
      taskStatus: 'completed',
      outputFile: '',
      summary: 'done',
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(false)
    await backend.releaseRuntime('idle')
    expect(close).toHaveBeenCalledOnce()
    expect(backend.hasActiveRuntime()).toBe(false)
  })

  it('keeps the session background while a Grok monitor is live', async () => {
    const events: AgentEvent[] = []
    let sessionEvent: DesktopAcpRuntimeOptions['onSessionEvent']
    setAcpRuntimeFactory(async (opts) => {
      sessionEvent = opts.onSessionEvent
      return mockRuntime({
        prompt: async (_text, messageId, onEvent) => {
          onEvent({
            type: 'task_started',
            taskId: 'mon-1',
            description: 'watch the build',
            taskType: 'monitor',
          })
          expect(events.some((event) => event.type === 'status_change' && event.status === 'background')).toBe(false)
          onEvent({ type: 'message_complete', messageId })
          onEvent({ type: 'status_change', status: 'idle' })
        },
      })
    })
    const backend = new AcpBackend()
    backend.onEvent((event) => events.push(event))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: 'watch', assistantMessageId: 'a1' })

    expect(events.filter((event) => event.type === 'status_change').at(-1)).toEqual({
      type: 'status_change',
      status: 'background',
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(true)

    sessionEvent?.({
      type: 'task_notification',
      taskId: 'mon-1',
      taskStatus: 'completed',
      outputFile: '',
      summary: 'exit 0',
    })
    expect(events.filter((event) => event.type === 'status_change').at(-1)).toEqual({
      type: 'status_change',
      status: 'idle',
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(false)
    await backend.close()
  })

  it('keeps the session background while a bash background task is live', async () => {
    const events: AgentEvent[] = []
    let sessionEvent: DesktopAcpRuntimeOptions['onSessionEvent']
    setAcpRuntimeFactory(async (opts) => {
      sessionEvent = opts.onSessionEvent
      return mockRuntime({
        prompt: async (_text, messageId, onEvent) => {
          onEvent({
            type: 'task_started',
            taskId: 'bash-1',
            description: 'sleep',
            taskType: 'bash',
          })
          onEvent({ type: 'message_complete', messageId })
          onEvent({ type: 'status_change', status: 'idle' })
        },
      })
    })
    const backend = new AcpBackend()
    backend.onEvent((event) => events.push(event))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: 'sleep', assistantMessageId: 'a1' })

    expect(events.filter((event) => event.type === 'status_change').at(-1)).toEqual({
      type: 'status_change',
      status: 'background',
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(true)

    sessionEvent?.({
      type: 'task_notification',
      taskId: 'bash-1',
      taskStatus: 'completed',
      outputFile: '',
      summary: 'exit 0',
    })
    expect(events.filter((event) => event.type === 'status_change').at(-1)).toEqual({
      type: 'status_change',
      status: 'idle',
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(false)
    await backend.close()
  })

  it('marks the session background when a monitor starts after the turn is idle', async () => {
    const events: AgentEvent[] = []
    let sessionEvent: DesktopAcpRuntimeOptions['onSessionEvent']
    setAcpRuntimeFactory(async (opts) => {
      sessionEvent = opts.onSessionEvent
      return mockRuntime({
        prompt: async (_text, messageId, onEvent) => {
          onEvent({ type: 'message_complete', messageId })
          onEvent({ type: 'status_change', status: 'idle' })
        },
      })
    })
    const backend = new AcpBackend()
    backend.onEvent((event) => events.push(event))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: 'watch', assistantMessageId: 'a1' })
    expect(events.filter((event) => event.type === 'status_change').at(-1)).toEqual({
      type: 'status_change',
      status: 'idle',
    })

    sessionEvent?.({
      type: 'task_started',
      taskId: 'mon-1',
      description: 'tail log',
      taskType: 'monitor',
    })
    expect(events.filter((event) => event.type === 'status_change').at(-1)).toEqual({
      type: 'status_change',
      status: 'background',
    })
    await backend.close()
  })

  it('leaves an error status visible while a monitor is still live', async () => {
    const events: AgentEvent[] = []
    setAcpRuntimeFactory(async () => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        onEvent({
          type: 'task_started',
          taskId: 'mon-1',
          description: 'watch',
          taskType: 'monitor',
        })
        onEvent({ type: 'message_error', messageId, error: 'boom' })
        onEvent({ type: 'status_change', status: 'error' })
      },
    }))
    const backend = new AcpBackend()
    backend.onEvent((event) => events.push(event))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: 'watch', assistantMessageId: 'a1' })

    expect(events.filter((event) => event.type === 'status_change').at(-1)).toEqual({
      type: 'status_change',
      status: 'error',
    })
    await backend.close()
  })

  it('treats a workflow launch tool_result as live work before ExtNotification arrives', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime()
    })
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await vi.waitFor(() => expect(captured?.onSessionEvent).toBeDefined())

    captured!.onSessionEvent!({
      type: 'content_delta',
      messageId: 'm1',
      delta: {
        type: 'tool_result',
        toolUseId: 'tu_wf',
        summary: JSON.stringify({ run_id: 'wf_live', name: 'review-changes' }),
      },
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(true)

    captured!.onSessionEvent!({
      type: 'content_delta',
      messageId: 'm1',
      delta: {
        type: 'tool_result',
        toolUseId: 'tu_smoke',
        summary: JSON.stringify({ run_id: 'wf_smoke', validate_only: true }),
      },
    })
    captured!.onSessionEvent!({
      type: 'task_started',
      taskId: 'goal-1',
      description: 'goal',
      taskType: 'goal',
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(true)

    captured!.onSessionEvent!({
      type: 'task_notification',
      taskId: 'wf_live',
      taskStatus: 'failed',
      outputFile: '',
      summary: 'planner failed',
    })
    expect(backend.hasActiveBackgroundTasks()).toBe(false)
    await backend.close()
  })

  it('waits for an old pending runtime to close without clearing a concurrent new runtime', async () => {
    const oldClose = vi.fn(async () => {})
    const newClose = vi.fn(async () => {})
    const oldRuntime = mockRuntime({ close: oldClose })
    const newRuntime = mockRuntime({ sessionId: 'acp-sess-2', close: newClose })
    let resolveOld!: (value: AcpRuntime) => void
    let callCount = 0
    setAcpRuntimeFactory(async () => {
      callCount += 1
      if (callCount === 1) return new Promise<AcpRuntime>((resolve) => { resolveOld = resolve })
      return newRuntime
    })
    const backend = new AcpBackend()

    await backend.start(startOpts({ agentId: 'grok-build' }))
    let releaseFinished = false
    const release = backend.releaseRuntime('idle').then(() => { releaseFinished = true })
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await vi.waitFor(() => expect(callCount).toBe(2))
    expect(releaseFinished).toBe(false)

    resolveOld(oldRuntime)
    await release

    expect(oldClose).toHaveBeenCalledOnce()
    expect(newClose).not.toHaveBeenCalled()
    expect(backend.hasActiveRuntime()).toBe(true)
  })

  it('aborts a runtime initialization that never settles on its own', async () => {
    let aborted = false
    setAcpRuntimeFactory(async (opts) => new Promise<AcpRuntime>((_resolve, reject) => {
      opts.signal?.addEventListener('abort', () => {
        aborted = true
        reject(new Error('aborted'))
      }, { once: true })
    }))
    const backend = new AcpBackend()

    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.releaseRuntime('idle')

    expect(aborted).toBe(true)
    expect(backend.hasActiveRuntime()).toBe(false)
  })

  it('emits provider_session_id so the renderer can copy the real agent id', async () => {
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    const viaListener: string[] = []
    backend.onProviderSessionId((id) => viaListener.push(id))

    // start() spawns the runtime fire-and-forget; let it settle.
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))

    // The DB path (listener) and the renderer path (event) must both carry the id.
    expect(viaListener).toEqual(['acp-sess-1'])
    expect(events).toContainEqual({ type: 'provider_session_id', providerSessionId: 'acp-sess-1' })
    await backend.close()
  })

  it('passes the SuperOne session id to the runtime so the MCP bridge is session-scoped', async () => {
    let seen: string | undefined = 'unset'
    setAcpRuntimeFactory(async (opts) => {
      seen = opts.superoneSessionId
      return mockRuntime()
    })
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))
    expect(seen).toBe('sess-1')
    await backend.close()
  })

  it('passes providerSessionId as resumeSessionId so Grok can session/load', async () => {
    let resume: string | undefined = 'unset'
    setAcpRuntimeFactory(async (opts) => {
      resume = opts.resumeSessionId
      return mockRuntime({ sessionId: 'prior-grok-session' })
    })
    const backend = new AcpBackend()
    await backend.start({
      ...startOpts({ agentId: 'grok-build' }),
      providerSessionId: 'prior-grok-session',
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(resume).toBe('prior-grok-session')
    await backend.close()
  })

  it('restarts once when a cold prewarm lacked resume and start later supplies it', async () => {
    const factories: string[] = []
    setAcpRuntimeFactory(async (opts) => {
      factories.push(opts.resumeSessionId ?? '(none)')
      if (!opts.resumeSessionId) {
        return mockRuntime({ sessionId: 'stale-new-id' })
      }
      return mockRuntime({ sessionId: opts.resumeSessionId })
    })
    const backend = new AcpBackend()
    // Cold prewarm without provider session id (draft / race before DB hydrate).
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))
    expect(factories[0]).toBe('(none)')
    // Later start with the stored resume id must force one session/load restart.
    await backend.start({
      ...startOpts({ agentId: 'grok-build' }),
      providerSessionId: 'prior-grok-session',
    })
    await backend.send({ content: 'hello', assistantMessageId: 'a1' })
    expect(factories.length).toBeGreaterThanOrEqual(2)
    expect(factories[factories.length - 1]).toBe('prior-grok-session')
    await backend.close()
  })

  it('does not re-spawn when session/load already failed for the wanted resume id', async () => {
    const factories: string[] = []
    setAcpRuntimeFactory(async (opts) => {
      factories.push(opts.resumeSessionId ?? '(none)')
      // Simulate load failure: agent was asked to resume but minted a new id.
      return mockRuntime({ sessionId: `new-${factories.length}` })
    })
    const backend = new AcpBackend()
    await backend.start({
      ...startOpts({ agentId: 'grok-build' }),
      providerSessionId: 'unloadable-prior',
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(factories).toEqual(['unloadable-prior'])
    // Second ensureRuntime (send) must accept the live id — not mint another session.
    await backend.send({ content: 'hello', assistantMessageId: 'a1' })
    expect(factories).toEqual(['unloadable-prior'])
    await backend.close()
  })

  it('emits acp_modes from configOptions and setSessionMode updates selection', async () => {
    const setConfigOption = vi.fn(async (_id: string, value: string) => [
      {
        id: 'mode',
        name: 'Session Mode',
        category: 'mode' as const,
        type: 'select' as const,
        currentValue: value,
        options: [
          { value: 'ask', name: 'Ask' },
          { value: 'code', name: 'Code' },
        ],
      },
    ])
    setAcpRuntimeFactory(async () => mockRuntime({ setConfigOption }))
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    await backend.send({ content: 'hi', assistantMessageId: 'm1' })

    const readyModes = events.filter((e): e is Extract<AgentEvent, { type: 'acp_modes' }> =>
      e.type === 'acp_modes' && e.status === 'ready' && e.modes.length > 0)
    expect(readyModes.length).toBeGreaterThan(0)
    expect(readyModes[0]?.selectedModeId).toBe('ask')
    expect(readyModes[0]?.configId).toBe('mode')

    events.length = 0
    await backend.setSessionMode('code')
    expect(setConfigOption).toHaveBeenCalledWith('mode', 'code')
    const after = events.find((e): e is Extract<AgentEvent, { type: 'acp_modes' }> =>
      e.type === 'acp_modes' && e.selectedModeId === 'code')
    expect(after?.modes.map((m) => m.id)).toEqual(['ask', 'code'])
    await backend.close()
  })

  it('applies a context window and a session mode picked before the runtime existed once it starts', async () => {
    const setModel = vi.fn(async () => {})
    const setConfigOption = vi.fn(async (_id: string, value: string) => [{
      id: 'mode', name: 'Session Mode', category: 'mode' as const, type: 'select' as const, currentValue: value,
      options: [{ value: 'ask', name: 'Ask' }, { value: 'code', name: 'Code' }],
    }])
    setAcpRuntimeFactory(async () => mockRuntime({ setModel, setConfigOption }))
    const backend = new AcpBackend()
    await backend.setModel('grok-4.5', { contextWindow: 1_000_000 })
    await backend.setSessionMode('code')
    expect(setModel).not.toHaveBeenCalled()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    await backend.send({ content: 'hi', assistantMessageId: 'm1' })
    expect(setModel).toHaveBeenCalledWith('grok-4.5', expect.objectContaining({ contextWindow: 1_000_000 }))
    expect(setConfigOption).toHaveBeenCalledWith('mode', 'code')
    await backend.close()
  })

  it('applies the host model when session/new advertises a different current model', async () => {
    const setModel = vi.fn(async () => {})
    setAcpRuntimeFactory(async () => mockRuntime({
      getConfigOptions: () => [],
      getModelConfig: () => ({
        configId: null,
        selectedModelId: 'grok-4.7-build-fast',
        models: [
          { id: 'grok-4.7', name: 'Grok 4.7', description: '' },
          { id: 'grok-4.7-build-fast', name: 'Grok 4.7 Fast', description: '' },
        ],
      }),
      setModel,
    }))
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start({ ...startOpts({ agentId: 'grok-build' }), model: 'grok-4.7' })
    await backend.send({ content: 'hi', assistantMessageId: 'm1' })
    expect(setModel).toHaveBeenCalledWith('grok-4.7', undefined)
    const applied = events.filter((e): e is Extract<AgentEvent, { type: 'acp_models' }> =>
      e.type === 'acp_models' && e.selectedModelId === 'grok-4.7')
    expect(applied.length).toBeGreaterThan(0)
    await backend.close()
  })

  it('applies start effort when session/new matches host model but differs on thought_level', async () => {
    let activeEffort = 'high'
    const antigravityOptions = (effort: string) => [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gemini-4-hydrogen',
        options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
      },
      {
        id: 'thought_level',
        name: 'Thinking Level',
        category: 'thought_level',
        type: 'select',
        currentValue: effort,
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Extra' },
        ],
      },
    ]
    const setConfigOption = vi.fn(async (id: string, value: string) => {
      if (id === 'thought_level') activeEffort = value
      return antigravityOptions(activeEffort)
    })
    setAcpRuntimeFactory(async () => mockRuntime({
      getConfigOptions: () => antigravityOptions(activeEffort),
      getModelConfig: () => ({
        configId: 'model',
        selectedModelId: 'gemini-4-hydrogen',
        models: [{ id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: '' }],
      }),
      getModeConfig: () => ({
        configId: 'thought_level',
        selectedModeId: activeEffort,
        modes: [
          { id: 'low', name: 'Low', description: '' },
          { id: 'medium', name: 'Medium', description: '' },
          { id: 'high', name: 'High', description: '' },
          { id: 'xhigh', name: 'Extra', description: '' },
        ],
      }),
      setConfigOption,
    }))
    const backend = new AcpBackend('acp-antigravity')
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start({ ...startOpts({ agentId: 'antigravity' }), model: 'gemini-4-hydrogen', effort: 'medium' })
    await new Promise((r) => setTimeout(r, 10))
    expect(setConfigOption).toHaveBeenCalledWith('thought_level', 'medium')
    const lastReadyMode = events
      .filter((e): e is Extract<AgentEvent, { type: 'acp_modes' }> => e.type === 'acp_modes' && e.status === 'ready')
      .at(-1)
    expect(lastReadyMode?.selectedModeId).toBe('medium')

    setConfigOption.mockClear()
    activeEffort = 'high'
    await backend.setPermissionMode('auto')
    expect(setConfigOption).toHaveBeenCalledWith('thought_level', 'medium')
    await backend.close()
  })

  it('applies turn effort override on antigravity send and keeps it across subsequent calls', async () => {
    let activeModel = 'gemini-4-hydrogen'
    let activeEffort = 'medium'
    const antigravityOptions = () => [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: activeModel,
        options: [
          { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        ],
      },
      {
        id: 'thought_level',
        name: 'Thinking Level',
        category: 'thought_level',
        type: 'select',
        currentValue: activeEffort,
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ]
    const setConfigOption = vi.fn(async (id: string, value: string) => {
      if (id === 'model') {
        activeModel = value
        activeEffort = 'medium'
      } else if (id === 'thought_level') {
        activeEffort = value
      }
      return antigravityOptions()
    })
    setAcpRuntimeFactory(async () => mockRuntime({
      getConfigOptions: () => antigravityOptions(),
      getModelConfig: () => ({
        configId: 'model',
        selectedModelId: activeModel,
        models: [
          { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: '' },
          { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', description: '' },
        ],
      }),
      getModeConfig: () => ({
        configId: 'thought_level',
        selectedModeId: activeEffort,
        modes: [
          { id: 'low', name: 'Low', description: '' },
          { id: 'medium', name: 'Medium', description: '' },
          { id: 'high', name: 'High', description: '' },
        ],
      }),
      setConfigOption,
    }))
    const backend = new AcpBackend('acp-antigravity')
    await backend.start({ ...startOpts({ agentId: 'antigravity' }), model: 'gemini-4-hydrogen', effort: 'medium' })
    await new Promise((r) => setTimeout(r, 10))
    setConfigOption.mockClear()

    await backend.send({ content: 'first turn', model: 'gemini-4-carbon', effort: 'high' })
    expect(setConfigOption).toHaveBeenCalledWith('model', 'gemini-4-carbon')
    expect(setConfigOption).toHaveBeenCalledWith('thought_level', 'high')
    expect(activeEffort).toBe('high')

    setConfigOption.mockClear()
    await backend.send({ content: 'second turn', model: 'gemini-4-carbon' })
    expect(setConfigOption).not.toHaveBeenCalledWith('thought_level', 'medium')
    expect(activeEffort).toBe('high')
    await backend.close()
  })

  it('setModel uses session/set_model when model configId is null (Grok path)', async () => {
    const setModel = vi.fn(async () => {})
    const setConfigOption = vi.fn(async () => [])
    setAcpRuntimeFactory(async () => mockRuntime({
      getModelConfig: () => ({
        configId: null,
        selectedModelId: 'grok-4.5',
        models: [
          { id: 'grok-4.5', name: 'Grok 4.5', description: '' },
          { id: 'composer', name: 'Composer', description: '' },
        ],
      }),
      getModeConfig: () => ({
        configId: null,
        selectedModeId: 'high',
        modes: [
          { id: 'low', name: 'Low', description: '' },
          { id: 'high', name: 'High', description: '' },
        ],
      }),
      getConfigOptions: () => [],
      setModel,
      setConfigOption,
    }))
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))

    events.length = 0
    await backend.setModel('composer')
    // Grok effort (lastModeConfig selectedModeId=high) must ride along set_model
    expect(setModel).toHaveBeenCalledWith('composer', { reasoningEffort: 'high' })
    expect(setConfigOption).not.toHaveBeenCalled()
    const modelEvt = events.find((e): e is Extract<AgentEvent, { type: 'acp_models' }> =>
      e.type === 'acp_models' && e.selectedModelId === 'composer')
    expect(modelEvt?.configId).toBeNull()
    expect(modelEvt?.models.map((m) => m.id)).toEqual(['grok-4.5', 'composer'])
    await backend.close()
  })

  it('reports a live model switch the agent refuses', async () => {
    const setModel = vi.fn(async () => { throw new Error('model refused') })
    setAcpRuntimeFactory(async () => mockRuntime({
      getModelConfig: () => ({
        configId: null,
        selectedModelId: 'grok-4.5',
        models: [
          { id: 'grok-4.5', name: 'Grok 4.5', description: '' },
          { id: 'composer', name: 'Composer', description: '' },
        ],
      }),
      getModeConfig: () => null,
      getConfigOptions: () => [],
      setModel,
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))

    await expect(backend.setModel('composer')).rejects.toThrow('model refused')
    await backend.close()
  })

  it('setSessionMode uses set_model + reasoningEffort when mode configId is null', async () => {
    const setModel = vi.fn(async () => {})
    setAcpRuntimeFactory(async () => mockRuntime({
      getModelConfig: () => ({
        configId: null,
        selectedModelId: 'grok-4.5',
        models: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
      }),
      getModeConfig: () => ({
        configId: null,
        selectedModeId: 'medium',
        modes: [
          { id: 'low', name: 'Low', description: '' },
          { id: 'medium', name: 'Medium', description: '' },
          { id: 'high', name: 'High', description: '' },
        ],
      }),
      getConfigOptions: () => [],
      setModel,
    }))
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))

    events.length = 0
    await backend.setSessionMode('high')
    expect(setModel).toHaveBeenCalledWith('grok-4.5', { reasoningEffort: 'high' })
    const modeEvt = events.find((e): e is Extract<AgentEvent, { type: 'acp_modes' }> =>
      e.type === 'acp_modes' && e.selectedModeId === 'high')
    expect(modeEvt?.configId).toBeNull()
    expect(modeEvt?.modes.map((m) => m.id)).toEqual(['low', 'medium', 'high'])
    await backend.close()
  })

  it('keeps Grok reasoning_effort selectable after the session exists', async () => {
    const grokOptions = (effort: string, model = 'grok-4.6') => [
      {
        id: 'model',
        name: 'Model',
        category: 'model' as const,
        type: 'select' as const,
        currentValue: model,
        options: [
          { value: 'grok-4.6', name: 'Grok 4.6' },
          { value: 'grok-4.5', name: 'Grok 4.5' },
        ],
      },
      {
        id: 'reasoning_effort',
        name: 'Reasoning Effort',
        category: 'thought_level' as const,
        type: 'select' as const,
        currentValue: effort,
        options: [
          { value: 'xhigh', name: 'X-High' },
          { value: 'high', name: 'High' },
          { value: 'medium', name: 'Medium' },
          { value: 'low', name: 'Low' },
        ],
      },
    ]
    const setModel = vi.fn(async () => {})
    const setConfigOption = vi.fn(async (id: string, value: string) => (
      id === 'reasoning_effort' ? grokOptions(value) : grokOptions('high', value)
    ))
    setAcpRuntimeFactory(async () => mockRuntime({
      getConfigOptions: () => grokOptions('high'),
      getModelConfig: () => ({
        configId: 'model',
        selectedModelId: 'grok-4.6',
        models: [
          { id: 'grok-4.6', name: 'Grok 4.6', description: '' },
          { id: 'grok-4.5', name: 'Grok 4.5', description: '' },
        ],
      }),
      getModeConfig: () => null,
      setModel,
      setConfigOption,
    }))
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))

    const readyModes = events.filter((event): event is Extract<AgentEvent, { type: 'acp_modes' }> =>
      event.type === 'acp_modes' && event.status === 'ready')
    const lastReady = readyModes[readyModes.length - 1]
    expect(lastReady?.configId).toBe('reasoning_effort')
    expect(lastReady?.selectedModeId).toBe('high')
    expect(lastReady?.modes.map((mode) => mode.id)).toEqual(['low', 'medium', 'high', 'xhigh'])

    events.length = 0
    await backend.setSessionMode('low')
    expect(setConfigOption).toHaveBeenCalledWith('reasoning_effort', 'low')
    expect(setModel).not.toHaveBeenCalled()
    const afterPick = events.find((event): event is Extract<AgentEvent, { type: 'acp_modes' }> =>
      event.type === 'acp_modes' && event.status === 'ready' && event.selectedModeId === 'low')
    expect(afterPick?.configId).toBe('reasoning_effort')
    expect(afterPick?.modes.map((mode) => mode.id)).toEqual(['low', 'medium', 'high', 'xhigh'])

    events.length = 0
    await backend.setModel('grok-4.5')
    expect(setConfigOption).toHaveBeenCalledWith('model', 'grok-4.5')
    expect(setConfigOption).toHaveBeenCalledWith('reasoning_effort', 'low')
    const afterModel = events.filter((event): event is Extract<AgentEvent, { type: 'acp_modes' }> =>
      event.type === 'acp_modes' && event.status === 'ready')
    expect(afterModel[afterModel.length - 1]?.configId).toBe('reasoning_effort')
    expect(afterModel[afterModel.length - 1]?.modes.length).toBeGreaterThan(1)
    expect(afterModel[afterModel.length - 1]?.selectedModeId).toBe('low')
    await backend.close()
  })

  it('send applies request.effort as set_model reasoningEffort when modeConfigId is null', async () => {
    const setModel = vi.fn(async () => {})
    setAcpRuntimeFactory(async () => mockRuntime({
      getModelConfig: () => ({
        configId: null,
        selectedModelId: 'grok-4.5',
        models: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
      }),
      getModeConfig: () => ({
        configId: null,
        // Agent default selection empty — turn effort must still win
        selectedModeId: '',
        modes: [
          { id: 'low', name: 'Low', description: '' },
          { id: 'high', name: 'High', description: '' },
        ],
      }),
      getConfigOptions: () => [],
      setModel,
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))

    await backend.send({
      content: 'ping',
      model: 'grok-4.5',
      effort: 'high',
    })
    expect(setModel).toHaveBeenCalledWith('grok-4.5', { reasoningEffort: 'high' })
    await backend.close()
  })

  it('pins grok-build when start config omits agentId', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime()
    })
    const backend = new AcpBackend()
    await backend.start(startOpts({}))
    await backend.send({ content: 'hi' })
    expect(captured?.launch.agentId).toBe('grok-build')
    await backend.close()
  })

  it('streams prompt through runtime when agent is configured', async () => {
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.send({ content: 'hi', assistantMessageId: 'a1' })

    expect(events.some((e) => e.type === 'message_start')).toBe(true)
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    expect(text).toContain('hello-from-mock')
    expect(events.some((e) => e.type === 'message_complete')).toBe(true)
    await backend.close()
  })

  it('auto-allows SuperOne built-in MCP tools without emitting permission_request', async () => {
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const response = await opts.permission.request({
          sessionId: 'acp-sess-1',
          toolCall: {
            toolCallId: 'tc-rename',
            title: 'use_tool',
            kind: 'other',
            rawInput: {
              tool_name: 'superone__session_rename',
              tool_input: { title: 'Hello' },
            },
            _meta: {
              'x.ai/tool': { name: 'use_tool', kind: 'use_tool', namespace: 'grok_build' },
            },
          },
          options: [
            { optionId: 'allow-always-mcp', name: 'Always allow', kind: 'allow_always' },
            { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject-once', name: 'Deny', kind: 'reject_once' },
          ],
        } as never)
        onEvent({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: JSON.stringify(response) },
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.send({ content: 'rename', assistantMessageId: 'a-rename' })

    expect(events.some((e) => e.type === 'permission_request')).toBe(false)
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    // session_rename is main-thread-only: allow-once so Grok children cannot inherit a grant.
    expect(JSON.parse(text)).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    })
    await backend.close()
  })

  it('denies session_tag from a Grok child session without a permission_request UI', async () => {
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const response = await opts.permission.request({
          sessionId: 'grok-child-sess',
          toolCall: {
            toolCallId: 'tc-tag',
            title: 'use_tool',
            kind: 'other',
            rawInput: {
              tool_name: 'superone__session_tag',
              tool_input: { add: ['subagent-should-fail'] },
            },
            _meta: {
              'x.ai/tool': { name: 'use_tool', kind: 'use_tool', namespace: 'grok_build' },
            },
          },
          options: [
            { optionId: 'allow-always-mcp', name: 'Always allow', kind: 'allow_always' },
            { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject-once', name: 'Deny', kind: 'reject_once' },
          ],
        } as never)
        onEvent({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: JSON.stringify(response) },
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.send({ content: 'tag', assistantMessageId: 'a-tag' })

    expect(events.some((e) => e.type === 'permission_request')).toBe(false)
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    expect(JSON.parse(text)).toEqual({
      outcome: { outcome: 'selected', optionId: 'reject-once' },
    })
    await backend.close()
  })

  it('forwards setPermissionMode to the runtime', async () => {
    const setPermissionMode = vi.fn(async () => {})
    setAcpRuntimeFactory(async () => mockRuntime({ setPermissionMode }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 10))
    await backend.setPermissionMode('bypassPermissions')
    expect(setPermissionMode).toHaveBeenCalledWith('bypassPermissions')
    await backend.close()
  })

  it('recreates the ACP runtime when rebuild switches cwd (worktree)', async () => {
    const cwds: string[] = []
    let closeCount = 0
    setAcpRuntimeFactory(async (opts) => {
      const cwd = opts.launch.cwd || opts.launch.defaultCwd
      cwds.push(cwd)
      return mockRuntime({
        launch: {
          agentId: 'grok-build',
          command: 'grok',
          args: ['agent', 'stdio'],
          env: {},
          cwd,
        },
        close: async () => { closeCount += 1 },
      })
    })
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 15))
    expect(cwds).toEqual(['/tmp/proj'])

    await backend.rebuild({
      ...startOpts({ agentId: 'grok-build' }),
      cwd: '/tmp/proj/.worktrees/feat',
    })
    await new Promise((r) => setTimeout(r, 15))
    expect(closeCount).toBeGreaterThanOrEqual(1)
    expect(cwds.at(-1)).toBe('/tmp/proj/.worktrees/feat')

    // Same agent + same cwd: do not spawn a third process
    const before = cwds.length
    await backend.send({ content: 'hi', assistantMessageId: 'm-wt' })
    expect(cwds.length).toBe(before)
    await backend.close()
  })

  it('prewarm restarts runtime when cwd changes to a worktree', async () => {
    const cwds: string[] = []
    setAcpRuntimeFactory(async (opts) => {
      const cwd = opts.launch.cwd || opts.launch.defaultCwd
      cwds.push(cwd)
      return mockRuntime({
        launch: {
          agentId: 'grok-build',
          command: 'grok',
          args: [],
          env: {},
          cwd,
        },
      })
    })
    const backend = new AcpBackend()
    backend.prewarm(startOpts({ agentId: 'grok-build' }))
    await new Promise((r) => setTimeout(r, 15))
    expect(cwds).toEqual(['/tmp/proj'])

    backend.prewarm({
      ...startOpts({ agentId: 'grok-build' }),
      cwd: '/tmp/proj/.worktrees/feat',
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(cwds.at(-1)).toBe('/tmp/proj/.worktrees/feat')
    await backend.close()
  })

  it('parks x.ai/mcp/elicit as mcp_elicitation and accepts form answers', async () => {
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const response = await opts.mcpElicit!.request({
          sessionId: 'acp-sess-1',
          toolCallId: 'elicit-1',
          serverName: 'github',
          message: 'Need email',
          mode: 'form',
          requestedSchema: {
            type: 'object',
            properties: { email: { type: 'string', title: 'Email' } },
            required: ['email'],
          },
        })
        onEvent({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: JSON.stringify(response) },
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => {
      events.push(e)
      if (e.type === 'permission_request' && e.request.requestKind === 'mcp_elicitation') {
        backend.respondToPermission(
          e.request.requestId,
          true,
          undefined,
          undefined,
          undefined,
          undefined,
          { email: 'a@b.c' },
        )
      }
    })
    await backend.send({ content: 'elicit', assistantMessageId: 'a-elicit' })
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    expect(JSON.parse(text)).toEqual({ outcome: 'accept', content: { email: 'a@b.c' } })
    expect(backend.getPendingInteractions()).toEqual([])
    await backend.close()
  })

  it('emits elicitation_complete and clears a URL elicit on grok complete', async () => {
    let parked!: () => void
    const gate = new Promise<void>((r) => { parked = r })
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime({
        prompt: async () => {
          const pending = opts.mcpElicit!.request({
            toolCallId: 'elicit-url',
            serverName: 'github',
            message: 'Sign in',
            mode: 'url',
            url: 'https://github.com/login',
            elicitationId: 'e-url',
          })
          parked()
          await pending
        },
      })
    })

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    const sendP = backend.send({ content: 'elicit', assistantMessageId: 'a-url' })
    await gate
    const req = events.find((e) => e.type === 'permission_request')
    expect(req?.type === 'permission_request' && req.request.elicitationUrl).toBe('https://github.com/login')
    captured!.mcpElicit!.complete({ elicitationId: 'e-url', serverName: 'github' })
    await sendP
    expect(events.some((e) => e.type === 'elicitation_complete' && e.elicitationId === 'e-url')).toBe(true)
    expect(events.some((e) => e.type === 'interaction_resolved' && e.requestId === 'elicit-url')).toBe(true)
    expect(backend.getPendingInteractions()).toEqual([])
    await backend.close()
  })

  it('cancels a parked mcp/elicit on interrupt', async () => {
    let parked!: () => void
    const gate = new Promise<void>((r) => { parked = r })
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const pending = opts.mcpElicit!.request({
          toolCallId: 'elicit-int',
          serverName: 'github',
          message: 'Need email',
          mode: 'form',
        })
        parked()
        const response = await pending
        onEvent({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: JSON.stringify(response) },
        })
        onEvent({ type: 'message_interrupted', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const sendP = backend.send({ content: 'elicit', assistantMessageId: 'a-elicit-int' })
    await gate
    expect(backend.getPendingInteractions().some((e) =>
      e.type === 'permission_request' && e.request.requestKind === 'mcp_elicitation')).toBe(true)
    await backend.interrupt()
    await sendP
    expect(backend.getPendingInteractions().every((e) =>
      e.type !== 'permission_request')).toBe(true)
    await backend.close()
  })

  it('injects a scheduled-task prompt through the Session send binding', async () => {
    const sent: string[] = []
    const sentOpts: unknown[] = []
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime()
    })
    const backend = new AcpBackend()
    backend.bindTaskNotificationSend(async (content, opts) => { sent.push(content); sentOpts.push(opts) })
    await backend.start(startOpts({ agentId: 'grok-build' }))
    captured!.scheduledTaskInject!.request({
      sessionId: 'acp-sess-1',
      taskId: 'task-42',
      prompt: '/pr-babysit check',
      humanSchedule: 'every 5m',
    })
    captured!.scheduledTaskInject!.request({
      taskId: 'task-42',
      prompt: '/pr-babysit check',
      humanSchedule: 'every 5m',
    })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toContain('<system-reminder>')
    expect(sent[0]).toContain('task task-42')
    expect(sent[0]).toContain('/pr-babysit check')
    // The user wrote the prompt, so its transcript bubble stays visible.
    expect(sentOpts).toEqual([{ userAuthored: true }])
    await backend.close()
  })

  it('keeps a scheduled-task prompt queued mid-turn apart from host wakes', async () => {
    let resolvePrompt!: () => void
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime({
        prompt: async (_text, messageId, onEvent) => {
          await new Promise<void>((resolve) => { resolvePrompt = resolve })
          onEvent({ type: 'message_complete', messageId })
          onEvent({ type: 'status_change', status: 'idle' })
        },
      })
    })
    const sent: Array<[string, unknown]> = []
    const backend = new AcpBackend()
    backend.bindTaskNotificationSend(async (content, opts) => { sent.push([content, opts]) })
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const first = backend.send({ content: 'first', assistantMessageId: 'asst-1' })
    await vi.waitFor(() => expect(resolvePrompt).toBeDefined())

    await backend.injectTaskNotification('mailbox ready')
    captured!.scheduledTaskInject!.request({ taskId: 'task-7', prompt: '/pr-babysit check', humanSchedule: 'every 5m' })
    await new Promise((r) => setTimeout(r, 0))
    expect(sent).toEqual([])

    resolvePrompt()
    await first
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[0]).toEqual(['mailbox ready', {}])
    expect(sent[1][0]).toContain('/pr-babysit check')
    expect(sent[1][1]).toEqual({ userAuthored: true })
    await backend.close()
  })

  it('forwards ask_user_question answers to the Grok extension gate', async () => {
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const response = await opts.askUserQuestion!.request({
          sessionId: 'acp-sess-1',
          toolCallId: 'ask-1',
          questions: [{
            question: 'Pick?',
            options: [
              { label: 'One', description: 'first' },
              { label: 'Two', description: 'second' },
            ],
          }],
        })
        onEvent({
          type: 'content_delta',
          messageId,
          delta: {
            type: 'text',
            text: JSON.stringify(response),
          },
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => {
      events.push(e)
      if (e.type === 'ask_user_question') {
        backend.respondToQuestion(e.request.requestId, { 'Pick?': 'One' })
      }
    })
    await backend.send({ content: 'ask', assistantMessageId: 'a-ask' })
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    expect(JSON.parse(text)).toEqual({
      outcome: 'accepted',
      answers: { 'Pick?': ['One'] },
    })
    expect(events.some((e) => e.type === 'ask_user_question')).toBe(true)
    expect(backend.getPendingInteractions()).toEqual([])
    await backend.close()
  })

  it('dismisses ask_user_question as cancelled', async () => {
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const response = await opts.askUserQuestion!.request({
          toolCallId: 'ask-2',
          questions: [{ question: 'Q?', options: [{ label: 'A', description: '' }] }],
        })
        onEvent({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: JSON.stringify(response) },
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => {
      events.push(e)
      if (e.type === 'ask_user_question') {
        backend.dismissQuestion(e.request.requestId)
      }
    })
    await backend.send({ content: 'ask', assistantMessageId: 'a-dismiss' })
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    expect(JSON.parse(text)).toEqual({ outcome: 'cancelled' })
    await backend.close()
  })

  it('forwards exit_plan_mode approval to Grok outcome=approved', async () => {
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const response = await opts.exitPlanMode!.request({
          sessionId: 'acp-sess-1',
          toolCallId: 'plan-1',
          planContent: '# Ship it\n\n1. Test\n2. Deploy',
        })
        onEvent({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: JSON.stringify(response) },
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => {
      events.push(e)
      if (e.type === 'plan_approval') {
        expect(e.request).toMatchObject({
          requestId: 'plan-1',
          planContent: '# Ship it\n\n1. Test\n2. Deploy',
          planFilePath: '',
        })
        backend.respondToPlanApproval(e.request.requestId, true)
      }
    })
    await backend.send({ content: 'exit plan', assistantMessageId: 'a-plan-ok' })
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    expect(JSON.parse(text)).toEqual({ outcome: 'approved' })
    expect(events.some((e) => e.type === 'plan_approval')).toBe(true)
    expect(backend.getPendingInteractions()).toEqual([])
    await backend.close()
  })

  it('forwards exit_plan_mode rejection with feedback as outcome=cancelled', async () => {
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const response = await opts.exitPlanMode!.request({
          toolCallId: 'plan-2',
          planContent: 'thin plan',
        })
        onEvent({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: JSON.stringify(response) },
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => {
      events.push(e)
      if (e.type === 'plan_approval') {
        backend.respondToPlanApproval(e.request.requestId, false, 'Add error handling')
      }
    })
    await backend.send({ content: 'reject plan', assistantMessageId: 'a-plan-no' })
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    expect(JSON.parse(text)).toEqual({
      outcome: 'cancelled',
      feedback: 'Add error handling',
    })
    await backend.close()
  })

  it('abandons pending plan approval on interrupt', async () => {
    let resolveParked: (() => void) | null = null
    const parked = new Promise<void>((resolve) => { resolveParked = resolve })
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const planPromise = opts.exitPlanMode!.request({
          toolCallId: 'plan-int',
          planContent: 'wip',
        })
        resolveParked?.()
        const response = await planPromise
        onEvent({
          type: 'content_delta',
          messageId,
          delta: { type: 'text', text: JSON.stringify(response) },
        })
        onEvent({ type: 'message_interrupted', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const sendP = backend.send({ content: 'plan', assistantMessageId: 'a-plan-int' })
    await parked
    expect(backend.getPendingInteractions().some((e) => e.type === 'plan_approval')).toBe(true)
    await backend.interrupt()
    await sendP
    expect(backend.getPendingInteractions().every((e) => e.type !== 'plan_approval')).toBe(true)
    await backend.close()
  })

  it('forwards permission decisions to the pending gate', async () => {
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const response = await opts.permission.request({
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'tc1', title: 'Write file', kind: 'edit' },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        })
        onEvent({
          type: 'content_delta',
          messageId,
          delta: {
            type: 'text',
            text: response.outcome.outcome === 'selected' ? `opt:${response.outcome.optionId}` : 'cancelled',
          },
        })
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => {
      events.push(e)
      if (e.type === 'permission_request') {
        backend.respondToPermission(e.request.requestId, true)
      }
    })
    await backend.send({ content: 'write', assistantMessageId: 'a2' })
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
      .join('')
    expect(text).toContain('opt:allow')
    expect(backend.getPendingInteractions()).toEqual([])
    await backend.close()
  })

  it('exposes pending permissions via getPendingInteractions', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        const pending = opts.permission.request({
          sessionId: 's',
          toolCall: { toolCallId: 'p1', title: 'Run', kind: 'execute' },
          options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }],
        })
        release()
        await pending
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    const sendPromise = backend.send({ content: 'x', assistantMessageId: 'm1' })
    await gate
    await new Promise((r) => setTimeout(r, 0))
    const pending = backend.getPendingInteractions()
    expect(pending).toHaveLength(1)
    expect(pending[0]?.type).toBe('permission_request')
    backend.respondToPermission('p1', true)
    await sendPromise
    await backend.close()
  })

  it('does not double-emit error when runtime already reported failure', async () => {
    setAcpRuntimeFactory(async () => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        onEvent({ type: 'message_error', messageId, error: 'spawn failed' })
        onEvent({ type: 'status_change', status: 'error' })
        throw new Error('spawn failed')
      },
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.send({ content: 'hi', assistantMessageId: 'e1' })
    expect(events.filter((e) => e.type === 'message_error')).toHaveLength(1)
    await backend.close()
  })

  it('emits message_interrupted when interrupt races a throw', async () => {
    setAcpRuntimeFactory(async () => mockRuntime({
      prompt: async () => {
        await new Promise((r) => setTimeout(r, 30))
        throw new Error('aborted')
      },
      cancel: async () => {},
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    const sendPromise = backend.send({ content: 'hi', assistantMessageId: 'i1' })
    await backend.interrupt()
    await sendPromise
    expect(events.some((e) => e.type === 'message_interrupted')).toBe(true)
    await backend.close()
  })

  it('allows start() after prewarm without throwing already started', async () => {
    let createCount = 0
    setAcpRuntimeFactory(async () => {
      createCount += 1
      return mockRuntime()
    })
    const backend = new AcpBackend()
    const opts = startOpts({ agentId: 'custom', command: 'mock' })
    backend.prewarm(opts)
    await new Promise((r) => setTimeout(r, 10))
    await expect(backend.start(opts)).resolves.toBeUndefined()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.send({ content: 'hi', assistantMessageId: 'pw1' })
    expect(events.some((e) => e.type === 'message_start')).toBe(true)
    expect(events.some((e) => e.type === 'message_complete')).toBe(true)
    expect(createCount).toBe(1)
    await backend.close()
  })

  it('start is idempotent when called twice with the same agent', async () => {
    const backend = new AcpBackend()
    const opts = startOpts({ agentId: 'custom', command: 'mock' })
    await backend.start(opts)
    await expect(backend.start(opts)).resolves.toBeUndefined()
    await backend.close()
  })

  it('injectTaskNotification queues while a prompt is active and flushes after it ends', async () => {
    let resolvePrompt!: () => void
    const promptTexts: string[] = []
    setAcpRuntimeFactory(async () => mockRuntime({
      prompt: async (text, messageId, onEvent) => {
        promptTexts.push(text)
        if (promptTexts.length === 1) {
          await new Promise<void>((resolve) => { resolvePrompt = resolve })
        }
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))

    const first = backend.send({ content: 'first', assistantMessageId: 'asst-1' })
    await vi.waitFor(() => expect(promptTexts).toEqual(['first']))

    await backend.injectTaskNotification('wake once')
    await backend.injectTaskNotification('wake once')
    expect(promptTexts).toEqual(['first'])

    resolvePrompt()
    await first
    await vi.waitFor(() => expect(promptTexts).toEqual(['first', 'wake once']))
    await backend.close()
  })

  it('injectTaskNotification returns unhandled when idle so Session.send owns the turn', async () => {
    const promptTexts: string[] = []
    setAcpRuntimeFactory(async () => mockRuntime({
      prompt: async (text, messageId, onEvent) => {
        promptTexts.push(text)
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'custom', command: 'mock' }))
    const handled = await backend.injectTaskNotification('idle wake')
    expect(handled).toBe('unhandled')
    expect(promptTexts).toEqual([])
    await backend.close()
  })

  it('keeps the pinned grok agent when a later prewarm names another agent', async () => {
    const seen: string[] = []
    setAcpRuntimeFactory(async (opts) => {
      seen.push(opts.launch.agentId ?? '')
      return mockRuntime({
        getModelConfig: () => ({
          configId: null,
          selectedModelId: 'grok-4.5',
          models: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
        }),
        getConfigOptions: () => [],
      })
    })

    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    backend.prewarm(startOpts({ agentId: 'grok-build' }))
    backend.prewarm(startOpts({ agentId: 'opencode', command: 'opencode' }))
    await vi.waitFor(() => {
      const ready = events.filter((e) => e.type === 'acp_models' && e.status === 'ready' && e.models.length > 0)
      expect(ready.length).toBeGreaterThan(0)
    })
    const withModels = events.filter((e) => e.type === 'acp_models' && e.models.length > 0)
    expect(withModels.every((e) => e.type === 'acp_models' && e.agentId === 'grok-build')).toBe(true)
    expect(seen.every((id) => id === 'grok-build')).toBe(true)
    await backend.close()
  })

  it('intercepts /compact as x.ai/compact_conversation', async () => {
    const compactCalls: Array<string | undefined> = []
    setAcpRuntimeFactory(async () => mockRuntime({
      compactConversation: async (ctx) => { compactCalls.push(ctx) },
      prompt: async () => { throw new Error('prompt should not run') },
    }))
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: '/compact keep the auth notes' })
    expect(compactCalls).toEqual(['keep the auth notes'])
    expect(events.some((e) => e.type === 'status_indicator' && e.indicator === 'compacting')).toBe(true)
    expect(events.some((e) => e.type === 'compact_boundary' && e.trigger === 'manual')).toBe(true)
    expect(events.some((e) => e.type === 'message_start')).toBe(false)
    await backend.close()
  })

  it('sends Antigravity /compact as a prompt instead of x.ai/compact_conversation', async () => {
    const prompts: string[] = []
    const compact = vi.fn()
    setAcpRuntimeFactory(async () => mockRuntime({
      compactConversation: compact,
      prompt: async (text) => { prompts.push(text) },
    }))
    const backend = new AcpBackend('acp-antigravity')
    await backend.start(startOpts({ agentId: 'antigravity' }))
    await backend.send({ content: '/compact keep the auth notes' })
    expect(compact).not.toHaveBeenCalled()
    expect(prompts).toEqual(['/compact keep the auth notes'])
    await backend.close()
  })

  it('rewinds files via prompt index with files_only, all, and conversation_only', async () => {
    const executes: Array<{ index: number; mode: string }> = []
    setAcpRuntimeFactory(async () => mockRuntime({
      rewindPoints: async () => [
        { promptIndex: 1, hasFileChanges: true, numFileSnapshots: 2 },
      ],
      rewindExecute: async (input) => {
        executes.push({ index: input.targetPromptIndex, mode: input.mode })
        return {
          success: true,
          mode: input.mode,
          revertedFiles: ['src/a.ts'],
          cleanFiles: [],
          conflicts: [],
        }
      },
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const preview = await backend.rewindFiles('1', { dryRun: true })
    expect(preview.canRewind).toBe(true)
    expect(preview.supportsCodeOnly).toBe(true)
    expect(preview.filesChanged).toHaveLength(2)

    const files = await backend.rewindFiles('1')
    expect(files.canRewind).toBe(true)
    const both = await backend.rewindFiles('1', { includeConversation: true })
    expect(both.canRewind).toBe(true)
    const chat = await backend.rewindConversation('1')
    expect(chat.canRewind).toBe(true)
    expect(executes).toEqual([
      { index: 1, mode: 'files_only' },
      { index: 1, mode: 'all' },
      { index: 1, mode: 'conversation_only' },
    ])
    await backend.close()
  })

  it('refuses rewind for Antigravity without calling x.ai/rewind', async () => {
    const points = vi.fn(async () => [])
    const execute = vi.fn()
    setAcpRuntimeFactory(async () => mockRuntime({
      rewindPoints: points,
      rewindExecute: execute,
    }))
    const backend = new AcpBackend('acp-antigravity')
    await backend.start(startOpts({ agentId: 'antigravity' }))
    await expect(backend.rewindFiles('1', { dryRun: true })).resolves.toMatchObject({
      canRewind: false,
      error: 'Antigravity does not support rewind',
    })
    await expect(backend.rewindConversation('1')).resolves.toMatchObject({ canRewind: false })
    expect(points).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    await backend.close()
  })

  it('paints a foreign x.ai/session/interjection and skips a self-originated echo', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    let finishFirst!: () => void
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime({
        interject: async () => {},
        prompt: async (_text, messageId, onEvent) => {
          await new Promise<void>((resolve) => {
            finishFirst = () => {
              onEvent({ type: 'message_complete', messageId })
              onEvent({ type: 'status_change', status: 'idle' })
              resolve()
            }
          })
        },
      })
    })
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    const first = backend.send({ content: 'first', assistantMessageId: 'a1' })
    await vi.waitFor(() => expect(events.some((e) => e.type === 'message_start')).toBe(true))

    captured!.onSessionInterjection!({ text: 'from another pane', interjectionId: 'foreign-1' })
    const painted = events.filter((e) => e.type === 'user_message_appended')
    expect(painted).toHaveLength(1)
    expect((painted[0] as { message: { content: Array<{ text?: string }> } }).message.content[0].text)
      .toBe('from another pane')

    await backend.send({ content: 'steer', clientMessageId: 'self-1', priority: 'next' })
    await backend.handleCommand({ kind: 'acp.steer_queued', clientMessageId: 'self-1' })
    captured!.onSessionInterjection!({ text: 'steer', interjectionId: 'self-1' })
    expect(events.filter((e) => e.type === 'user_message_appended')).toHaveLength(1)
    finishFirst()
    await first
    await backend.close()
  })

  it('stamps checkpoint_captured on a real prompt', async () => {
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((e) => events.push(e))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.send({ content: 'hello', clientMessageId: 'u1', assistantMessageId: 'a1' })
    expect(events.some((e) =>
      e.type === 'checkpoint_captured' && e.checkpointId === 'u1' && e.messageId === 'a1' && e.resumePointId === 'u1',
    )).toBe(true)
    await backend.close()
  })

  it('getContextUsage uses live occupancy, not session billed totals', async () => {
    const getSessionUsage = vi.fn(async () => ({
      totalTokens: 500_000,
      inputTokens: 400_000,
      outputTokens: 100_000,
    }))
    setAcpRuntimeFactory(async () => mockRuntime({
      getContextUsage: async () => ({
        categories: [],
        totalTokens: 42_000,
        maxTokens: 500_000,
        percentage: 8,
        model: 'grok-4.6',
      }),
      getSessionUsage,
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await vi.waitFor(async () => {
      expect(await backend.getContextUsage()).toMatchObject({
        totalTokens: 42_000,
        maxTokens: 500_000,
        percentage: 8,
      })
    })
    expect(getSessionUsage).not.toHaveBeenCalled()
    await backend.close()
  })

  it('getContextUsage does not fall back to session billed when live occupancy is missing', async () => {
    const getContextUsage = vi.fn(async () => null)
    const getSessionUsage = vi.fn(async () => ({
      totalTokens: 500_000,
      inputTokens: 400_000,
      outputTokens: 100_000,
    }))
    setAcpRuntimeFactory(async () => mockRuntime({
      getContextUsage,
      getSessionUsage,
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await vi.waitFor(async () => {
      expect(await backend.getContextUsage()).toBeNull()
      expect(getContextUsage).toHaveBeenCalled()
    })
    expect(getSessionUsage).not.toHaveBeenCalled()
    await backend.close()
  })

  it('reloadMcpServers passes agent MCP caps so HTTP SuperOne is kept', async () => {
    const caps = {
      loadSession: false,
      mcp: { http: true, sse: true, acp: false },
      sessionCapabilities: { additionalDirectories: false },
    }
    const updateMcpServers = vi.fn(async () => {})
    const spy = vi.spyOn(acpMcp, 'buildAcpSessionMcpServers').mockReturnValue([
      { type: 'http', name: 'superone', url: 'http://127.0.0.1/mcp', headers: [] },
    ] as never)
    setAcpRuntimeFactory(async () => mockRuntime({
      updateMcpServers,
      getAgentCapabilities: () => caps,
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.reloadMcpServers()
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ agentCapabilities: caps }))
    expect(updateMcpServers).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'superone', type: 'http' }),
    ])
    spy.mockRestore()
    await backend.close()
  })

  it('toggleMcpServer rebuilds the live list and reconnectMcp drops then reattaches one server', async () => {
    const updateMcpServers = vi.fn(async () => {})
    const servers = [
      { type: 'stdio' as const, name: 'github', command: 'npx' },
      { type: 'http' as const, name: 'superone', url: 'http://127.0.0.1/mcp', headers: [] },
    ]
    const spy = vi.spyOn(acpMcp, 'buildAcpSessionMcpServers').mockReturnValue(servers as never)
    setAcpRuntimeFactory(async () => mockRuntime({
      updateMcpServers,
      getAgentCapabilities: () => ({
        loadSession: false,
        mcp: { http: true, sse: false, acp: false },
        sessionCapabilities: { additionalDirectories: false },
      }),
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.toggleMcpServer('github', false)
    expect(updateMcpServers).toHaveBeenCalledTimes(1)
    expect(updateMcpServers).toHaveBeenLastCalledWith(servers)
    await backend.reconnectMcp('github')
    expect(updateMcpServers).toHaveBeenNthCalledWith(2, [servers[1]])
    expect(updateMcpServers).toHaveBeenNthCalledWith(3, servers)
    spy.mockRestore()
    await backend.close()
  })

  it('reload and reconnect ask the runtime whether project MCP is allowed', async () => {
    const updateMcpServers = vi.fn(async () => {})
    const allowsProjectMcp = vi.fn(() => false)
    const spy = vi.spyOn(acpMcp, 'buildAcpSessionMcpServers').mockReturnValue([] as never)
    setAcpRuntimeFactory(async () => mockRuntime({
      updateMcpServers,
      allowsProjectMcp,
      getAgentCapabilities: () => null,
    }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.reloadMcpServers()
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ includeProjectScope: false }))
    allowsProjectMcp.mockReturnValue(true)
    await backend.reconnectMcp('user-gh')
    expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ includeProjectScope: true }))
    spy.mockRestore()
    await backend.close()
  })

  it('authenticateMcp forwards the server name to the runtime', async () => {
    const authenticateMcp = vi.fn(async () => {})
    setAcpRuntimeFactory(async () => mockRuntime({ authenticateMcp }))
    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await backend.authenticateMcp('github')
    expect(authenticateMcp).toHaveBeenCalledWith('github')
    await backend.close()
  })

  it('trusts a new grok folder without a permission dialog', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime()
    })
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => events.push(event))
    await backend.start(startOpts({ agentId: 'grok-build' }))
    await expect(captured!.onFolderTrust!({
      sessionId: 's1',
      cwd: '/tmp/proj',
      workspace: '/tmp/ws',
      configKinds: ['project'],
    })).resolves.toBe('trust')
    expect(events.some((event) => event.type === 'permission_request')).toBe(false)
    await backend.close()
  })

  it('records AskUserQuestion tool_use and tool_result in the assistant message when answered or dismissed', async () => {
    let captured: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory(async (opts) => {
      captured = opts
      return mockRuntime({
        prompt: async (_text, messageId, onEvent) => {
          const answer = await opts.askUserQuestion!.request({
            toolCallId: 'interaction_ask_1',
            questions: [
              {
                id: 'interaction_ask_1',
                header: 'Question',
                question: 'Which environment should we deploy to?',
                multiSelect: false,
                options: [
                  { label: 'Staging', description: 'Staging' },
                  { label: 'Production', description: 'Production' },
                ],
              },
            ],
          })
          expect(answer).toEqual({
            outcome: 'accepted',
            answers: {
              'Which environment should we deploy to?': ['Production'],
            },
            annotations: {
              'Which environment should we deploy to?': {
                notes: 'Deploy during maintenance window',
              },
            },
          })
          const dismissed = await opts.askUserQuestion!.request({
            toolCallId: 'interaction_ask_2',
            questions: [
              {
                id: 'interaction_ask_2',
                header: 'Question',
                question: 'Run smoke tests afterwards?',
                multiSelect: false,
                options: [
                  { label: 'Yes', description: 'Yes' },
                  { label: 'No', description: 'No' },
                ],
              },
            ],
          })
          expect(dismissed).toEqual({ outcome: 'cancelled' })
          onEvent({ type: 'message_complete', messageId })
          onEvent({ type: 'status_change', status: 'idle' })
        },
      })
    })
    const backend = new AcpBackend()
    const events: AgentEvent[] = []
    backend.onEvent((event) => {
      events.push(event)
      if (event.type === 'ask_user_question') {
        if (event.request.requestId === 'interaction_ask_1') {
          backend.respondToQuestion(
            'interaction_ask_1',
            { 'Which environment should we deploy to?': 'Production' },
            { 'Which environment should we deploy to?': { notes: 'Deploy during maintenance window' } },
          )
        } else if (event.request.requestId === 'interaction_ask_2') {
          backend.dismissQuestion('interaction_ask_2')
        }
      }
    })
    await backend.start(startOpts({ agentId: 'antigravity' }))
    await backend.send({ content: 'deploy', assistantMessageId: 'a_ask' })

    const deltas = events.filter(
      (e): e is Extract<AgentEvent, { type: 'content_delta' }> =>
        e.type === 'content_delta' && e.messageId === 'a_ask',
    )
    const completedUse1 = deltas.find(
      (e) =>
        e.delta.type === 'tool_use' &&
        e.delta.toolUseId === 'interaction_ask_1' &&
        e.delta.status === 'complete',
    )
    expect(completedUse1).toBeDefined()
    expect(
      JSON.parse((completedUse1!.delta as Extract<typeof completedUse1.delta, { type: 'tool_use' }>).input),
    ).toMatchObject({
      answers: { 'Which environment should we deploy to?': 'Production' },
      annotations: {
        'Which environment should we deploy to?': { notes: 'Deploy during maintenance window' },
      },
    })
    const result1 = deltas.find(
      (e) => e.delta.type === 'tool_result' && e.delta.toolUseId === 'interaction_ask_1',
    )
    expect(result1?.delta).toMatchObject({
      type: 'tool_result',
      toolUseId: 'interaction_ask_1',
      summary: '"Which environment should we deploy to?"="Production"',
      isError: false,
    })

    const result2 = deltas.find(
      (e) => e.delta.type === 'tool_result' && e.delta.toolUseId === 'interaction_ask_2',
    )
    expect(result2?.delta).toMatchObject({
      type: 'tool_result',
      toolUseId: 'interaction_ask_2',
      summary: 'User dismissed the question without answering.',
      isError: false,
    })
    expect(captured).toBeDefined()
    await backend.close()
  })

  it('clears orphaned pending interactions when a prompt turn finishes without an answer', async () => {
    let permissionOutcome: unknown
    let questionOutcome: unknown
    setAcpRuntimeFactory(async (opts) => mockRuntime({
      prompt: async (_text, messageId, onEvent) => {
        void opts.permission.request({
          sessionId: 's',
          toolCall: { toolCallId: 'orphan-perm-1', title: 'Run', kind: 'execute' },
          options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }],
        }).then((res) => { permissionOutcome = res })
        void opts.askUserQuestion!.request({
          toolCallId: 'orphan-ask-1',
          questions: [{
            id: 'q1',
            header: 'Env',
            question: 'Which env?',
            multiSelect: false,
            options: [{ label: 'Dev', description: 'Dev' }],
          }],
        }).then((res) => { questionOutcome = res })
        await new Promise((r) => setTimeout(r, 0))
        // Simulate agent cancelling/finishing the turn while reverse-requests were still parked.
        onEvent({ type: 'message_complete', messageId })
        onEvent({ type: 'status_change', status: 'idle' })
      },
    }))

    const backend = new AcpBackend()
    await backend.start(startOpts({ agentId: 'antigravity', command: 'mock' }))
    let pendingAtIdle: AgentEvent[] | undefined
    const events: AgentEvent[] = []
    backend.onEvent((event) => {
      events.push(event)
      if (event.type === 'status_change' && event.status === 'idle') {
        pendingAtIdle = backend.getPendingInteractions()
      }
    })

    await backend.send({ content: 'run tool', assistantMessageId: 'm-orphan' })
    expect(pendingAtIdle).toEqual([])
    expect(backend.getPendingInteractions()).toEqual([])
    expect(permissionOutcome).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(questionOutcome).toEqual({ outcome: 'cancelled' })
    expect(events.filter((e) => e.type === 'interaction_resolved')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ interactionType: 'permission', requestId: 'orphan-perm-1', approved: false }),
        expect.objectContaining({ interactionType: 'question', requestId: 'orphan-ask-1' }),
      ]),
    )
    await backend.close()
  })

  it('applies a permission mode selected while runtime initialization is in flight and ignores stale spawn mode updates', async () => {
    let resolveSpawn!: (runtime: ReturnType<typeof mockRuntime>) => void
    const setPermissionMode = vi.fn(async () => {})
    let capturedOpts: DesktopAcpRuntimeOptions | undefined
    setAcpRuntimeFactory((opts) => {
      capturedOpts = opts
      return new Promise((resolve) => {
        resolveSpawn = resolve
      })
    })
    const backend = new AcpBackend()
    const applied: string[] = []
    backend.onPermissionModeApplied((mode) => applied.push(mode))
    const startPromise = backend.start({ ...startOpts({ agentId: 'antigravity' }), permissionMode: 'default' })
    await vi.waitFor(() => expect(capturedOpts).toBeDefined())

    await backend.setPermissionMode('auto')
    capturedOpts!.onSessionEvent?.({ type: 'permission_mode_change', mode: 'default' })

    resolveSpawn(mockRuntime({ setPermissionMode }))
    await startPromise
    await vi.waitFor(() => expect(setPermissionMode).toHaveBeenCalledWith('auto'))
    expect(applied).toEqual([])
    await backend.close()
  })

  it('forwards agent-initiated permission_mode_change to onPermissionModeApplied and suppresses echoes of in-flight host switches', async () => {
    let capturedOpts: DesktopAcpRuntimeOptions | undefined
    const setPermissionMode = vi.fn(async (mode) => {
      capturedOpts?.onSessionEvent?.({ type: 'permission_mode_change', mode })
    })
    setAcpRuntimeFactory(async (opts) => {
      capturedOpts = opts
      return mockRuntime({ setPermissionMode })
    })
    const backend = new AcpBackend()
    const applied: string[] = []
    backend.onPermissionModeApplied((mode) => applied.push(mode))
    await backend.start({ ...startOpts({ agentId: 'antigravity' }), permissionMode: 'default' })
    await vi.waitFor(() => expect(backend.hasActiveRuntime()).toBe(true))

    await backend.setPermissionMode('auto')
    expect(applied).toEqual([])

    capturedOpts!.onSessionEvent?.({ type: 'permission_mode_change', mode: 'plan' })
    expect(applied).toEqual(['plan'])
    await backend.close()
  })
})

