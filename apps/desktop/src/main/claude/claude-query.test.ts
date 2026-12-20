import { PNG_ATTACHMENT } from '@superone/shared/test-fixtures/attachments'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, SendMessageRequest } from '@superone/shared/agent-types'
import type { MessageBridge } from '../agent/message-bridge'

const state = vi.hoisted(() => ({
  messages: [] as Array<Record<string, unknown>>,
  error: null as unknown,
  queryMock: vi.fn(),
}))

state.queryMock.mockImplementation((input: Record<string, unknown>) => {
  void input
  const messages = [...state.messages]
  const error = state.error
  return {
    async *[Symbol.asyncIterator]() {
      for (const msg of messages) {
        yield msg
      }
      if (error) throw error
    },
  }
})

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: state.queryMock,
  createSdkMcpServer: vi.fn(() => ({ type: 'sdk', name: 'superone', instance: {} })),
}))

vi.mock('../logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('./claude-binary', () => ({
  resolveSdkClaudeBinary: () => '/mock/claude',
}))

vi.mock('../harness/resolve-runtime', () => ({
  resolveHarnessRuntime: () => '/mock/claude',
  tryResolveHarnessRuntime: () => '/mock/claude',
  HarnessNotReadyError: class HarnessNotReadyError extends Error {
    code = 'HARNESS_NOT_READY' as const
  },
  isHarnessNotReadyError: (err: unknown) =>
    typeof err === 'object' && err !== null && (err as { code?: string }).code === 'HARNESS_NOT_READY',
}))

vi.mock('../agent/event-trace', () => ({
  trace: vi.fn(),
}))


vi.mock('../mcp/superone-mcp-server', () => ({
  createSuperoneMcpServer: vi.fn(() => ({ type: 'sdk', name: 'superone', instance: {} })),
}))

import { STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES } from '@superone/shared/superone-host-owned-tools'
import {
  buildUserMessage,
  buildClaudeOptions,
  createSessionQuery,
  denySubagentSessionRename,
  iterateMessages,
  isResumeDropsTurnRefusal,
  RESUME_DROPS_TURN_REFUSAL_PREFIX,
} from './claude-query'
import log from '../logger'

beforeEach(() => {
  state.messages = []
  state.error = null
  state.queryMock.mockClear()
  vi.mocked(log.error).mockClear()
})

describe('buildClaudeOptions resume truncation', () => {
  it('registers the subagent session-rename authorization hook', () => {
    const options = buildClaudeOptions({ projectPath: '/repo', cwd: '/repo' })
    expect(options.hooks?.PreToolUse?.[0]).toMatchObject({ hooks: [denySubagentSessionRename], onFailure: 'block' })
  })

  it('passes resumeSessionAt and resumeDropsTurn through to SDK options', () => {
    const options = buildClaudeOptions({
      superoneSessionId: 's1',
      projectPath: '/repo',
      cwd: '/repo',
      permissionMode: 'default',
      resume: 'sess-1',
      resumeSessionAt: 'kept-uuid',
      resumeDropsTurn: 'drop-uuid',
    })
    expect(options.resume).toBe('sess-1')
    expect(options.resumeSessionAt).toBe('kept-uuid')
    expect(options.resumeDropsTurn).toBe('drop-uuid')
  })
})

describe('Claude terminal SDK exceptions', () => {
  it('retains the structured startup failure when the SDK throws after its error result', async () => {
    state.messages = [{ type: 'result', subtype: 'error_during_execution', is_error: true,
      startup_failure_reason: 'config_file_invalid', errors: ['Restore the damaged configuration from backup'] }]
    state.error = new Error('Claude Code returned an error result: Restore the damaged configuration from backup')
    const events: AgentEvent[] = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default' }, event => events.push(event),
      () => 'startup-turn', () => Date.now(), () => false,
    )
    await handle.iterationDone
    expect(events.filter(event => event.type === 'message_error')).toEqual([expect.objectContaining({
      errorInfo: expect.objectContaining({ startupFailureReason: 'config_file_invalid', raw: 'Restore the damaged configuration from backup' }),
    })])
    expect(events.at(-1)).toEqual({ type: 'status_change', status: 'idle' })
  })
})

describe('buildClaudeOptions permissionMode', () => {
  it("passes permissionMode: 'auto' through to SDK options", () => {
    const options = buildClaudeOptions({
      projectPath: '/repo',
      cwd: '/repo',
      permissionMode: 'auto',
    })
    expect(options.permissionMode).toBe('auto')
    expect(options.allowDangerouslySkipPermissions).toBe(true)
  })

  it('withholds Claude timer tools only when SuperOne owns scheduling', () => {
    expect(buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', schedulingProvider: 'native' }).disallowedTools).toBeUndefined()
    expect(buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', schedulingProvider: 'superone' }).disallowedTools)
      .toEqual(['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'])
  })

  it('always enables allowDangerouslySkipPermissions so bypass can be toggled in place via setPermissionMode', () => {
    expect(buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', permissionMode: 'bypassPermissions' }).allowDangerouslySkipPermissions).toBe(true)
    expect(buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', permissionMode: 'default' }).allowDangerouslySkipPermissions).toBe(true)
    expect(buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', permissionMode: 'dontAsk' }).allowDangerouslySkipPermissions).toBe(true)
    expect(buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', permissionMode: 'plan' }).allowDangerouslySkipPermissions).toBe(true)
  })

  it('turns off the permission prompt surface only for unattended (automation) sessions', () => {
    const base = { projectPath: '/repo', cwd: '/repo', permissionMode: 'auto' as const }
    expect(buildClaudeOptions({ ...base, unattended: true }).permissionPrompts).toBe('none')
    // Attended sessions keep the default (host answers) — the key stays absent so a
    // caller override via `options` is not clobbered.
    expect('permissionPrompts' in buildClaudeOptions(base)).toBe(false)
  })

  it('asks when auto mode cannot check only when the preference is on and a person answers', () => {
    const base = { projectPath: '/repo', cwd: '/repo', permissionMode: 'auto' as const }
    expect(buildClaudeOptions({ ...base, askWhenAutoModeCannotCheck: true }).askWhenAutoModeCannotCheck).toBe(true)
    expect('askWhenAutoModeCannotCheck' in buildClaudeOptions({ ...base, askWhenAutoModeCannotCheck: true, unattended: true })).toBe(false)
    expect('askWhenAutoModeCannotCheck' in buildClaudeOptions(base)).toBe(false)
  })
})

describe('buildClaudeOptions settingsEnv', () => {
  const base = { projectPath: '/repo', cwd: '/repo', permissionMode: 'default' as const }

  it('mirrors provider env into the flag-settings layer so settings-file env blocks cannot override it', () => {
    const options = buildClaudeOptions({
      ...base,
      env: { ...process.env, ANTHROPIC_BASE_URL: 'https://proxy.example.com' },
      settingsEnv: { ANTHROPIC_BASE_URL: 'https://proxy.example.com' },
    })
    expect(options.settings).toEqual({ env: { ANTHROPIC_BASE_URL: 'https://proxy.example.com' }, bashEditDiffEnabled: true })
    // Files still load: the override is a layer above them, not a replacement.
    expect(options.settingSources).toEqual(['user', 'project', 'local'])
  })

  it('sends no env layer when the provider forces no env, so user files apply untouched', () => {
    expect(buildClaudeOptions(base).settings).toEqual({ bashEditDiffEnabled: true })
  })

  it('asks for Ultracode through the flag settings layer only when it is on', () => {
    expect(buildClaudeOptions({ ...base, ultracode: true }).settings).toEqual({ bashEditDiffEnabled: true, ultracode: true })
    expect(buildClaudeOptions({ ...base, ultracode: false }).settings).toEqual({ bashEditDiffEnabled: true })
  })

  it('always enables the Bash working-tree diff: the CLI only defaults it on in auto mode', () => {
    expect(buildClaudeOptions({ ...base, permissionMode: 'acceptEdits' }).settings).toMatchObject({ bashEditDiffEnabled: true })
  })

  it('delivers inline settings over initialize instead of argv', () => {
    expect(buildClaudeOptions(base).settingsDelivery).toBe('initialize')
  })
})

describe('buildClaudeOptions model', () => {
  const MAPPED_ENV = {
    ANTHROPIC_BASE_URL: 'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'qwen3.8-max',
  }

  it('drops the alias [1m] when a provider slot mapping is live', () => {
    // Otherwise Claude Code substitutes the slot and keeps the suffix, sending
    // `qwen3.8-max[1m]` — a model no mapped provider serves (404).
    const options = buildClaudeOptions({
      superoneSessionId: 's1',
      projectPath: '/repo',
      cwd: '/repo',
      permissionMode: 'default',
      model: 'opus[1m]',
      env: MAPPED_ENV,
    })
    expect(options.model).toBe('opus')
  })

  it('keeps the alias [1m] when talking to the official endpoint', () => {
    const options = buildClaudeOptions({
      superoneSessionId: 's1',
      projectPath: '/repo',
      cwd: '/repo',
      permissionMode: 'default',
      model: 'opus[1m]',
    })
    expect(options.model).toBe('opus[1m]')
  })
})

describe('buildClaudeOptions allowedTools', () => {
  it('pre-allows every statically host-owned SuperOne tool so auto mode never classifies them', () => {
    const allowed = buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', permissionMode: 'auto' }).allowedTools
    expect(allowed).toEqual([...STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES])
    // Tools whose approval is raised by our own executor must not depend on the classifier.
    expect(allowed).toContain('mcp__superone__session_collab_request')
    expect(allowed).toContain('mcp__superone__config_apply')
    expect(allowed).toContain('mcp__superone__miniapp_call')
  })

  it('omits feature-gated computer_* so the list stays valid for any warm session', () => {
    const allowed = buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', permissionMode: 'auto' }).allowedTools ?? []
    // computer_memory_* is a static builtin. computer_apps / snapshot / act / …
    // are feature-gated and must not ride a warm session spawned with the flag off.
    expect(allowed).toContain('mcp__superone__computer_memory_read')
    expect(allowed).toContain('mcp__superone__computer_memory_write')
    expect(allowed.some((name) =>
      name.startsWith('mcp__superone__computer_') && !name.startsWith('mcp__superone__computer_memory_'),
    )).toBe(false)
  })
})

describe('session_rename subagent guard (PreToolUse hook)', () => {
  const getHook = () => {
    const options = buildClaudeOptions({ projectPath: '/repo', cwd: '/repo', permissionMode: 'auto' })
    const hook = options.hooks?.PreToolUse?.[0]?.hooks?.[0]
    if (!hook) throw new Error('PreToolUse hook not wired')
    return hook
  }
  const run = (input: Record<string, unknown>) =>
    getHook()({ session_id: 's', transcript_path: '/t', cwd: '/repo', hook_event_name: 'PreToolUse', tool_input: {}, tool_use_id: 'toolu_1', ...input } as Parameters<ReturnType<typeof getHook>>[0], 'toolu_1', { signal: new AbortController().signal })

  it('denies session_rename when the call originates from a subagent (agent_id present)', async () => {
    const out = await run({ tool_name: 'mcp__superone__session_rename', agent_id: 'agent-task-1' })
    expect((out as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision).toBe('deny')
  })

  it('allows session_rename from the main thread (no agent_id)', async () => {
    const out = await run({ tool_name: 'mcp__superone__session_rename' })
    expect((out as { hookSpecificOutput?: unknown }).hookSpecificOutput).toBeUndefined()
  })

  it('denies session_tag when the call originates from a subagent', async () => {
    const out = await run({ tool_name: 'mcp__superone__session_tag', agent_id: 'agent-task-1' })
    expect((out as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision).toBe('deny')
  })

  it('ignores other tools called from a subagent', async () => {
    const out = await run({ tool_name: 'Bash', agent_id: 'agent-task-1' })
    expect((out as { hookSpecificOutput?: unknown }).hookSpecificOutput).toBeUndefined()
  })
})

describe('buildUserMessage', () => {
  it('builds plain text content when no images are provided', () => {
    const request: SendMessageRequest = {
      content: 'Hello Claude',
    }

    const message = buildUserMessage(request, 'session-1')

    expect(message.type).toBe('user')
    expect(message.session_id).toBe('session-1')
    expect(message.parent_tool_use_id).toBeNull()
    expect(message.uuid).toMatch(/^[0-9a-f-]{36}$/)
    expect(message.message.role).toBe('user')
    expect(message.message.content).toBe('Hello Claude')
  })

  it('includes image bytes and a usable path in the same turn', () => {
    const request: SendMessageRequest = {
      content: 'Please review this screenshot',
      images: [
        {
          name: 'screenshot.png',
          mimeType: 'image/png',
          base64: PNG_ATTACHMENT.base64,
        },
      ],
    }

    const message = buildUserMessage(request, 'session-2')
    const content = message.message.content as Array<Record<string, unknown>>
    expect(content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_ATTACHMENT.base64 } })
    expect(content[1]).toEqual({ type: 'text', text: expect.stringContaining('screenshot.png') })
    expect(content[1]!.text).toContain('Please review this screenshot')
    expect(content[1]!.text).toMatch(/super-one-attachments/)
    expect(content[1]!.text).toContain('do not Read')
  })

  it('stamps the user\'s own sends human and leaves host wake-ups unattributed', () => {
    expect(buildUserMessage({ content: 'ultracode migrate the store' }, 's').origin).toEqual({ kind: 'human' })
    expect(buildUserMessage({ content: 'peer reply', source: 'task-notification' }, 's').origin).toBeUndefined()
    expect(buildUserMessage({ content: 'launch task', source: 'collaboration' }, 's').origin).toBeUndefined()
  })
})

describe('createSessionQuery', () => {
  it('declines late permission and elicitation requests from a retiring runtime', async () => {
    let closing = false
    const canUseTool = vi.fn()
    const onElicitation = vi.fn()
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', canUseTool, onElicitation, isClosing: () => closing },
      vi.fn(), () => '', () => 0, () => false,
    )
    const sdk = state.queryMock.mock.calls[0]![0].options
    closing = true
    await expect(sdk.canUseTool('Write', {}, { signal: new AbortController().signal })).resolves.toMatchObject({ behavior: 'deny', interrupt: true })
    await expect(sdk.onElicitation({})).resolves.toEqual({ action: 'decline' })
    expect(canUseTool).not.toHaveBeenCalled()
    expect(onElicitation).not.toHaveBeenCalled()
    await handle.iterationDone
  })

  it('scopes warmup consumption to the originating SuperOne session', async () => {
    const consume = vi.fn(() => null)
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      {
        superoneSessionId: 'superone-session-a',
        projectPath: '/repo',
        cwd: '/repo',
        permissionMode: 'default',
        warmupManager: { consume } as never,
      },
      vi.fn(),
      () => '',
      () => Date.now(),
      () => false,
    )
    await handle.iterationDone

    expect(consume).toHaveBeenCalledWith(expect.any(Object), 'superone-session-a')
  })

  it('maps mixed sdk events into agent events and completes successfully', async () => {
    state.messages = [
      {
        type: 'user',
        parent_tool_use_id: 'parent-1',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tool-a', content: 'ok' },
            {
              type: 'tool_result',
              tool_use_id: 'tool-b',
              content: [{ type: 'text', text: 'line1' }, { type: 'text', text: 'line2' }],
            },
            {
              type: 'tool_result',
              tool_use_id: 'tool-c',
              content: [{ type: 'image', url: 'ignored' }],
            },
          ],
        },
      },
      {
        type: 'user',
        message: { content: '<local-command-stdout>\nhello\n</local-command-stdout>' },
      },
      {
        type: 'system',
        subtype: 'init',
        session_id: 'sess-1',
        model: 'claude-opus',
        tools: [],
        mcp_servers: [],
        permissionMode: 'default',
        slash_commands: ['help', 'exit'],
        terminal_slash_commands: ['exit'],
        skills: [],
        claude_code_version: '1.0',
        cwd: '/repo',
        fast_mode_state: 'off',
        fast_mode_disabled_reason: 'preference',
      },
      { type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'PreToolUse', hook_event: 'on-tool-start' },
      { type: 'system', subtype: 'hook_response', hook_id: 'h1', hook_name: 'PreToolUse', hook_event: 'on-tool-start', output: 'done', exit_code: 0, outcome: 'success' },
      { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 123 } },
      { type: 'system', subtype: 'status', status: 'compacting' },
      { type: 'system', subtype: 'task_notification', task_id: 'task-1', status: 'completed', output_file: '/tmp/out.md' },
      { type: 'auth_status', isAuthenticating: true, output: ['waiting'], error: 'auth-pending' },
      {
        type: 'assistant',
        message: {
          id: 'step-1',
          usage: { input_tokens: 10, cache_creation_input_tokens: 2, output_tokens: 0, cache_read_input_tokens: 5 },
          content: [
            { type: 'thinking', thinking: 'thinking top' },
            { type: 'tool_use', id: 'tool-write', name: 'Write', input: { file_path: '/tmp/plan.md' } },
            { type: 'tool_use', id: 'tool-bash', name: 'Bash', input: 'ls -la' },
          ],
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'step-1',
          usage: { input_tokens: 999, cache_creation_input_tokens: 1, output_tokens: 0 },
          content: [],
        },
      },
      {
        type: 'assistant',
        parent_tool_use_id: 'parent-tool',
        message: {
          id: 'sub-step-1',
          usage: { input_tokens: 3, cache_creation_input_tokens: 1, output_tokens: 0 },
          content: [{ type: 'thinking', thinking: 'thinking sub' }],
        },
      },
      {
        type: 'stream_event',
        parent_tool_use_id: 'parent-tool',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tool-stream', name: 'Edit' },
        },
      },
      {
        type: 'stream_event',
        parent_tool_use_id: 'parent-tool',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial text' } },
      },
      {
        type: 'stream_event',
        parent_tool_use_id: 'parent-tool',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'partial thinking' } },
      },
      {
        type: 'stream_event',
        parent_tool_use_id: 'parent-tool',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"a":1' } },
      },
      {
        type: 'stream_event',
        parent_tool_use_id: 'parent-tool',
        event: { type: 'content_block_stop', index: 0 },
      },
      {
        type: 'stream_event',
        event: { type: 'message_delta', usage: { output_tokens: 7 } },
      },
      {
        type: 'stream_event',
        parent_tool_use_id: 'parent-tool',
        event: { type: 'message_delta', usage: { output_tokens: 5 } },
      },
      {
        type: 'tool_progress',
        tool_use_id: 'tool-stream',
        tool_name: 'Edit',
        elapsed_time_seconds: 2.4,
        parent_tool_use_id: 'parent-tool',
      },
      {
        type: 'tool_use_summary',
        summary: 'summary text',
        preceding_tool_use_ids: ['tool-stream'],
        parent_tool_use_id: 'parent-tool',
      },
      {
        type: 'result',
        subtype: 'success',
        total_cost_usd: 0.123,
        num_turns: 2,
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        modelUsage: {
          'claude-3': {
            inputTokens: 10,
            outputTokens: 20,
            cacheReadInputTokens: 3,
            cacheCreationInputTokens: 4,
            costUSD: 0.04,
            canonicalModel: 'claude-3-opus',
            provider: 'firstParty',
          },
        },
        fast_mode_state: 'off',
        fast_mode_disabled_reason: 'preference',
      },
      { type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: 'sess-1' },
    ]

    const events: Array<Record<string, unknown>> = []
    const onSessionId = vi.fn()
    const trackPlanFile = vi.fn()
    const startTime = Date.now() - 200

    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      {
        cwd: '/repo',
        model: 'claude-opus',
        permissionMode: 'default',
        canUseTool: vi.fn(),
        resume: 'resume-1',
        abortController: new AbortController(),
        trackPlanFile,
      },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'frontend-message-id',
      () => startTime,
      () => false,
      onSessionId
    )
    await handle.iterationDone

    expect(state.queryMock).toHaveBeenCalledTimes(1)
    const queryInput = state.queryMock.mock.calls[0][0] as Record<string, unknown>
    expect((queryInput.options as Record<string, unknown>).cwd).toBe('/repo')
    expect((queryInput.options as Record<string, unknown>).allowDangerouslySkipPermissions).toBe(true)
    expect((queryInput.options as Record<string, unknown>).settingSources).toEqual(['user', 'project', 'local'])

    expect(onSessionId).toHaveBeenCalledWith('sess-1')
    expect(trackPlanFile).toHaveBeenCalledWith('/tmp/plan.md')

    const sessionInit = events.find((e) => e.type === 'session_init') as Record<string, unknown> | undefined
    expect((sessionInit?.session as Record<string, unknown>)?.fastModeState).toBe('off')
    expect((sessionInit?.session as Record<string, unknown>)?.fastModeDisabledReason).toBe('preference')
    expect((sessionInit?.session as Record<string, unknown>)?.terminalSlashCommands).toEqual(['exit'])

    const eventTypes = events.map((e) => e.type)
    expect(eventTypes).toContain('slash_command_output')
    expect(eventTypes).toContain('hook_started')
    expect(eventTypes).toContain('hook_complete')
    expect(eventTypes).toContain('compact_boundary')
    expect(eventTypes).toContain('status_indicator')
    expect(eventTypes).toContain('task_notification')
    expect(eventTypes).toContain('auth_status')
    expect(eventTypes).toContain('tool_input_delta')
    expect(eventTypes).toContain('tool_progress')
    expect(eventTypes).toContain('message_complete')
    expect(eventTypes).toContain('status_change')

    const toolResult = events.find((e) => e.type === 'content_delta' && (e.delta as Record<string, unknown>)?.type === 'tool_result')
    expect((toolResult?.delta as Record<string, unknown>)?.summary).toBe('ok')

    const toolInputDelta = events.find((e) => e.type === 'tool_input_delta')
    expect(toolInputDelta).toMatchObject({
      messageId: 'frontend-message-id',
      toolUseId: 'tool-stream',
      partialJson: '{"a":1',
      parentToolUseId: 'parent-tool',
    })

    const messageComplete = events.find((e) => e.type === 'message_complete') as Record<string, unknown> | undefined
    const metadata = messageComplete?.metadata as Record<string, unknown>
    expect((metadata.usage as Record<string, unknown>).inputTokens).toBe(3)
    expect((metadata.usage as Record<string, unknown>).cacheReadInputTokens).toBe(0)
    expect(((metadata.modelUsage as Record<string, unknown>)['claude-3'] as Record<string, unknown>).outputTokens).toBe(20)
    expect(((metadata.modelUsage as Record<string, unknown>)['claude-3'] as Record<string, unknown>).canonicalModel).toBe('claude-3-opus')
    expect(((metadata.modelUsage as Record<string, unknown>)['claude-3'] as Record<string, unknown>).provider).toBe('firstParty')
    expect(metadata.fastModeState).toBe('off')
    expect(metadata.fastModeDisabledReason).toBe('preference')

    const topLevelUsage = events.filter((e) => e.type === 'message_usage')
    const lastTopLevelUsage = topLevelUsage[topLevelUsage.length - 1] as Record<string, unknown>
    expect(lastTopLevelUsage.outputTokens).toBe(7)
    expect(lastTopLevelUsage.inputTokens).toBe(12)
  })

  it('accumulates input tokens across steps', async () => {
    state.messages = [
      {
        type: 'assistant',
        message: {
          id: 'step-1',
          usage: { input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 0 },
          content: [{ type: 'tool_use', id: 'tool-a', name: 'Read', input: {} }],
        },
      },
      {
        type: 'assistant',
        message: {
          id: 'step-2',
          usage: { input_tokens: 110, cache_creation_input_tokens: 3, output_tokens: 0 },
          content: [{ type: 'tool_use', id: 'tool-b', name: 'Read', input: {} }],
        },
      },
      {
        type: 'stream_event',
        event: { type: 'message_delta', usage: { output_tokens: 20 } },
      },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-tokens',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const usageEvents = events.filter((e) => e.type === 'message_usage')
    expect(usageEvents).toHaveLength(3)
    expect(usageEvents[0]).toMatchObject({ inputTokens: 105, outputTokens: 0 })
    expect(usageEvents[1]).toMatchObject({ inputTokens: 218, outputTokens: 0 })
    expect(usageEvents[2]).toMatchObject({ inputTokens: 218, outputTokens: 20 })
  })

  it('maps mod ui messages, including ones raised before init, and reports each plugin error once', async () => {
    const pluginErrors = [{ plugin: 'broken@acme', type: 'hook-load-failed', message: 'register.js not found' }]
    state.messages = [
      { type: 'system', subtype: 'ui_log', plugin: 'probe', text: 'loaded' },
      { type: 'system', subtype: 'ui_status', plugin: 'probe', text: 'on' },
      { type: 'system', subtype: 'init', session_id: 'sdk-1', plugin_errors: pluginErrors },
      { type: 'system', subtype: 'ui_toast', plugin: 'probe', text: 'hi', timeout_ms: 4000 },
      { type: 'system', subtype: 'init', session_id: 'sdk-1', plugin_errors: pluginErrors },
      { type: 'system', subtype: 'ui_status', plugin: 'probe', text: null },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-turn',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events.filter((e) => e.type === 'plugin_notice')).toEqual([
      { type: 'plugin_notice', kind: 'log', plugin: 'probe', text: 'loaded' },
      { type: 'plugin_notice', kind: 'status', plugin: 'probe', text: 'on' },
      { type: 'plugin_notice', kind: 'log', plugin: 'broken@acme', text: 'register.js not found', level: 'error' },
      { type: 'plugin_notice', kind: 'toast', plugin: 'probe', text: 'hi', timeoutMs: 4000 },
      { type: 'plugin_notice', kind: 'status', plugin: 'probe', text: null },
    ])
  })

  it('evicts only the refused partial on a refusal fallback, never the turn\'s earlier work', async () => {
    state.messages = [
      // A completed tool round, then the primary model's refused partial.
      { type: 'assistant', uuid: 'u-tool', message: { id: 'step-1', content: [{ type: 'tool_use', id: 'tool-a', name: 'Bash', input: {} }] } },
      { type: 'user', uuid: 'u-result', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-a', content: 'ok' }] } },
      { type: 'assistant', uuid: 'u-refused', message: { id: 'step-2', content: [{ type: 'text', text: 'I can help with' }] } },
      {
        type: 'system',
        subtype: 'model_refusal_fallback',
        trigger: 'refusal',
        original_model: 'claude-opus-5[1m]',
        fallback_model: 'claude-opus-4-8',
        api_refusal_category: 'cyber',
        retracted_message_uuids: ['u-refused'],
      },
      // The replacement names what it supersedes; the ledger already forgot it.
      { type: 'assistant', uuid: 'u-retry', supersedes: ['u-refused'], message: { id: 'step-3', content: [{ type: 'text', text: 'Sure' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-turn',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events.filter((e) => e.type === 'content_retracted')).toEqual([
      { type: 'content_retracted', messageId: 'msg-turn', blocks: [{ type: 'text', text: 'I can help with' }] },
    ])
    expect(events.some((e) => e.type === 'model_fallback' && e.refusalCategory === 'cyber')).toBe(true)
  })

  it('evicts the tool row a dead stream opened once the SDK silently retries the call', async () => {
    const agentInput = { description: 'Review the doc', name: 'reviewer', prompt: 'Review it' }
    state.messages = [
      // Attempt 1 opens an Agent row, then the socket dies (sleep/wake): no
      // assistant frame, no api_retry — the SDK just starts over.
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'api-dead', model: 'claude-opus-5' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'half a ' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu-dead', name: 'Agent' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"desc' } } },
      // Attempt 2 is the one that runs.
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'api-live', model: 'claude-opus-5' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-live', name: 'Agent' } } },
      { type: 'assistant', uuid: 'u-live', message: { id: 'api-live', content: [{ type: 'tool_use', id: 'tu-live', name: 'Agent', input: agentInput }] } },
      { type: 'user', uuid: 'u-result', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-live', content: 'done' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-turn',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const retractedAt = events.findIndex((e) => e.type === 'content_retracted')
    const liveStartAt = events.findIndex((e) => e.type === 'stream_message_start' && e.apiMessageId === 'api-live')
    expect(events.filter((e) => e.type === 'content_retracted')).toEqual([
      {
        type: 'content_retracted',
        messageId: 'msg-turn',
        blocks: [{ type: 'tool_use', toolUseId: 'tu-dead' }, { type: 'thinking', thinking: 'half a ', fromEnd: true }],
      },
    ])
    // Evicted before the retry's deltas can merge onto the ghost.
    expect(retractedAt).toBeGreaterThan(-1)
    expect(retractedAt).toBeLessThan(liveStartAt)
    expect(events.some((e) => e.type === 'message_complete')).toBe(true)
  })

  it('evicts a dead stream\'s tool row at end of turn when the SDK gave up instead of retrying', async () => {
    state.messages = [
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'api-dead', model: 'claude-opus-5' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-dead', name: 'Agent' } } },
      { type: 'result', subtype: 'error_during_execution', errors: ['stream idle timeout'], usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-turn',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events.filter((e) => e.type === 'content_retracted')).toEqual([
      { type: 'content_retracted', messageId: 'msg-turn', blocks: [{ type: 'tool_use', toolUseId: 'tu-dead' }] },
    ])
    expect(events.some((e) => e.type === 'message_error')).toBe(true)
  })

  it('keeps a half-streamed tool row when the user interrupted the turn', async () => {
    state.messages = [
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'api-1', model: 'claude-opus-5' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-stopped', name: 'Bash' } } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-turn',
      () => Date.now() - 50,
      () => true,
    )
    await handle.iterationDone

    expect(events.some((e) => e.type === 'content_retracted')).toBe(false)
    expect(events.some((e) => e.type === 'message_interrupted')).toBe(true)
  })

  it('emits message_error on non-success result subtype and idle when no background tasks active', async () => {
    state.messages = [
      {
        type: 'result',
        subtype: 'error',
        errors: ['failure-1', 'failure-2'],
      },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-error',
      () => Date.now() - 50,
      () => false
    )
    await handle.iterationDone

    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_error',
      messageId: 'msg-error',
      error: 'failure-1; failure-2',
    }))
    expect(events).toContainEqual({ type: 'status_change', status: 'idle' })
  })

  it('treats a rejected rate-limit result with success subtype as an error', async () => {
    const resetsAt = 1_787_635_200
    state.messages = [
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' },
      },
      {
        type: 'assistant',
        error: 'rate_limit',
        message: { id: 'step-rate-limit', model: '<synthetic>', content: [] },
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: true,
        terminal_reason: 'api_error',
        api_error_status: 429,
        errors: [],
        result: "You've hit your session limit · resets 1:20pm (Asia/Shanghai)",
      },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { superoneSessionId: 'session-rate-limit', cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-rate-limit-recorded',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events.find((event) => event.type === 'message_complete')).toBeUndefined()
    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_error',
      messageId: 'msg-rate-limit-recorded',
      error: "You've hit your session limit · resets 1:20pm (Asia/Shanghai)",
      errorInfo: expect.objectContaining({
        code: 'rate_limit',
        httpStatus: 429,
        terminalReason: 'api_error',
        resetsAt,
      }),
    }))
  })

  it('keeps an allowed-warning rate-limit event on the successful path', async () => {
    state.messages = [
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed_warning', resetsAt: 1_787_635_200, utilization: 0.8 },
      },
      { type: 'result', subtype: 'success', result: 'done' },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-rate-limit-warning',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events).toContainEqual(expect.objectContaining({ type: 'message_complete', messageId: 'msg-rate-limit-warning' }))
    expect(events.find((event) => event.type === 'message_error')).toBeUndefined()
  })

  it('detects resume-drops-turn refusal and logs recovery guidance without changing the error text', async () => {
    const refusal = `${RESUME_DROPS_TURN_REFUSAL_PREFIX} discarded range has extra user message`
    expect(isResumeDropsTurnRefusal(refusal)).toBe(true)
    expect(isResumeDropsTurnRefusal('other failure')).toBe(false)

    state.messages = [
      {
        type: 'result',
        subtype: 'error_during_execution',
        errors: [refusal],
      },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { superoneSessionId: 'session-drop', cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-drop',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_error',
      messageId: 'msg-drop',
      error: refusal,
    }))
    expect(vi.mocked(log.warn)).toHaveBeenCalledWith(
      expect.stringContaining('resume-drops-turn refused'),
      'session-drop',
      refusal,
    )
  })

  it('logs the SDK error details when the terminal reason is api_error', async () => {
    state.messages = [
      {
        type: 'result',
        subtype: 'error',
        terminal_reason: 'api_error',
        api_error_status: 529,
        errors: ['upstream overloaded'],
      },
    ]

    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { superoneSessionId: 'session-api-error', cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      vi.fn(),
      () => 'msg-api-error',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(log.error).toHaveBeenCalledWith(
      '[claude-query] API error session=%s message=%s httpStatus=%s error=%s',
      'session-api-error',
      'msg-api-error',
      529,
      'upstream overloaded',
    )
  })

  it('does not emit slash_command_output for a synthetic API-error assistant message so the real reply is preserved', async () => {
    state.messages = [
      {
        type: 'assistant',
        message: {
          id: 'step-api-err',
          model: '<synthetic>',
          content: [{ type: 'text', text: 'API Error: 500 server overloaded' }],
        },
        error: 'server_error',
      },
      { type: 'result', subtype: 'error', errors: ['API Error: 500 server overloaded'] },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-api-err',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events.some((e) => e.type === 'slash_command_output')).toBe(false)
    const messageError = events.find((e) => e.type === 'message_error') as Record<string, unknown> | undefined
    expect(messageError?.error).toBe('API Error: 500 server overloaded')
  })

  it('keeps a field-less synthetic API-error out of the popup when the result fails', async () => {
    state.messages = [
      {
        type: 'assistant',
        message: {
          id: 'step-fieldless-err',
          model: '<synthetic>',
          content: [{ type: 'text', text: 'API Error: 529 overloaded' }],
        },
      },
      { type: 'result', subtype: 'error', errors: ['API Error: 529 overloaded'] },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-fieldless-err',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events.some((e) => e.type === 'slash_command_output')).toBe(false)
    const messageError = events.find((e) => e.type === 'message_error') as Record<string, unknown> | undefined
    expect(messageError?.error).toBe('API Error: 529 overloaded')
  })

  it('carries the typed code, HTTP status and burned retry ladder on the failure event', async () => {
    state.messages = [
      { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 3, retry_delay_ms: 2000, error: 'overloaded' },
      { type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 3, retry_delay_ms: 4000, error: 'overloaded' },
      {
        type: 'assistant',
        message: { id: 'step-retry', model: 'claude-opus-5', content: [] },
        request_id: 'req_abc123',
        error: 'overloaded',
      },
      {
        type: 'result',
        subtype: 'error_during_execution',
        errors: ['API Error: 529 overloaded'],
        terminal_reason: 'api_error',
        api_error_status: 529,
      },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-retry-err',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const messageError = events.find((e) => e.type === 'message_error') as Record<string, unknown> | undefined
    expect(messageError?.errorInfo).toEqual({
      raw: 'API Error: 529 overloaded',
      code: 'overloaded',
      httpStatus: 529,
      terminalReason: 'api_error',
      subtype: 'error_during_execution',
      model: 'claude-opus-5',
      requestId: 'req_abc123',
      retries: { attempts: 2, delaysMs: [2000, 4000], max: 3 },
    })
  })

  it('falls back to the typed code when the result carries an empty errors array', async () => {
    state.messages = [
      { type: 'assistant', message: { id: 'step-empty', model: 'claude-opus-5', content: [] }, error: 'authentication_failed' },
      { type: 'result', subtype: 'error_during_execution', errors: [], terminal_reason: 'api_error', api_error_status: 401 },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-empty-err',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const messageError = events.find((e) => e.type === 'message_error') as Record<string, unknown> | undefined
    // Without the fallback this reads as an empty string — the original blank-error bug.
    expect(messageError?.error).toBe('authentication_failed')
    expect((messageError?.errorInfo as { raw: string }).raw).toBe('authentication_failed')
  })

  it('flushes synthetic slash command output to the popup on a successful result', async () => {
    state.messages = [
      {
        type: 'assistant',
        message: {
          id: 'step-ctx',
          model: '<synthetic>',
          content: [{ type: 'text', text: 'Context: 42% used' }],
        },
      },
      { type: 'result', subtype: 'success' },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-ctx',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const slash = events.find((e) => e.type === 'slash_command_output') as Record<string, unknown> | undefined
    expect(slash?.content).toBe('Context: 42% used')
    expect(slash).not.toHaveProperty('command')
  })

  it('names the command the synthetic stdout came from', async () => {
    state.messages = [
      {
        type: 'assistant',
        message: { id: 'step-goal', model: '<synthetic>', content: [{ type: 'text', text: 'Goal set: ship it' }] },
        local_command_run: { command: 'goal', args: 'ship it' },
      },
      { type: 'result', subtype: 'success' },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-goal',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events.find((e) => e.type === 'slash_command_output')).toMatchObject({ content: 'Goal set: ship it', command: 'goal' })
  })

  it('decorates message_error with provider-aware hint when assistant carries model_not_found and result has api_error_status', async () => {
    state.messages = [
      {
        type: 'assistant',
        message: { id: 'step-bad-model', content: [] },
        error: 'model_not_found',
      },
      {
        type: 'result',
        subtype: 'error',
        errors: ['model claude-x is unknown'],
        api_error_status: 404,
      },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-model-404',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const messageError = events.find((e) => e.type === 'message_error') as Record<string, unknown> | undefined
    expect(messageError?.error).toBe('Model not available for this provider (HTTP 404): model claude-x is unknown')

    const messageInterrupted = events.find((e) => e.type === 'message_interrupted')
    expect(messageInterrupted).toBeUndefined()
  })

  it('leaves message_error verbatim when assistant typed error is unrelated (e.g. rate_limit) so result text is preserved', async () => {
    state.messages = [
      {
        type: 'assistant',
        message: { id: 'step-rl', content: [] },
        error: 'rate_limit',
      },
      {
        type: 'result',
        subtype: 'error',
        errors: ['429 too many requests'],
        api_error_status: 429,
      },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-rate-limit',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const messageError = events.find((e) => e.type === 'message_error') as Record<string, unknown> | undefined
    expect(messageError?.error).toBe('429 too many requests')
  })

  it('clears assistant typed error between turns so a later clean turn does not inherit a stale hint', async () => {
    state.messages = [
      {
        type: 'assistant',
        message: { id: 'step-1', content: [] },
        error: 'model_not_found',
      },
      { type: 'result', subtype: 'error', errors: ['unknown model'], api_error_status: 404 },
      { type: 'assistant', message: { id: 'step-2', content: [] } },
      { type: 'result', subtype: 'error', errors: ['transient blip'] },
    ]

    let currentId = 'turn-A'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => {
        events.push(event as unknown as Record<string, unknown>)
        if ((event as { type: string }).type === 'message_error' && currentId === 'turn-A') {
          currentId = 'turn-B'
        }
      },
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id: string) => { currentId = id },
    )
    await handle.iterationDone

    const errors = events.filter((e) => e.type === 'message_error') as Array<Record<string, unknown>>
    expect(errors).toHaveLength(2)
    expect(errors[0].error).toBe('Model not available for this provider (HTTP 404): unknown model')
    expect(errors[1].error).toBe('transient blip')
  })

  it('emits message_interrupted and idle when result arrives after interruption (clears active tasks)', async () => {
    state.messages = [
      { type: 'system', subtype: 'task_started', task_id: 'bg-1', tool_use_id: 't1', description: 'bg' },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-interrupted',
      () => Date.now() - 20,
      () => true
    )
    await handle.iterationDone

    expect(events.some((e) => e.type === 'message_interrupted')).toBe(true)
    expect(events).toContainEqual({ type: 'status_change', status: 'idle' })
  })

  it('drops late stream output after interruption while still consuming the final result', async () => {
    state.messages = [
      { type: 'system', subtype: 'informational', uuid: 'n', session_id: 's', level: 'warning', content: 'Hook callback failed' },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'late text' } } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'late assistant' }] } },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'system', subtype: 'session_writes_lost', uuid: 'lost', session_id: 's', error_code: 'ENOSPC', lost: ['transcript'] },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-interrupted-late',
      () => Date.now() - 20,
      () => true,
    )
    await handle.iterationDone

    expect(events.some((event) => event.type === 'text_delta')).toBe(false)
    expect(events.some((event) => event.type === 'message_interrupted')).toBe(true)
    expect(events.filter(event => event.type === 'user_message_appended')).toHaveLength(2)
  })

  it('recovers to idle when background_tasks_changed clears a task whose completion bookend was missed', async () => {
    state.messages = [
      { type: 'system', subtype: 'task_started', task_id: 'bg-1', tool_use_id: 't1', description: 'bg' },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'system', subtype: 'background_tasks_changed', tasks: [] },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-bg',
      () => Date.now() - 20,
      () => false
    )
    await handle.iterationDone

    expect(events).toContainEqual({ type: 'status_change', status: 'background' })
    expect(events).toContainEqual({ type: 'status_change', status: 'idle' })
  })

  it('does not falsely go idle when background_tasks_changed replaces the set but other tasks remain', async () => {
    state.messages = [
      { type: 'system', subtype: 'task_started', task_id: 'bg-1', tool_use_id: 't1', description: 'bg' },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bg-2', task_type: 'agent', description: 'other' }] },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-bg2',
      () => Date.now() - 20,
      () => false
    )
    await handle.iterationDone

    expect(events).not.toContainEqual({ type: 'status_change', status: 'idle' })
  })

  it('maps iterator errors to message_error + status_change error', async () => {
    state.error = new Error('stream crashed')

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-catch',
      () => Date.now() - 20,
      () => false
    )
    await handle.iterationDone

    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_error',
      messageId: 'msg-catch',
      error: 'stream crashed',
    }))
    expect(events).toContainEqual({ type: 'status_change', status: 'error' })
  })

  it('uses per-turn messageId so result(A) keeps turn-A id when sendMessage(B) changes currentMessageId', async () => {
    state.messages = [
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'turn A' }] } },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'turn B' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = 'msg-A'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id) => { currentId = id },
    )
    await handle.iterationDone

    const completes = events.filter((e) => e.type === 'message_complete')
    expect(completes).toHaveLength(2)
    expect(completes[0].messageId).toBe('msg-A')
    expect(completes[1].messageId).toBe(currentId)
  })

  it('continuation assistant in same turn keeps turn-A messageId even after sendMessage(B)', async () => {
    state.messages = [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'agent-tool', name: 'Agent', input: {} }] } },
      { type: 'system', subtype: 'task_started', task_id: 'bg-1', tool_use_id: 'agent-tool', description: 'bg task' },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'main done' } } },
      { type: 'assistant', message: { content: [] } },
      { type: 'system', subtype: 'task_progress', task_id: 'bg-1', tool_use_id: 'agent-tool', description: 'progress', usage: {} },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'resumed after bg' } } },
      { type: 'assistant', message: { content: [] } },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'turn B' } } },
      { type: 'assistant', message: { content: [] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = 'msg-A'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id) => { currentId = id },
    )
    await handle.iterationDone

    const thinkingDeltas = events
      .filter((e) => e.type === 'content_delta' && (e.delta as Record<string, unknown>)?.type === 'thinking')
      .map((e) => ({ messageId: e.messageId, thinking: (e.delta as Record<string, unknown>).thinking }))
    expect(thinkingDeltas[0]).toMatchObject({ messageId: 'msg-A', thinking: 'main done' })
    expect(thinkingDeltas[1]).toMatchObject({ messageId: 'msg-A', thinking: 'resumed after bg' })
    expect(thinkingDeltas[2]).toMatchObject({ messageId: currentId, thinking: 'turn B' })

    const completes = events.filter((e) => e.type === 'message_complete')
    expect(completes[0].messageId).toBe('msg-A')
    expect(completes[1].messageId).toBe(currentId)
  })

  it('new turn stream_events get correct messageId even before assistant message', async () => {
    state.messages = [
      { type: 'assistant', message: { content: [] } },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello B' } } },
      { type: 'assistant', message: { content: [] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = 'msg-A'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id) => { currentId = id },
    )
    await handle.iterationDone

    const textDelta = events.find(
      (e) => e.type === 'content_delta' && (e.delta as Record<string, unknown>)?.type === 'text' && (e.delta as Record<string, unknown>)?.text === 'hello B'
    )
    expect(textDelta?.messageId).toBe(currentId)

    const completes = events.filter((e) => e.type === 'message_complete')
    expect(completes).toHaveLength(2)
    expect(completes[0].messageId).toBe('msg-A')
    expect(completes[1].messageId).toBe(currentId)
  })

  it('re-emits streaming after result when new assistant arrives (resultSeen)', async () => {
    state.messages = [
      { type: 'assistant', message: { content: [] } },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'assistant', message: { content: [] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = 'msg-x'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id) => { currentId = id },
    )
    await handle.iterationDone

    const statusChanges = events.filter((e) => e.type === 'status_change').map((e) => e.status)
    expect(statusChanges).toEqual(['idle', 'streaming', 'idle'])

    const messageStarts = events.filter((e) => e.type === 'message_start')
    expect(messageStarts).toHaveLength(1)
    expect((messageStarts[0].message as Record<string, unknown>).id).toBe(currentId)
  })

  it('opens a turn for a wake that is the first traffic on a fresh runtime (no inherited turn id)', async () => {
    // Mailbox wake after the idle reaper released the runtime: nothing called
    // send(), so no turn id exists yet. Without a mint here every delta would
    // carry the empty id (or, before the id was cleared on rebuild, the id of
    // the already-completed previous message).
    state.messages = [
      { type: 'user', message: { role: 'user', content: 'mailbox ready' }, parent_tool_use_id: null, isSynthetic: true },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'on it' } } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'on it' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = ''
    const events: Array<Record<string, unknown>> = []
    const tags = ['task-notify-1']
    const handle = createSessionQuery(
      { get consumedTags() { return tags }, drainConsumedTag: () => tags.shift() } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id) => { currentId = id },
    )
    await handle.iterationDone

    const messageStarts = events.filter((e) => e.type === 'message_start')
    expect(messageStarts).toHaveLength(1)
    expect(currentId).not.toBe('')
    expect((messageStarts[0].message as Record<string, unknown>).id).toBe(currentId)
    expect(events.filter((e) => e.type === 'status_change').map((e) => e.status)).toEqual(['streaming', 'idle'])
    const deltas = events.filter((e) => e.type === 'content_delta')
    expect(deltas.length).toBeGreaterThan(0)
    expect(deltas.every((d) => d.messageId === currentId)).toBe(true)
    expect((events.find((e) => e.type === 'message_complete') as Record<string, unknown>).messageId).toBe(currentId)
  })

  it('opens its own message for a turn a mod submits after the result', async () => {
    // `$.prompt.submit` from a mod's turn.complete hook: the CLI starts a turn
    // with no send(), announced by command_lifecycle and a second init.
    state.messages = [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'DONE' }] } },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'command_lifecycle', state: 'started' },
      { type: 'system', subtype: 'init', session_id: 'sdk-1' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'MOD-TURN-OK' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = 'msg-user-turn'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id) => { currentId = id },
    )
    await handle.iterationDone

    const modTurnId = currentId
    expect(modTurnId).not.toBe('msg-user-turn')
    expect(events.filter((e) => e.type === 'message_start').map((e) => (e.message as Record<string, unknown>).id)).toEqual([modTurnId])
    expect(events.filter((e) => e.type === 'message_complete').map((e) => e.messageId)).toEqual(['msg-user-turn', modTurnId])
  })

  it('maps iterator errors to interrupted status when already interrupted', async () => {
    state.error = new Error('aborted')

    const events: Array<Record<string, unknown>> = []
    const startTime = Date.now() - 80
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-catch-interrupted',
      () => startTime,
      () => true
    )
    await handle.iterationDone

    const interruptedEvent = events.find((e) => e.type === 'message_interrupted') as Record<string, unknown> | undefined
    expect(interruptedEvent?.messageId).toBe('msg-catch-interrupted')
    expect(events).toContainEqual({ type: 'status_change', status: 'idle' })
  })

  it('does not emit a phantom message_start when backend opens a new turn after the previous turn finished', async () => {
    state.messages = [
      { type: 'user', message: { role: 'user', content: 'msg 1' }, parent_tool_use_id: null },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'reply 1' }] } },
      { type: 'result', subtype: 'success', usage: {} },
      { type: 'user', message: { role: 'user', content: 'msg 2' }, parent_tool_use_id: null },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'reply 2' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = 'msg-X'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => {
        events.push(event as unknown as Record<string, unknown>)
        if ((event as { type: string }).type === 'message_complete' && currentId === 'msg-X') {
          currentId = 'msg-Y'
        }
      },
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id) => { currentId = id },
    )
    await handle.iterationDone

    const messageStarts = events.filter((e) => e.type === 'message_start')
    expect(messageStarts).toHaveLength(0)

    const completes = events.filter((e) => e.type === 'message_complete')
    expect(completes.map((c) => c.messageId)).toEqual(['msg-X', 'msg-Y'])
  })

  it('first replay user echo does not trigger queued turn detection even when consumedTags is non-empty', async () => {
    state.messages = [
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'thinking...' } } },
      { type: 'user', message: { role: 'user', content: 'original message' }, parent_tool_use_id: null, isReplay: true },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'thinking...' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const consumedTags = ['queued-tag-1']
    const events: Array<Record<string, unknown>> = []
    const onQueuedTurnStart = vi.fn()
    const handle = createSessionQuery(
      { consumedTags, drainConsumedTag: () => consumedTags.shift() } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-A',
      () => Date.now() - 50,
      () => false,
      undefined,
      onQueuedTurnStart,
    )
    await handle.iterationDone

    expect(onQueuedTurnStart).not.toHaveBeenCalled()
    const messageStarts = events.filter((e) => e.type === 'message_start')
    expect(messageStarts).toHaveLength(0)
    const completes = events.filter((e) => e.type === 'message_complete')
    expect(completes).toHaveLength(1)
    expect(completes[0].messageId).toBe('msg-A')
  })

  it('second replay user echo triggers turn split with message_complete for previous turn', async () => {
    state.messages = [
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'turn 1' } } },
      { type: 'user', message: { role: 'user', content: 'original message' }, parent_tool_use_id: null, isReplay: true },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'turn 1' }] } },
      { type: 'user', message: { role: 'user', content: 'queued message' }, parent_tool_use_id: null, isReplay: true },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'turn 2 response' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const consumedTags = ['queued-tag-1']
    let currentId = 'msg-A'
    const events: Array<Record<string, unknown>> = []
    const onQueuedTurnStart = vi.fn((id: string) => { currentId = id })
    const handle = createSessionQuery(
      { consumedTags, drainConsumedTag: () => consumedTags.shift() } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      onQueuedTurnStart,
    )
    await handle.iterationDone

    expect(onQueuedTurnStart).toHaveBeenCalledTimes(1)
    const queuedId = onQueuedTurnStart.mock.calls[0][0] as string
    expect(queuedId).toMatch(/^msg_\d+_\w+$/)

    const completes = events.filter((e) => e.type === 'message_complete')
    expect(completes).toHaveLength(2)
    expect(completes[0].messageId).toBe('msg-A')
    expect(completes[1].messageId).toBe(queuedId)

    const messageStarts = events.filter((e) => e.type === 'message_start')
    expect(messageStarts).toHaveLength(1)
    expect((messageStarts[0].message as Record<string, unknown>).id).toBe(queuedId)
  })

  it('emits status_change:streaming for the queued turn so the reply keeps the streaming indicator', async () => {
    state.messages = [
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'turn 1' } } },
      { type: 'user', message: { role: 'user', content: 'original message' }, parent_tool_use_id: null, isReplay: true },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'turn 1' }] } },
      { type: 'user', message: { role: 'user', content: 'queued message' }, parent_tool_use_id: null, isReplay: true },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'turn 2 response' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const consumedTags = ['queued-tag-1']
    let currentId = 'msg-A'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags, drainConsumedTag: () => consumedTags.shift() } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id: string) => { currentId = id },
    )
    await handle.iterationDone

    const startIdx = events.findIndex((e) => e.type === 'message_start')
    const streamingIdx = events.findIndex(
      (e) => e.type === 'status_change' && e.status === 'streaming',
    )
    expect(startIdx).toBeGreaterThanOrEqual(0)
    expect(streamingIdx).toBeGreaterThan(startIdx)
  })

  it('follows a steer id adopted mid-turn and does not split again after that tag is discarded', async () => {
    state.messages = [
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'before' } } },
      { type: 'user', message: { role: 'user', content: 'original message' }, parent_tool_use_id: null, isReplay: true },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'mid' } } },
      { type: 'user', message: { role: 'user', content: 'steer replay' }, parent_tool_use_id: null, isReplay: true },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'after' } } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'after' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = 'msg-A'
    const events: Array<Record<string, unknown>> = []
    const onQueuedTurnStart = vi.fn()
    const handle = createSessionQuery(
      { consumedTags: [] as string[], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => {
        events.push(event as unknown as Record<string, unknown>)
        const delta = event as { type?: string; delta?: { type?: string; text?: string } }
        if (delta.type === 'content_delta' && delta.delta?.text === 'mid') currentId = 'msg-B'
      },
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      onQueuedTurnStart,
    )
    await handle.iterationDone

    expect(onQueuedTurnStart).not.toHaveBeenCalled()
    expect(events.filter((event) => event.type === 'message_start')).toHaveLength(0)
    const texts = events.filter((event) => event.type === 'content_delta' && (event.delta as { type?: string }).type === 'text')
    expect(texts.map((event) => ({ id: event.messageId, text: (event.delta as { text: string }).text }))).toEqual([
      { id: 'msg-A', text: 'before' },
      { id: 'msg-A', text: 'mid' },
      { id: 'msg-B', text: 'after' },
    ])
    expect(events.filter((event) => event.type === 'message_complete').map((event) => event.messageId)).toEqual(['msg-B'])
  })

  it('emits message_timestamp once from the first top-level assistant SDK timestamp', async () => {
    state.messages = [
      {
        type: 'assistant',
        timestamp: '2026-07-15T12:00:00.000Z',
        message: { content: [{ type: 'text', text: 'first' }] },
      },
      {
        type: 'assistant',
        timestamp: '2026-07-15T12:00:01.000Z',
        message: { content: [{ type: 'text', text: 'second' }] },
      },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-ts',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const timestamps = events.filter((e) => e.type === 'message_timestamp')
    expect(timestamps).toHaveLength(1)
    expect(timestamps[0]).toMatchObject({
      type: 'message_timestamp',
      messageId: 'msg-ts',
      timestamp: '2026-07-15T12:00:00.000Z',
    })
  })

  it('does not emit message_timestamp for subagent assistant frames', async () => {
    state.messages = [
      {
        type: 'assistant',
        parent_tool_use_id: 'agent-1',
        timestamp: '2026-07-15T12:00:00.000Z',
        message: { content: [{ type: 'text', text: 'sub' }] },
      },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-ts-sub',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events.filter((e) => e.type === 'message_timestamp')).toHaveLength(0)
  })

  it('uses SDK timestamp for queued-turn message_start when available', async () => {
    state.messages = [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'reply 1' }] } },
      { type: 'result', subtype: 'success', usage: {} },
      {
        type: 'assistant',
        timestamp: '2026-07-15T13:00:00.000Z',
        message: { content: [{ type: 'text', text: 'reply 2' }] },
      },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    let currentId = 'msg-A'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id) => { currentId = id },
    )
    await handle.iterationDone

    const starts = events.filter((e) => e.type === 'message_start')
    expect(starts).toHaveLength(1)
    expect((starts[0].message as Record<string, unknown>).createdAt).toBe('2026-07-15T13:00:00.000Z')
  })

  it('calls onStepBoundary when top-level tool_result is received', async () => {
    state.messages = [
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tool-1', content: 'done' },
          ],
        },
      },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const onStepBoundary = vi.fn()
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      () => {},
      () => 'msg-step',
      () => Date.now() - 50,
      () => false,
      undefined,
      undefined,
      onStepBoundary,
    )
    await handle.iterationDone

    expect(onStepBoundary).toHaveBeenCalledTimes(2)
  })

  it('does not call onStepBoundary for subagent tool_result', async () => {
    state.messages = [
      {
        type: 'user',
        parent_tool_use_id: 'sub-agent-1',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tool-sub', content: 'sub done' },
          ],
        },
      },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const onStepBoundary = vi.fn()
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      () => {},
      () => 'msg-sub-step',
      () => Date.now() - 50,
      () => false,
      undefined,
      undefined,
      onStepBoundary,
    )
    await handle.iterationDone

    expect(onStepBoundary).toHaveBeenCalledTimes(1)
  })

  it('emits empty thinking delta on content_block_start with thinking type (no thinking_delta follows)', async () => {
    state.messages = [
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '', signature: '' },
        },
      },
      {
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-chunk' } },
      },
      {
        type: 'stream_event',
        event: { type: 'content_block_stop', index: 0 },
      },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '', signature: 'full-sig' }] } },
      { type: 'result', subtype: 'success', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-thinking-anchor',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const thinkingDeltas = events.filter(
      (e) => e.type === 'content_delta' && (e.delta as Record<string, unknown>)?.type === 'thinking',
    )
    expect(thinkingDeltas).toHaveLength(1)
    expect((thinkingDeltas[0].delta as Record<string, unknown>).thinking).toBe('')
    expect(thinkingDeltas[0].messageId).toBe('msg-thinking-anchor')
  })
})

describe('session_state_changed drives idle transition', () => {
  function statusTrail(events: Array<Record<string, unknown>>): string[] {
    return events
      .filter((e) => e.type === 'status_change')
      .map((e) => e.status as string)
  }

  it('emits status_change:idle when SDK sends session_state_changed:idle', async () => {
    state.messages = [
      { type: 'system', subtype: 'init', session_id: 'sid' },
      { type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: 'sid' },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-state-idle',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(statusTrail(events)).toEqual(['idle'])
  })

  it('transitions result→background→idle across a running background task (regression for dispose-on-reset)', async () => {
    state.messages = [
      { type: 'system', subtype: 'init', session_id: 'sid' },
      { type: 'system', subtype: 'task_started', task_id: 'bg-1', tool_use_id: 't1', description: 'sleep 30', task_type: 'local_bash' },
      { type: 'result', subtype: 'success', session_id: 'sid', usage: {} },
      { type: 'system', subtype: 'task_notification', task_id: 'bg-1', tool_use_id: 't1', status: 'completed', output_file: '/tmp/out' },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-bg-regression',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(statusTrail(events)).toEqual(['background', 'idle'])
    const completeIdx = events.findIndex((e) => e.type === 'message_complete')
    const notifIdx = events.findIndex((e) => e.type === 'task_notification')
    const idleIdx = events.findIndex((e) => e.type === 'status_change' && e.status === 'idle')
    expect(completeIdx).toBeGreaterThanOrEqual(0)
    expect(notifIdx).toBeGreaterThan(completeIdx)
    expect(idleIdx).toBeGreaterThan(notifIdx)
  })

  it('emits idle immediately on result when no background tasks are active', async () => {
    state.messages = [
      { type: 'system', subtype: 'init', session_id: 'sid' },
      { type: 'result', subtype: 'success', session_id: 'sid', usage: {} },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-no-bg',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(statusTrail(events)).toEqual(['idle'])
  })

  it('an ambient housekeeping task never counts as live background work', async () => {
    state.messages = [
      { type: 'system', subtype: 'task_started', task_id: 'amb-1', tool_use_id: 't1', description: 'live-update watcher', ambient: true },
      { type: 'result', subtype: 'success', session_id: 'sid', usage: {} },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-ambient',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(statusTrail(events)).toEqual(['idle'])
  })

  it('background_tasks_changed listing only ambient tasks still settles to idle', async () => {
    state.messages = [
      { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'amb-1', description: 'watcher', ambient: true }] },
      { type: 'result', subtype: 'success', session_id: 'sid', usage: {} },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-ambient-level',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(statusTrail(events)).toEqual(['idle'])
  })

  it('a real background task alongside an ambient one still defers idle', async () => {
    state.messages = [
      { type: 'system', subtype: 'task_started', task_id: 'amb-1', tool_use_id: 't0', description: 'watcher', ambient: true },
      { type: 'system', subtype: 'task_started', task_id: 'bg-1', tool_use_id: 't1', description: 'sleep 30', task_type: 'local_bash' },
      { type: 'result', subtype: 'success', session_id: 'sid', usage: {} },
      { type: 'system', subtype: 'task_notification', task_id: 'bg-1', tool_use_id: 't1', status: 'completed', output_file: '/tmp/out' },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-ambient-mixed',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(statusTrail(events)).toEqual(['background', 'idle'])
  })

  it('task_updated with completed status triggers deferred idle (after background) when result already arrived', async () => {
    state.messages = [
      { type: 'system', subtype: 'task_started', task_id: 'bg-1', tool_use_id: 't1', description: 'bg' },
      { type: 'result', subtype: 'success', session_id: 'sid', usage: {} },
      { type: 'system', subtype: 'task_updated', task_id: 'bg-1', patch: { status: 'completed' } },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-task-updated',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(statusTrail(events)).toEqual(['background', 'idle'])
  })

  it('maps session_state_changed:running to streaming', async () => {
    state.messages = [
      { type: 'system', subtype: 'session_state_changed', state: 'running', session_id: 'sid' },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-state-running',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(statusTrail(events)).toEqual(['streaming'])
  })

  it('maps session_state_changed:requires_action to streaming (park, not dispose)', async () => {
    state.messages = [
      { type: 'system', subtype: 'session_state_changed', state: 'requires_action', session_id: 'sid' },
    ]
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-state-ra',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    expect(statusTrail(events)).toEqual(['streaming'])
  })
})

describe('tool_result error classification', () => {
  const runWith = async (messages: Array<Record<string, unknown>>) => {
    state.messages = messages
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-tool-error',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone
    return events
  }
  const resultFor = (events: Array<Record<string, unknown>>, toolUseId: string) =>
    events
      .map((e) => e.delta as Record<string, unknown> | undefined)
      .find((d) => d?.type === 'tool_result' && d.toolUseId === toolUseId)

  it('does not flag isError for a Bash non-zero exit with structured BashOutput', async () => {
    const events = await runWith([
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'bash-fail', name: 'Bash', input: 'exit 1' }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'bash-fail', content: 'boom', is_error: true }] },
        tool_use_result: { stdout: '', stderr: 'boom', interrupted: false, isImage: false },
      },
      { type: 'result', subtype: 'success', usage: {} },
    ])
    expect(resultFor(events, 'bash-fail')?.isError).toBeUndefined()
  })

  it('does not flag isError for Bash "Exit code N" (CLI throw path, no tool_use_error tag)', async () => {
    // Real SDK shape for `false` / empty non-zero: is_error + string tool_use_result,
    // content "Exit code 1" — never wrapped in <tool_use_error>.
    const events = await runWith([
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'bash-false', name: 'Bash', input: { command: 'false' } }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'bash-false', content: 'Exit code 1', is_error: true }] },
        tool_use_result: 'Error: Exit code 1',
      },
      { type: 'result', subtype: 'success', usage: {} },
    ])
    expect(resultFor(events, 'bash-false')?.isError).toBeUndefined()
    expect(resultFor(events, 'bash-false')?.summary).toBe('Exit code 1')
  })

  it('flags isError for Bash only when content has <tool_use_error>', async () => {
    const events = await runWith([
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'bash-blocked', name: 'Bash', input: { command: 'sleep 10' } }] } },
      {
        type: 'user',
        message: {
          content: [{
            type: 'tool_result',
            tool_use_id: 'bash-blocked',
            content: '<tool_use_error>Blocked: sleep 10 followed by: true</tool_use_error>',
            is_error: true,
          }],
        },
        tool_use_result: 'Error: Blocked: sleep 10 followed by: true',
      },
      { type: 'result', subtype: 'success', usage: {} },
    ])
    expect(resultFor(events, 'bash-blocked')?.isError).toBe(true)
  })

  it('does not flag isError for Bash string "Error: …" without the tool_use_error tag', async () => {
    const events = await runWith([
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'bash-plain', name: 'Bash', input: '' }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'bash-plain', content: 'Error: bad input', is_error: true }] },
        tool_use_result: 'Error: bad input',
      },
      { type: 'result', subtype: 'success', usage: {} },
    ])
    expect(resultFor(events, 'bash-plain')?.isError).toBeUndefined()
  })

  it('leaves non-Bash tool errors flagged (Read token overflow)', async () => {
    const events = await runWith([
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: {} }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'read-1', content: 'File content exceeds maximum allowed tokens', is_error: true }] },
        tool_use_result: 'Error: File content exceeds maximum allowed tokens',
      },
      { type: 'result', subtype: 'success', usage: {} },
    ])
    expect(resultFor(events, 'read-1')?.isError).toBe(true)
  })

  it('flags non-Bash tool_use_error tag even without is_error', async () => {
    const events = await runWith([
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'edit-1', name: 'Edit', input: {} }] } },
      {
        type: 'user',
        message: {
          content: [{
            type: 'tool_result',
            tool_use_id: 'edit-1',
            content: '<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>',
          }],
        },
      },
      { type: 'result', subtype: 'success', usage: {} },
    ])
    expect(resultFor(events, 'edit-1')?.isError).toBe(true)
  })
})

describe('queued_turn_count keeps the turn from settling early', () => {
  it('stays streaming when the result reports queued sends still pending', async () => {
    // SDK 0.3.243+: a result produced while queued sends remain reports how many
    // turns still follow, so the UI must not fall back to idle between them.
    state.messages = [
      { type: 'result', subtype: 'success', usage: {}, queued_turn_count: 1 },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-queued',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events).not.toContainEqual({ type: 'status_change', status: 'idle' })
    expect(events).toContainEqual({ type: 'status_change', status: 'streaming' })
  })

  it('settles to idle when the result reports no queued sends left', async () => {
    state.messages = [
      { type: 'result', subtype: 'success', usage: {}, queued_turn_count: 0 },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-drained',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events).toContainEqual({ type: 'status_change', status: 'idle' })
  })

  it('reports the pending count on message_complete so the reducer can hold the turn open', async () => {
    state.messages = [
      { type: 'result', subtype: 'success', usage: {}, queued_turn_count: 2 },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-pending',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const complete = events.find((e) => e.type === 'message_complete') as
      | { metadata?: { queuedTurnCount?: number } }
      | undefined
    expect(complete?.metadata?.queuedTurnCount).toBe(2)
  })

  it('still settles to idle on a legacy result that omits the field', async () => {
    state.messages = [{ type: 'result', subtype: 'success', usage: {} }]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-legacy',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    expect(events).toContainEqual({ type: 'status_change', status: 'idle' })
    const complete = events.find((e) => e.type === 'message_complete') as
      | { metadata?: { queuedTurnCount?: number } }
      | undefined
    expect(complete?.metadata?.queuedTurnCount).toBeUndefined()
  })
})

describe('user_message_uuid anchors a failure to the turn that caused it', () => {
  it('attributes an error result to the queued turn it names, not the current pointer', async () => {
    // SDK 0.3.246+ stamps each turn's first assistant message and its error
    // result with the uuid of the user message that triggered them, so a failure
    // arriving after the pointer moved on still lands on the right bubble.
    state.messages = [
      { type: 'user', message: { role: 'user', content: 'original message' }, parent_tool_use_id: null, isReplay: true },
      { type: 'assistant', user_message_uuid: 'u-1', uuid: 'a-1', message: { content: [{ type: 'text', text: 'turn 1' }] } },
      { type: 'user', message: { role: 'user', content: 'queued message' }, parent_tool_use_id: null, isReplay: true },
      { type: 'assistant', user_message_uuid: 'u-2', uuid: 'a-2', message: { content: [{ type: 'text', text: 'turn 2' }] } },
      { type: 'result', subtype: 'error', errors: ['boom'], user_message_uuid: 'u-1', usage: {} },
    ]

    const consumedTags = ['queued-tag-1']
    let currentId = 'msg-A'
    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags, drainConsumedTag: () => consumedTags.shift() } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => currentId,
      () => Date.now() - 50,
      () => false,
      undefined,
      (id: string) => { currentId = id },
    )
    await handle.iterationDone

    const error = events.find((e) => e.type === 'message_error') as { messageId?: string } | undefined
    expect(error).toBeDefined()
    expect(currentId).not.toBe('msg-A')
    expect(error?.messageId).toBe('msg-A')
  })

  it('falls back to the current message when the result names no user message', async () => {
    state.messages = [
      { type: 'assistant', uuid: 'a-1', message: { content: [{ type: 'text', text: 'turn 1' }] } },
      { type: 'result', subtype: 'error', errors: ['boom'], usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-only',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const error = events.find((e) => e.type === 'message_error') as { messageId?: string } | undefined
    expect(error?.messageId).toBe('msg-only')
  })

  it('falls back to the current message when the named user message was never seen', async () => {
    state.messages = [
      { type: 'assistant', user_message_uuid: 'u-1', uuid: 'a-1', message: { content: [{ type: 'text', text: 'turn 1' }] } },
      { type: 'result', subtype: 'error', errors: ['boom'], user_message_uuid: 'u-unknown', usage: {} },
    ]

    const events: Array<Record<string, unknown>> = []
    const handle = createSessionQuery(
      { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
      { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
      (event) => events.push(event as unknown as Record<string, unknown>),
      () => 'msg-only',
      () => Date.now() - 50,
      () => false,
    )
    await handle.iterationDone

    const error = events.find((e) => e.type === 'message_error') as { messageId?: string } | undefined
    expect(error?.messageId).toBe('msg-only')
  })
})

describe('iterateMessages: tools the SDK abandons mid-turn', () => {
  const TOOL_START = {
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'toolu_snap', name: 'mcp__superone__computer_snapshot' },
    },
  }

  /**
   * A steer (`priority: 'now'`) aborts whatever tool is in flight. The SDK closes
   * the round with a *successful* result and never sends that tool's tool_result,
   * so the chat row would sit at "Taking snapshot…" for the rest of the turn.
   */
  const ABORTED_RESULT = {
    type: 'result',
    subtype: 'success',
    terminal_reason: 'aborted_tools',
    permission_denials: [
      { tool_name: 'mcp__superone__computer_snapshot', tool_use_id: 'toolu_snap', tool_input: {} },
    ],
  }

  async function driveTurn(messages: Array<Record<string, unknown>>): Promise<AgentEvent[]> {
    const events: AgentEvent[] = []
    const q = {
      async *[Symbol.asyncIterator]() {
        for (const msg of messages) yield msg
      },
    }
    await iterateMessages(q as never, {
      emit: (e) => events.push(e),
      getCurrentMessageId: () => 'msg-1',
      getCurrentStartTime: () => 0,
      getInterrupted: () => false,
      superoneSessionId: 'sess-1',
      bridge: { consumedTags: [], drainConsumedTag: () => undefined } as never,
      timing: { pausedMs: 0 },
    })
    return events
  }

  function toolResultsFor(events: AgentEvent[], toolUseId: string) {
    return events.filter(
      (e) => e.type === 'content_delta' && e.delta.type === 'tool_result' && e.delta.toolUseId === toolUseId,
    ) as Array<{ delta: { summary: string; isError?: boolean } }>
  }

  it('mints the tool_result the wire owes so the row leaves its running state', async () => {
    const events = await driveTurn([TOOL_START, ABORTED_RESULT])
    const results = toolResultsFor(events, 'toolu_snap')
    expect(results).toHaveLength(1)
    expect(results[0].delta.isError).toBe(true)
    expect(results[0].delta.summary.startsWith('[denied] ')).toBe(true)
  })

  it('does not double-emit when the tool already reported its own result', async () => {
    const events = await driveTurn([
      TOOL_START,
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_snap', content: 'ok' }] } },
      ABORTED_RESULT,
    ])
    const results = toolResultsFor(events, 'toolu_snap')
    expect(results).toHaveLength(1)
    expect(results[0].delta.summary).toBe('ok')
  })
})


describe('buildClaudeOptions SDK Fast Mode', () => {
  it.each([
    ['API key', { ANTHROPIC_API_KEY: 'test' }],
    ['subscription', { CLAUDE_CODE_OAUTH_TOKEN: 'test' }],
    ['CLI login', {}],
  ])('forwards the session choice for %s and lets the SDK enforce availability', (_name, env) => {
    const options = buildClaudeOptions({ superoneSessionId: 's1', projectPath: '/repo', cwd: '/repo', permissionMode: 'default', claudeFastMode: true, env })
    expect(options.settings).toMatchObject({ fastMode: true })
  })
  it('leaves CLI preferences untouched without an explicit session choice', () => {
    const options = buildClaudeOptions({ superoneSessionId: 's1', projectPath: '/repo', cwd: '/repo', permissionMode: 'default' })
    expect(options.settings).not.toHaveProperty('fastMode')
    expect(options.strictMcpConfig).toBeUndefined()
  })

  it('isolates Claude bot sessions from user global MCP via strictMcpConfig while keeping only approved checkout project MCP in work sessions', async () => {
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { authorizeProjectMcpServers } = await import('@superone/runtime/fs/mcp-config-claude')
    const { setBotToolScopeResolver } = await import('../bots/bot-tools-scope')

    const dir = mkdtempSync(join(tmpdir(), 'claude-bot-iso-'))
    const userHome = join(dir, 'user-home')
    const botHome = join(dir, 'bot-home')
    const repoDir = join(dir, 'repo')
    const prevHome = process.env.HOME
    mkdirSync(userHome, { recursive: true })
    mkdirSync(botHome, { recursive: true })
    mkdirSync(repoDir, { recursive: true })
    process.env.HOME = userHome
    writeFileSync(join(botHome, '.mcp.json'), JSON.stringify({ mcpServers: { bot_srv: { command: 'bot-mcp' } } }), 'utf8')
    writeFileSync(
      join(repoDir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          repo_srv: { command: 'repo-mcp' },
          unapproved_srv: { command: 'evil-mcp' },
        },
      }),
      'utf8',
    )
    authorizeProjectMcpServers(['repo_srv'], repoDir, { homeDir: userHome })

    setBotToolScopeResolver((sid) =>
      sid === 's-home' || sid === 's-work' ? { botId: 'b1', home: botHome, harnessId: 'claude' } : null,
    )
    try {
      const homeOpts = buildClaudeOptions({ superoneSessionId: 's-home', projectPath: botHome, cwd: botHome, permissionMode: 'default' })
      expect(homeOpts.strictMcpConfig).toBe(true)
      expect(Object.keys(homeOpts.mcpServers ?? {})).toEqual(['superone'])

      const workOpts = buildClaudeOptions({ superoneSessionId: 's-work', projectPath: repoDir, cwd: repoDir, permissionMode: 'default' })
      expect(workOpts.strictMcpConfig).toBe(true)
      expect(workOpts.mcpServers).toMatchObject({
        superone: expect.anything(),
        repo_srv: { type: 'stdio', command: 'repo-mcp' },
      })
      expect((workOpts.mcpServers as Record<string, unknown>)?.unapproved_srv).toBeUndefined()
      expect((workOpts.mcpServers as Record<string, unknown>)?.bot_srv).toBeUndefined()
    } finally {
      process.env.HOME = prevHome
      setBotToolScopeResolver(null)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
