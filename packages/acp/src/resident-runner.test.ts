import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { methods, type AgentContext } from '@agentclientprotocol/sdk'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import type { NodeSessionRecord, TurnRunner } from '@superone/runtime/session'
import { sendDeliveryHarness } from '@superone/runtime/session/send-delivery.test-support'
import { xaiExtWireMethod } from './acp-xai-extensions'
import { createResidentAcpTurnRunner } from './resident-runner'
import { XAI_TASK_BACKGROUNDED, XAI_TASK_COMPLETED } from './xai-state'
import { createTestAcpRuntimeHost } from './testing/acp-runtime-host'
import { fakeAcpAgent as fakeAgent, say, untilCancelled, YOLO_WIRE } from './testing/fake-acp-agent'

function session(overrides: Partial<NodeSessionRecord> = {}): NodeSessionRecord {
  return {
    sessionId: 'session-1',
    projectId: 'project-1',
    harnessId: 'acp-grok',
    providerId: 'acp',
    title: null,
    status: 'streaming',
    transcript: [],
    pendingInteraction: null,
    providerResume: null,
    cwd: '/tmp',
    createdAt: 0,
    updatedAt: 0,
    isPinned: false,
    isHidden: false,
    isUserRenamed: false,
    controllerClientSessionId: null,
    hostActionCapabilityVersion: 0,
    hostActionToolGroups: [],
    alwaysAllowedTools: [],
    ...overrides,
  }
}

function runnerFor(fake: ReturnType<typeof fakeAgent>, agentId = 'grok-build') {
  return createResidentAcpTurnRunner({
    createHost: () => createTestAcpRuntimeHost(),
    resolveLaunch: () => ({ agentId }),
    streamFactory: fake.streamFactory,
  })
}

type TurnInput = Parameters<TurnRunner>[0]

function turn(overrides: Partial<TurnInput> & { events?: AgentEvent[] } = {}): TurnInput {
  const { events, ...rest } = overrides
  return {
    session: session(),
    text: 'hello',
    onDelta: () => {},
    onAgentEvent: (event) => events?.push(event),
    signal: new AbortController().signal,
    ...rest,
  }
}

describe('resident ACP turn runner', () => {
  // Antigravity authentication records the account in SuperOne's home; keep it off the real one.
  let home = ''
  const priorHome = process.env.SUPERONE_HOME
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'resident-acp-'))
    process.env.SUPERONE_HOME = home
  })
  afterAll(() => {
    if (priorHome === undefined) delete process.env.SUPERONE_HOME
    else process.env.SUPERONE_HOME = priorHome
    rmSync(home, { recursive: true, force: true })
  })

  it('keeps one agent process and session across turns', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    const first = await runner(turn({ messageId: 'm1' }))
    const second = await runner(turn({ messageId: 'm2' }))
    expect(fake.state.processes).toBe(1)
    expect(fake.state.newSessions).toHaveLength(1)
    expect(first).toEqual({ finalText: 'echo-1', providerResume: 'acp-session:agent-session-1' })
    expect(second.finalText).toBe('echo-2')
    expect(runner.listActiveRuntimes?.()).toEqual([
      expect.objectContaining({ sessionId: 'session-1', busy: false }),
    ])
    await runner.disposeAll?.()
  })

  it('loads the stored Grok session without replay on a cold start', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    const result = await runner(turn({ session: session({ providerResume: 'acp-session:prior' }) }))
    expect(fake.state.newSessions).toHaveLength(0)
    expect(fake.state.loads[0]).toMatchObject({ sessionId: 'prior', _meta: expect.objectContaining({ noReplay: true }) })
    expect(result.providerResume).toBe('acp-session:prior')
    await runner.disposeAll?.()
  })

  it('resumes after an idle dispose', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    const first = await runner(turn())
    await runner.disposeSession?.('session-1')
    expect(runner.listActiveRuntimes?.()).toEqual([])
    await runner(turn({ session: session({ providerResume: first.providerResume }) }))
    expect(fake.state.processes).toBe(2)
    expect(fake.state.loads[0]).toMatchObject({ sessionId: 'agent-session-1' })
    await runner.disposeAll?.()
  })

  it('opens the turn, stamps the Grok checkpoint and publishes the model catalog', async () => {
    const fake = fakeAgent({ models: true })
    const runner = runnerFor(fake)
    const events: AgentEvent[] = []
    const accepted = vi.fn()
    const resume = vi.fn()
    await runner(turn({ messageId: 'm1', clientMessageId: 'u1', events, onInputAccepted: accepted, onProviderResume: resume }))
    expect(events.slice(0, 2)).toEqual([
      expect.objectContaining({ type: 'message_start', message: expect.objectContaining({ id: 'm1' }) }),
      { type: 'status_change', status: 'streaming' },
    ])
    expect(events).toContainEqual(expect.objectContaining({ type: 'acp_models', selectedModelId: 'm1', agentId: 'grok-build' }))
    expect(events).toContainEqual({ type: 'checkpoint_captured', messageId: 'm1', userMessageId: 'u1', checkpointId: 'u1', resumePointId: 'u1' })
    expect(events).toContainEqual({ type: 'message_complete', messageId: 'm1' })
    expect(accepted).toHaveBeenCalledOnce()
    expect(resume).toHaveBeenCalledWith('acp-session:agent-session-1')
    await runner.disposeAll?.()
  })

  it('carries the session append into Grok rules', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    await runner(turn({ systemPromptAppend: 'Parent says hi' }))
    const meta = fake.state.newSessions[0]?._meta as { rules?: string }
    expect(meta.rules).toContain('<superone-host-context>')
    expect(meta.rules).toContain('Parent says hi')
    await runner.disposeAll?.()
  })

  it('selects the turn model before prompting, and sends no prompt when the agent rejects it', async () => {
    const fake = fakeAgent({ models: true })
    const runner = runnerFor(fake)
    await runner(turn({ model: 'm2' }))
    expect(fake.state.configSets).toEqual([expect.objectContaining({ configId: 'model', value: 'm2' })])
    await runner.disposeAll?.()

    const rejecting = fakeAgent({ models: true, rejectModel: true })
    const failing = runnerFor(rejecting)
    await expect(failing(turn({ model: 'm2' }))).rejects.toThrow()
    expect(rejecting.state.prompts).toHaveLength(0)
    await failing.disposeAll?.()
  })

  it('sends the new permission baseline when the mode changes between turns', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    await runner(turn({ permissionMode: 'default' }))
    await runner(turn({ permissionMode: 'bypassPermissions' }))
    expect(fake.state.processes).toBe(1)
    expect(fake.state.notifications.at(-1)).toEqual({
      method: YOLO_WIRE,
      params: { yolo_mode: true, auto_mode: false, permission_mode: 'always-approve' },
    })
    await runner.disposeAll?.()
  })

  it('restarts an idle agent when the session append changes, resuming its session', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    const first = await runner(turn())
    await runner(turn({ session: session({ providerResume: first.providerResume }), systemPromptAppend: 'new parent' }))
    expect(fake.state.processes).toBe(2)
    expect(fake.state.loads[0]).toMatchObject({ sessionId: 'agent-session-1' })
    await runner.disposeAll?.()
  })

  it('asks the turn controller for permission and returns its decision to the agent', async () => {
    const outcomes: unknown[] = []
    const fake = fakeAgent({
      prompt: async (client, sessionId) => {
        outcomes.push(await client.request(methods.client.session.requestPermission, {
          sessionId,
          toolCall: { toolCallId: 'tc-1', title: 'Run curl', kind: 'execute', rawInput: { command: 'curl x' } },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
          ],
        }))
        return 'end_turn'
      },
    })
    const runner = runnerFor(fake)
    const onPermission = vi.fn(async () => 'deny' as const)
    await runner(turn({ onPermission }))
    expect(onPermission).toHaveBeenCalledWith(expect.objectContaining({ kind: 'permission', toolUseId: 'tc-1' }))
    expect(outcomes).toEqual([{ outcome: { outcome: 'selected', optionId: 'reject' } }])
    await runner.disposeAll?.()
  })

  async function agyPermission(params: Record<string, unknown>, input: Partial<TurnInput> = {}) {
    const outcomes: unknown[] = []
    const fake = fakeAgent({
      prompt: async (client, sessionId) => {
        outcomes.push(await client.request(methods.client.session.requestPermission, { sessionId, ...params } as never))
        return 'end_turn'
      },
    })
    const runner = runnerFor(fake, 'antigravity')
    const events: AgentEvent[] = []
    await runner(turn({ session: session({ harnessId: 'acp-antigravity' }), clientMessageId: 'u1', events, ...input }))
    await runner.disposeAll?.()
    return { outcome: outcomes[0], events }
  }
  const allowReject = [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
  ]

  it('maps an Antigravity permission prompt with its security warning, and stamps no checkpoint', async () => {
    const onPermission = vi.fn(async () => 'deny' as const)
    const { events } = await agyPermission({
      toolCall: { toolCallId: 'tc-1', title: 'Run command', kind: 'execute', rawInput: { command: 'rm -rf build' } },
      options: [{ ...allowReject[0], _meta: { 'agy.security.warning': { message: 'Deletes files' } } }, allowReject[1]],
    }, { onPermission })
    expect(onPermission).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'permission', toolUseId: 'tc-1', decisionReason: expect.stringContaining('Deletes files'),
    }))
    // Antigravity has no rewind, so it gets no checkpoint.
    expect(events.some((event) => event.type === 'checkpoint_captured')).toBe(false)
  })

  it('never lets mode or tool name grant an Antigravity sandbox escape', async () => {
    const onPermission = vi.fn(async () => 'deny' as const)
    await agyPermission({
      toolCall: { toolCallId: 'b-1', title: 'run_command', kind: 'execute', rawInput: { CommandLine: 'curl x', BypassSandbox: true } },
      options: allowReject,
    }, { permissionMode: 'auto', onPermission })
    expect(onPermission).toHaveBeenCalledWith(expect.objectContaining({ toolUseId: 'b-1', requiresHumanApproval: true }))
  })

  it('asks an Antigravity user-input request through the question UI', async () => {
    const onQuestion = vi.fn(async () => ({ 'Pick a color': 'Blue' }))
    const onPermission = vi.fn()
    const { outcome } = await agyPermission({
      toolCall: { toolCallId: 'interaction_q-1', title: 'Pick a color', kind: 'other', rawInput: { questions: [{ question: 'Pick a color' }] } },
      options: [{ optionId: 'red', name: 'Red', kind: 'allow_once' }, { optionId: 'blue', name: 'Blue', kind: 'allow_once' }],
    }, { onQuestion, onPermission })
    expect(onQuestion).toHaveBeenCalled()
    expect(onPermission).not.toHaveBeenCalled()
    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'blue' } })
  })

  it('auto-allows a read-only Antigravity request the way desktop does', async () => {
    const onPermission = vi.fn()
    const { outcome } = await agyPermission({
      toolCall: { toolCallId: 'r-1', title: 'view_file', kind: 'read', rawInput: { AbsolutePath: '/tmp/a' } },
      options: allowReject,
    }, { onPermission })
    expect(onPermission).not.toHaveBeenCalled()
    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
  })

  it('resumes a stored Antigravity session through session/resume', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake, 'antigravity')
    const result = await runner(turn({ session: session({ harnessId: 'acp-antigravity', providerResume: 'acp-session:prior' }) }))
    expect(fake.state.resumes[0]).toMatchObject({ sessionId: 'prior' })
    expect(fake.state.loads).toHaveLength(0)
    expect(result.providerResume).toBe('acp-session:prior')
    await runner.disposeAll?.()
  })

  it('parks x.ai/mcp/elicit on the permission controller', async () => {
    const answers: unknown[] = []
    const fake = fakeAgent({
      prompt: async (client, sessionId) => {
        answers.push(await client.request(xaiExtWireMethod('x.ai/mcp/elicit'), {
          sessionId, serverName: 'github', message: 'Sign in', url: 'https://github.com/login', elicitationId: 'e-1',
        }))
        return 'end_turn'
      },
    })
    const runner = runnerFor(fake)
    const onPermission = vi.fn(async () => 'allow' as const)
    await runner(turn({ onPermission }))
    expect(onPermission).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'permission', requestKind: 'mcp_elicitation', serverName: 'github',
    }))
    expect(answers).toEqual([{ outcome: 'accept' }])
    await runner.disposeAll?.()
  })

  it('cancels an ask_user_question when nobody can answer it', async () => {
    const answers: unknown[] = []
    const fake = fakeAgent({
      prompt: async (client, sessionId) => {
        answers.push(await client.request(xaiExtWireMethod('x.ai/ask_user_question'), {
          sessionId, toolCallId: 'q-1', questions: [{ question: 'Pick', options: [{ label: 'A' }] }],
        }))
        return 'end_turn'
      },
    })
    const runner = runnerFor(fake)
    await runner(turn())
    expect(answers).toEqual([{ outcome: 'cancelled' }])
    await runner.disposeAll?.()
  })

  it('cancels the prompt when the turn is interrupted', async () => {
    const fake = fakeAgent({ prompt: async (_client, _sessionId, state) => untilCancelled(state) })
    const runner = runnerFor(fake)
    const abort = new AbortController()
    const events: AgentEvent[] = []
    const running = runner(turn({ messageId: 'm1', signal: abort.signal, events }))
    await vi.waitFor(() => expect(fake.state.prompts).toHaveLength(1))
    abort.abort()
    await expect(running).rejects.toThrow(/interrupted/)
    expect(fake.state.cancels).toBe(1)
    expect(events).toContainEqual({ type: 'message_interrupted', messageId: 'm1' })
    // The process stays for the next turn.
    expect(runner.listActiveRuntimes?.()).toEqual([expect.objectContaining({ busy: false })])
    await runner.disposeAll?.()
  })

  it('steers the live turn through interject and splits the reply around the steered message', async () => {
    let release: () => void = () => {}
    const fake = fakeAgent({
      prompt: async (client, sessionId) => {
        await say(client, sessionId, 'before ')
        await new Promise<void>((resolve) => { release = resolve })
        return say(client, sessionId, 'after')
      },
    })
    const runner = runnerFor(fake)
    const events: AgentEvent[] = []
    const running = runner(turn({ messageId: 'm1', events }))
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'content_delta', messageId: 'm1' })))
    const delivery = { assertControl: vi.fn(), onInputAccepted: vi.fn(), onConsumed: vi.fn() }
    await runner.steer!(session(), { text: 'also check tests', clientMessageId: 'u2' }, delivery)
    expect(fake.state.interjects).toEqual([expect.objectContaining({ interjectionId: 'u2' })])
    expect(delivery.onInputAccepted).toHaveBeenCalledOnce()
    expect(delivery.onConsumed).toHaveBeenCalledOnce()
    release()
    const result = await running
    const continuation = result.assistantSegments?.[1]?.id
    expect(result.assistantSegments).toEqual([
      { id: 'm1', beforeUserId: 'u2', text: 'before ' },
      { id: continuation, text: 'after' },
    ])
    expect(events).toContainEqual({ type: 'message_complete', messageId: 'm1', metadata: { queuedTurnCount: 1 } })
    expect(events).toContainEqual({ type: 'message_complete', messageId: continuation })
    await runner.disposeAll?.()
  })

  it('refuses to steer when no turn is running', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    await runner(turn())
    await expect(runner.steer!(session(), { text: 'x', clientMessageId: 'u2' },
      { assertControl: () => {}, onInputAccepted: () => {}, onConsumed: () => {} })).rejects.toThrow(/active ACP turn/)
    await runner.disposeAll?.()
  })

  it('emits structured events only, so no text reaches the legacy delta path', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    const events: AgentEvent[] = []
    const onDelta = vi.fn()
    await runner(turn({ messageId: 'm1', events, onDelta }))
    expect(onDelta).not.toHaveBeenCalled()
    expect(events.filter((event) => event.type === 'content_delta')).toHaveLength(1)
    await runner.disposeAll?.()
  })

  it('publishes the Grok prompt suggestion on the ambient path after the turn', async () => {
    const fake = fakeAgent({ suggestion: 'Run the tests' })
    const runner = runnerFor(fake)
    const events: AgentEvent[] = []
    const ambient: AgentEvent[] = []
    await runner(turn({ events, onAmbientEvent: (event) => ambient.push(event) }))
    await vi.waitFor(() => expect(ambient).toContainEqual({ type: 'prompt_suggestion', suggestion: 'Run the tests' }))
    expect(events.some((event) => event.type === 'prompt_suggestion')).toBe(false)
    await runner.disposeAll?.()
  })

  it('starts a new session when the stored one cannot be loaded', async () => {
    const fake = fakeAgent({ rejectLoad: true })
    const runner = runnerFor(fake)
    const result = await runner(turn({ session: session({ providerResume: 'acp-session:gone' }) }))
    expect(fake.state.loads).toHaveLength(1)
    expect(result.providerResume).toBe('acp-session:agent-session-1')
    await runner.disposeAll?.()
  })

  it('starts a new agent after the process exits between turns, resuming its session', async () => {
    const fake = fakeAgent()
    const runner = runnerFor(fake)
    const first = await runner(turn())
    fake.state.kill()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await runner(turn({ session: session({ providerResume: first.providerResume }) }))
    expect(fake.state.processes).toBe(2)
    expect(fake.state.loads[0]).toMatchObject({ sessionId: 'agent-session-1' })
    await runner.disposeAll?.()
  })

  it('fails the turn when the agent dies mid-prompt, and the next turn starts a new agent', async () => {
    let dies = true
    const fake = fakeAgent({
      prompt: async (client, sessionId, state) => {
        if (!dies) return say(client, sessionId, 'back')
        state.kill()
        return new Promise<string>(() => {})
      },
    })
    const runner = runnerFor(fake)
    const events: AgentEvent[] = []
    const first = runner(turn({ messageId: 'm1', events }))
    await expect(first).rejects.toThrow()
    expect(events).toContainEqual(expect.objectContaining({ type: 'message_error', messageId: 'm1' }))
    dies = false
    const second = await runner(turn({ session: session({ providerResume: 'acp-session:agent-session-1' }) }))
    expect(fake.state.processes).toBe(2)
    expect(second.finalText).toBe('back')
    await runner.disposeAll?.()
  })

  it('leaves the reply whole when the agent refuses a steer', async () => {
    let release: () => void = () => {}
    const fake = fakeAgent({
      rejectInterject: true,
      prompt: async (client, sessionId) => {
        await say(client, sessionId, 'before ')
        await new Promise<void>((resolve) => { release = resolve })
        return say(client, sessionId, 'after')
      },
    })
    const runner = runnerFor(fake)
    const events: AgentEvent[] = []
    const running = runner(turn({ messageId: 'm1', events }))
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'content_delta', messageId: 'm1' })))
    const delivery = { assertControl: vi.fn(), onInputAccepted: vi.fn(), onConsumed: vi.fn() }
    await expect(runner.steer!(session(), { text: 'x', clientMessageId: 'u2' }, delivery)).rejects.toThrow()
    expect(delivery.onConsumed).not.toHaveBeenCalled()
    release()
    const result = await running
    expect(result.assistantSegments).toBeUndefined()
    expect(result.finalText).toBe('before after')
    expect(events.filter((event) => event.type === 'message_start')).toHaveLength(1)
    await runner.disposeAll?.()
  })

  it('routes ask_user_question and exit_plan_mode to the turn controller', async () => {
    const answers: unknown[] = []
    const fake = fakeAgent({
      prompt: async (client, sessionId) => {
        answers.push(await client.request(xaiExtWireMethod('x.ai/ask_user_question'), {
          sessionId, toolCallId: 'q-1', questions: [{ question: 'Pick one?' }],
        }))
        answers.push(await client.request(xaiExtWireMethod('x.ai/exit_plan_mode'), {
          sessionId, toolCallId: 'p-1', planContent: '# Plan',
        }))
        return 'end_turn'
      },
    })
    const runner = runnerFor(fake)
    const onQuestion = vi.fn(async () => ({
      answers: { 'Pick one?': 'A' },
      annotations: { 'Pick one?': { notes: 'Selected from the remote UI' } },
    }))
    const onPlan = vi.fn(async () => ({ decision: 'approve' as const }))
    await runner(turn({ onQuestion, onPlan }))
    expect(onQuestion).toHaveBeenCalledWith(expect.objectContaining({ kind: 'question', interactionId: 'q-1' }))
    expect(onPlan).toHaveBeenCalledWith(expect.objectContaining({ kind: 'plan', interactionId: 'p-1' }))
    expect(answers).toEqual([
      { outcome: 'accepted', answers: { 'Pick one?': ['A'] }, annotations: { 'Pick one?': { notes: 'Selected from the remote UI' } } },
      { outcome: 'approved' },
    ])
    await runner.disposeAll?.()
  })

  it('holds the session in background while a background Bash task outlives the turn', async () => {
    let agentClient: AgentContext | null = null
    let agentSessionId = ''
    const fake = fakeAgent({
      prompt: async (client, sessionId) => {
        agentClient = client
        agentSessionId = sessionId
        await client.notify(XAI_TASK_BACKGROUNDED, {
          sessionId, tool_call_id: 'bash-tool', task_id: 'bash-1', command: 'sleep 1200', description: 'wait', output_file: '/tmp/bash-1.log',
        })
        return say(client, sessionId, 'started')
      },
    })
    const runner = runnerFor(fake)
    const events: AgentEvent[] = []
    const ambient: AgentEvent[] = []
    await runner(turn({ events, onAmbientEvent: (event) => ambient.push(event) }))
    const statuses = (list: AgentEvent[]) => list.filter((event) => event.type === 'status_change')
    expect(statuses(events).at(-1)).toEqual({ type: 'status_change', status: 'background' })

    await agentClient!.notify(XAI_TASK_COMPLETED, {
      sessionId: agentSessionId, task_snapshot: { task_id: 'bash-1', completed: true, exit_code: 0 },
    })
    await vi.waitFor(() => expect(statuses(ambient).at(-1)).toEqual({ type: 'status_change', status: 'idle' }))
    await runner.disposeAll?.()
  })

  it('fails closed without an agent command', async () => {
    const runner = createResidentAcpTurnRunner({
      createHost: () => createTestAcpRuntimeHost(),
      resolveLaunch: () => null,
    })
    await expect(runner(turn())).rejects.toThrow(/ACP agent command not configured/)
  })
})

describe('resident ACP runner input delivery', () => {
  function failingAgent() {
    const flags = { sessionFails: false, promptFails: false }
    const fake = fakeAgent({
      prompt: async (client, sessionId, state) => {
        // session/prompt went out; the agent process died before answering.
        if (flags.promptFails) {
          state.kill()
          return new Promise<string>(() => {})
        }
        return say(client, sessionId, 'done')
      },
    })
    const streamFactory: typeof fake.streamFactory = async () => {
      if (flags.sessionFails) throw new Error('session/new failed: agent not authenticated')
      return fake.streamFactory()
    }
    const runner = createResidentAcpTurnRunner({
      createHost: () => createTestAcpRuntimeHost(),
      resolveLaunch: () => ({ agentId: 'grok-build' }),
      streamFactory,
    })
    return { flags, state: fake.state, h: sendDeliveryHarness(runner, 'acp-grok', '/tmp') }
  }

  it('keeps a message whose session never opened retryable, and runs its resend', async () => {
    const { flags, state, h } = failingAgent()
    flags.sessionFails = true
    const failed = await h.send('u1')
    expect(state.prompts).toHaveLength(0)
    expect(failed.status).toBe('idle')
    expect(h.failureOf(failed, 'u1')?.error).toMatch(/session\/new failed/)

    flags.sessionFails = false
    const answered = await h.send('u1')
    expect(state.prompts).toHaveLength(1)
    expect(h.failureOf(answered, 'u1')).toBeUndefined()
    expect(h.lastAssistantText(answered)).toBe('done')
  })

  it('holds a message whose prompt was sent before the agent failed', async () => {
    const { flags, state, h } = failingAgent()
    flags.promptFails = true
    const failed = await h.send('u1')
    expect(failed.status).toBe('error')
    expect(h.failureOf(failed, 'u1')).toBeUndefined()

    flags.promptFails = false
    await h.send('u1')
    expect(state.prompts).toHaveLength(1)
  })
})
