import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AgentEvent } from '@superone/shared/agent-types'
import { DeepseekRuntime, type DeepseekAgentHandle } from './runtime'
import { SUPERONE_SYSTEM_PROMPT_APPEND } from '@superone/shared/superone-system-prompt'
import { TEST_PRESET_OPTIONS } from './test-presets'

/**
 * Scripted adapter keyed on the whole message list — not the last message:
 * dsh appends a runtime-context snapshot after the user prompt, so the tail is
 * never the caller's text.
 */
class MockAdapter extends LlmAdapter {
  /** Every request's message list, serialized, oldest first. */
  readonly requests: string[] = []
  /** Every request's whole options, serialized — the system prompt included. */
  readonly systems: string[] = []

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    expect(JSON.stringify(options)).toContain(JSON.stringify(SUPERONE_SYSTEM_PROMPT_APPEND).slice(1, -1))
    const allText = JSON.stringify(options.messages)
    this.requests.push(allText)
    this.systems.push(JSON.stringify(options))
    if (allText.includes('"role":"tool"')) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'tool done' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'tool done' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (allText.includes('TOOL')) {
      const id = `call-${randomUUID().slice(0, 8)}`
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: id as never, name: 'ping', argumentsDelta: '{}' }
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: id as never, name: 'ping', arguments: '{}' },
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'hello ' }
    yield { type: 'text-delta', index: 0, text: 'world' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'hello world' } }
    yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  override providerInfo(provider: string) {
    return { id: provider, name: 'Mock' }
  }

  override async listModels(provider: string) {
    return [{ provider, id: 'mock-1', name: 'Mock One' }]
  }

  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: 'Mock One', context: { contextWindow: 1000 } }
  }
}

async function bootRuntime(opts?: { onApproval?: () => Promise<'allowed-once' | 'rejected' | 'cancelled'> }) {
  const runtime = await DeepseekRuntime.create({ ...TEST_PRESET_OPTIONS,
    persona: 'test agent',
    ...(opts?.onApproval ? { onApproval: opts.onApproval } : {}),
  })
  const ctx = runtime.context as unknown as {
    llm: { registerAdapter(providers: string[], adapter: LlmAdapter): void }
    tools: { register(definition: unknown): () => void }
    on(event: string, handler: (...args: never[]) => unknown): () => void
  }
  const model = new MockAdapter()
  ctx.llm.registerAdapter(['mock'], model)
  return { runtime, ctx, model }
}

async function runTurn(
  runtime: DeepseekRuntime,
  events: AgentEvent[],
  text: string,
  existing?: DeepseekAgentHandle,
): Promise<DeepseekAgentHandle> {
  const agent = existing ?? await runtime.createAgent({
    sessionId: randomUUID(),
    cwd: process.cwd(),
    provider: 'mock',
    model: 'mock-1',
    onEvent: (event) => events.push(event),
  })
  agent.sendText(text)
  // whenIdle resolves at driver quiescence — after turn/end and status idle.
  await new Promise((resolve) => setTimeout(resolve, 50))
  await agent.whenIdle()
  return agent
}

describe('deepseek runtime end-to-end (mock adapter)', () => {
  it('preserves configured model display names in the live catalog', async () => {
    const runtime = await DeepseekRuntime.create({ ...TEST_PRESET_OPTIONS,
      persona: 'test agent',
      credentialLookup: () => 'test-key-not-used',
      deepseekAdapter: {
        models: [
          { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', contextWindow: 128_000 },
          { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', contextWindow: 128_000 },
        ],
      },
    })

    await expect(runtime.listModels()).resolves.toEqual([
      expect.objectContaining({ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }),
      expect.objectContaining({ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }),
    ])

    await runtime.dispose()
  })

  it('carries each model’s reasoning efforts, which the advisory listing omits', async () => {
    const runtime = await DeepseekRuntime.create({ ...TEST_PRESET_OPTIONS,
      persona: 'test agent',
      credentialLookup: () => 'test-key-not-used',
      deepseekAdapter: { models: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] },
    })

    const [model] = await runtime.listModels()
    // `ctx.llm.listModels` never carries these — they only exist on the exact
    // route resolved by the owning adapter, which is the whole point of the
    // second call this method makes.
    expect(model.reasoningEfforts).toEqual(['off', 'low', 'high', 'max'])
    expect(model.defaultReasoningEffort).toBe('high')

    await runtime.dispose()
  })

  it('advertises only `off` when the deployment disables thinking', async () => {
    const runtime = await DeepseekRuntime.create({ ...TEST_PRESET_OPTIONS,
      persona: 'test agent',
      credentialLookup: () => 'test-key-not-used',
      deepseekAdapter: {
        models: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }],
        thinking: 'disabled',
      },
    })

    const [model] = await runtime.listModels()
    expect(model.reasoningEfforts).toEqual(['off'])

    await runtime.dispose()
  })

  it('keeps a model whose route will not resolve, minus its efforts', async () => {
    const { runtime, ctx } = await bootRuntime()
    // The mock adapter lists `mock-1` but this stub refuses to resolve it —
    // an unknown capability must cost the model its efforts, not its seat in
    // the picker.
    const llm = ctx.llm as unknown as {
      resolveModelInfo(provider: string, model: string): Promise<unknown>
    }
    llm.resolveModelInfo = () => Promise.reject(new Error('adapter offline'))

    await expect(runtime.listModels()).resolves.toEqual([
      expect.objectContaining({ id: 'mock-1', reasoningEfforts: [] }),
    ])

    await runtime.dispose()
  })

  it('streams a text turn as message_start → deltas → usage → message_complete', async () => {
    const { runtime } = await bootRuntime()
    const events: AgentEvent[] = []
    const agent = await runTurn(runtime, events, 'hi there')

    const types = events.map((event) => event.type)
    expect(types).toContain('message_start')
    expect(types).toContain('content_delta')
    expect(types).toContain('message_usage')
    expect(types).toContain('message_complete')
    const messageStart = events.find((event) => event.type === 'message_start')
    expect(messageStart?.type === 'message_start' ? messageStart.message.providerId : undefined).toBe('dsh')
    // The context ring feeds off this pair (shared usage reducer contract).
    const usage = events.find((event) => event.type === 'message_usage')
    expect(usage && 'contextTokens' in usage ? usage.contextTokens : undefined).toBeGreaterThan(0)
    const text = events
      .filter((event) => event.type === 'content_delta')
      .map((event) => (event.delta.type === 'text' ? event.delta.text : ''))
      .join('')
    expect(text).toBe('hello world')
    expect(types.indexOf('message_start')).toBeLessThan(types.indexOf('message_complete'))

    await agent.dispose()
    await runtime.dispose()
  })

  it('sends a session system prompt append to that session only', async () => {
    const { runtime, model } = await bootRuntime()
    const append = 'You are the reviewer. Never edit files.'
    const withAppend = await runtime.createAgent({
      sessionId: randomUUID(),
      cwd: process.cwd(),
      provider: 'mock',
      model: 'mock-1',
      systemPromptAppend: append,
      onEvent: () => {},
    })
    await runTurn(runtime, [], 'first', withAppend)
    const plain = await runTurn(runtime, [], 'second')

    const [first, second] = model.systems
    expect(first).toContain(append)
    // Scoped to the agent: a sibling on the same tree keeps the host prompt alone.
    expect(second).toContain(SUPERONE_SYSTEM_PROMPT_APPEND.slice(0, 40))
    expect(second).not.toContain(append)

    await withAppend.dispose()
    await plain.dispose()
    await runtime.dispose()
  })

  it('runs a guarded tool call through the approval seam and maps tool blocks', async () => {
    let approvalAsked = false
    const { runtime, ctx } = await bootRuntime({
      onApproval: async () => {
        approvalAsked = true
        return 'allowed-once'
      },
    })
    let toolRan = false
    ctx.tools.register({
      name: 'ping',
      description: 'Reply pong.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'string' },
        render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }],
      },
      async execute() {
        toolRan = true
        return 'pong'
      },
    })
    ctx.on('tools/pre-execute', (async (exec: { name: string }, next: () => Promise<unknown>) => {
      if (exec.name === 'ping') return { kind: 'ask', reason: 'test approval' }
      return next()
    }) as never)

    const events: AgentEvent[] = []
    const agent = await runTurn(runtime, events, 'please TOOL now')

    expect(approvalAsked).toBe(true)
    expect(toolRan).toBe(true)
    const toolUse = events.find(
      (event) => event.type === 'content_delta' && event.delta.type === 'tool_use',
    )
    const toolResult = events.find(
      (event) => event.type === 'content_delta' && event.delta.type === 'tool_result',
    )
    expect(toolUse).toBeDefined()
    expect(toolResult).toBeDefined()
    // The tool forces a second model round trip, and dsh opens a step for it.
    // That is invisible to the user: one thing was asked, so one bubble with
    // one token footer answers it.
    expect(events.filter((event) => event.type === 'message_start')).toHaveLength(1)
    expect(events.filter((event) => event.type === 'message_complete')).toHaveLength(1)
    expect(toolUse?.type === 'content_delta' ? toolUse.messageId : undefined)
      .toBe(toolResult?.type === 'content_delta' ? toolResult.messageId : 'unmatched')

    await agent.dispose()
    await runtime.dispose()
  })

  it('steers a running turn into its next step without a second turn', async () => {
    const { runtime, ctx, model } = await bootRuntime()
    let release!: () => void
    const toolStarted = new Promise<void>((started) => {
      ctx.tools.register({
        name: 'ping',
        description: 'Reply pong.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: {
          schema: { type: 'string' },
          render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }],
        },
        async execute() {
          started()
          await new Promise<void>((resolve) => { release = resolve })
          return 'pong'
        },
      })
    })
    const events: AgentEvent[] = []
    const agent = await runtime.createAgent({
      sessionId: randomUUID(),
      cwd: process.cwd(),
      provider: 'mock',
      model: 'mock-1',
      onEvent: (event) => events.push(event),
    })

    await agent.sendText('please TOOL now')
    await toolStarted
    await agent.steerText('STEERED aside')
    release()
    await new Promise((resolve) => setTimeout(resolve, 50))
    await agent.whenIdle()

    // The tool was not cancelled, and the step after it carried the steer.
    expect(model.requests).toHaveLength(2)
    expect(model.requests[1]).toContain('STEERED aside')
    expect(model.requests[1]).toContain('pong')
    expect(events.filter((event) => event.type === 'message_start')).toHaveLength(1)

    await agent.dispose()
    await runtime.dispose()
  })

  it('maps user cancel onto message_interrupted', async () => {
    const { runtime, ctx } = await bootRuntime()
    // Slow adapter route so cancel lands mid-stream.
    ctx.llm.registerAdapter(['slow'], new (class extends MockAdapter {
      override async *stream(): AsyncIterable<StreamChunk> {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        for (let i = 0; i < 50; i++) {
          yield { type: 'text-delta', index: 0, text: `t${i} ` }
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    })())

    const events: AgentEvent[] = []
    let sawStart!: () => void
    const started = new Promise<void>((resolve) => {
      sawStart = resolve
    })
    const agent = await runtime.createAgent({
      sessionId: randomUUID(),
      cwd: process.cwd(),
      provider: 'slow',
      model: 'mock-1',
      onEvent: (event) => {
        events.push(event)
        if (event.type === 'message_start') sawStart()
      },
    })
    agent.sendText('go')
    // Cancel only after the turn is in-flight. A fixed sleep races the
    // adapter under parallel load and cancel becomes a no-op.
    await started
    agent.cancel()
    await agent.whenIdle()

    expect(events.map((event) => event.type)).toContain('message_interrupted')

    await agent.dispose()
    await runtime.dispose()
  })
})

describe('runtime disposal', () => {
  /**
   * `dispose()` must actually tear the embedded tree down.
   *
   * This is a regression test for a REAL no-op, not a hypothetical one: the
   * teardown used to read `(root as Context & { stop?(): Promise<void> }).stop?.()`,
   * and nothing in the pinned tree ever mixes a `stop` onto a context. The
   * hand-written optional member made a method that does not exist look
   * deliberate and `?.` swallowed the miss, so every `dispose()` left the whole
   * tree — timers, loader entries, sessions — running.
   *
   * The assertion is deliberately behavioural rather than a spy on
   * `fiber.dispose`: a disposed Cordis context refuses to resolve its required
   * services, so a call that goes through the bridge is the observable that
   * distinguishes a torn-down tree from a live one. With the old no-op this
   * resolves `[]` instead of rejecting.
   */
  it('releases the tree, so bridge-backed calls no longer resolve services', async () => {
    const runtime = await DeepseekRuntime.create({ ...TEST_PRESET_OPTIONS, persona: 'test agent' })
    await expect(runtime.listModels()).resolves.toEqual([])

    await runtime.dispose()

    await expect(runtime.listModels()).rejects.toThrow(/inactive context/)
  }, 30000)

  it('mounts piAiProviders and updates them dynamically without restarting', async () => {
    const runtime = await DeepseekRuntime.create({
      ...TEST_PRESET_OPTIONS,
      persona: 'test agent',
      credentialLookup: (ref) => (ref === 'SUPERONE_CRED_6331' ? 'sk-test' : undefined),
      piAiProviders: {
        'superone-c1': {
          displayName: 'OpenAI (Work)',
          apiKeyEnv: 'SUPERONE_CRED_6331',
          api: 'openai-completions',
          baseURL: 'https://api.openai.com/v1',
          models: [{ id: 'gpt-4o', name: 'GPT-4o', input: ['text'] }],
        },
      },
    })

    const initial = await runtime.listModels('superone-c1')
    expect(initial.map((m) => ({ provider: m.provider, id: m.id, name: m.name }))).toEqual([
      { provider: 'superone-c1', id: 'gpt-4o', name: 'GPT-4o' },
    ])

    await runtime.configurePiAiProviders({
      'superone-c1': {
        displayName: 'OpenAI (Work)',
        apiKeyEnv: 'SUPERONE_CRED_6331',
        api: 'openai-completions',
        baseURL: 'https://api.openai.com/v1',
        models: [{ id: 'gpt-5', name: 'GPT-5', input: ['text', 'image'] }],
      },
    })

    const updated = await runtime.listModels('superone-c1')
    expect(updated.map((m) => ({ provider: m.provider, id: m.id, name: m.name }))).toEqual([
      { provider: 'superone-c1', id: 'gpt-5', name: 'GPT-5' },
    ])

    await runtime.dispose()
  }, 30000)
})

describe('deepseek runtime skill catalog', () => {
  it('lists project skills for the / menu and injects one sent as /name', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-skills-'))
    const skillName = `probe-${randomUUID().slice(0, 8)}`
    mkdirSync(join(cwd, '.dsh', 'skills', skillName), { recursive: true })
    writeFileSync(join(cwd, '.dsh', 'skills', skillName, 'SKILL.md'),
      `---\nname: ${skillName}\ndescription: Probe skill description\n---\n\nPROBE_SKILL_BODY_MARKER\n`)
    const { runtime, model } = await bootRuntime()
    try {
      const events: AgentEvent[] = []
      const agent = await runtime.createAgent({
        sessionId: randomUUID(), cwd, provider: 'mock', model: 'mock-1', onEvent: (event) => events.push(event),
      })
      const skills = await runtime.userSkills(agent.sessionId)
      expect(skills).toContainEqual({ name: skillName, description: 'Probe skill description', argumentHint: '', isSkill: true })

      await runTurn(runtime, events, `/${skillName} please`, agent)
      expect(model.requests.at(-1)).toContain('PROBE_SKILL_BODY_MARKER')
      await agent.dispose()
    } finally {
      await runtime.dispose()
      rmSync(cwd, { recursive: true, force: true })
    }
  }, 30000)

  it('signals catalog changes without a read triggering one', async () => {
    const { runtime } = await bootRuntime()
    try {
      const agent = await runtime.createAgent({
        sessionId: randomUUID(), cwd: process.cwd(), provider: 'mock', model: 'mock-1', onEvent: () => {},
      })
      let changes = 0
      const stop = runtime.onSkillsChange(() => { changes += 1 })
      await runtime.userSkills(agent.sessionId)
      expect(changes).toBe(0)

      const skills = runtime.context.get('skills')!
      const name = `runtime-${randomUUID().slice(0, 8)}`
      skills.register({ name, description: 'Registered at runtime', content: 'body', source: 'runtime' })
      expect(changes).toBeGreaterThan(0)
      expect((await runtime.userSkills(agent.sessionId)).map((skill) => skill.name)).toContain(name)

      stop()
      await agent.dispose()
    } finally {
      await runtime.dispose()
    }
  }, 30000)

  it('returns no skills for an unknown session', async () => {
    const { runtime } = await bootRuntime()
    try {
      expect(await runtime.userSkills('missing')).toEqual([])
    } finally {
      await runtime.dispose()
    }
  }, 30000)
})
