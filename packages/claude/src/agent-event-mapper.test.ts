import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import {
  createClaudeAgentEventMapper,
  isResumeDropsTurnRefusal,
  RESUME_DROPS_TURN_REFUSAL_PREFIX,
} from './agent-event-mapper'

describe('createClaudeAgentEventMapper', () => {
  it.each(['info', 'notice', 'suggestion', 'warning'])('preserves %s system notices as complete system rows with literal text', (level) => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: '', emit: event => events.push(event) })
    mapper.apply({ type: 'system', subtype: 'informational', uuid: 'notice-1', session_id: 's', level, content: '<b>Hook failed</b> [retry](https://example.com)' })
    expect(events).toEqual([expect.objectContaining({
      type: 'user_message_appended',
      message: expect.objectContaining({ providerId: 'system', role: 'assistant', status: 'complete',
        content: [{ type: 'text', text: '<b>Hook failed</b> [retry](https://example.com)' }],
        metadata: { systemNotice: { source: 'Claude Code', level } },
      }),
    })])
  })

  it.each(['ENOSPC', 'EDQUOT'])('reports %s after result without changing the completed turn', (errorCode) => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: event => events.push(event) })
    mapper.apply({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
    mapper.apply({ type: 'system', subtype: 'session_writes_lost', uuid: 'lost', session_id: 's', error_code: errorCode,
      lost: ['transcript', 'global_config'], transcript_session_ids: ['previous', 's'] })
    expect(events.filter(e => e.type === 'message_complete')).toHaveLength(1)
    expect(events.some(e => e.type === 'message_error')).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'user_message_appended', message: {
      metadata: { systemNotice: { source: 'Claude Code', level: 'warning', code: errorCode,
        details: { lost: ['transcript', 'global_config'], transcriptSessionIds: ['previous', 's'] } } },
    } })
  })

  it('maps mod ui messages and shares reported plugin errors across per-turn mappers', () => {
    const events: AgentEvent[] = []
    const reportedPluginErrors = new Set<string>()
    const init = {
      type: 'system',
      subtype: 'init',
      session_id: 's1',
      plugin_errors: [{ plugin: 'broken@acme', type: 'generic-error', message: 'bad manifest' }],
    }
    for (const messageId of ['turn-1', 'turn-2']) {
      const mapper = createClaudeAgentEventMapper({ messageId, emit: (event) => events.push(event), reportedPluginErrors })
      mapper.apply(init as never)
      mapper.apply({ type: 'system', subtype: 'ui_log', plugin: 'probe', text: messageId } as never)
    }

    expect(events.filter((e) => e.type === 'plugin_notice')).toEqual([
      { type: 'plugin_notice', kind: 'log', plugin: 'broken@acme', text: 'bad manifest', level: 'error' },
      { type: 'plugin_notice', kind: 'log', plugin: 'probe', text: 'turn-1' },
      { type: 'plugin_notice', kind: 'log', plugin: 'probe', text: 'turn-2' },
    ])
  })

  it('tags a later command list with the terminal-bound names a previous turn\'s init gave', () => {
    const events: AgentEvent[] = []
    const terminalSlashCommands = { names: undefined }
    const first = createClaudeAgentEventMapper({ messageId: 'turn-1', emit: (event) => events.push(event), terminalSlashCommands })
    first.apply({ type: 'system', subtype: 'init', session_id: 's1', terminal_slash_commands: ['exit'] } as never)
    const second = createClaudeAgentEventMapper({ messageId: 'turn-2', emit: (event) => events.push(event), terminalSlashCommands })
    second.apply({ type: 'system', subtype: 'commands_changed', commands: [{ name: 'exit', description: '' }, { name: 'review', description: '' }] } as never)

    expect(events.find((e) => e.type === 'session_commands')).toEqual({
      type: 'session_commands',
      commands: [
        { name: 'exit', description: '', argumentHint: '', isSkill: false, terminalBound: true },
        { name: 'review', description: '', argumentHint: '', isSkill: false },
      ],
    })
  })

  it('maps streaming text, thinking, tool input, and stream boundaries like desktop', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({
      messageId: 'm1',
      emit: (event) => events.push(event),
      now: () => 123,
    })

    mapper.apply({
      type: 'stream_event',
      parent_tool_use_id: 'parent-1',
      event: { type: 'message_start', message: { id: 'api-1', model: 'claude-x' } },
    })
    mapper.apply({
      type: 'stream_event',
      parent_tool_use_id: 'parent-1',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
    })
    mapper.apply({
      type: 'stream_event',
      parent_tool_use_id: 'parent-1',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'reason' } },
    })
    mapper.apply({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'Bash' } },
    })
    mapper.apply({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"command":' } },
    })
    const text = mapper.apply({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'hello' } },
    })
    mapper.apply({ type: 'stream_event', event: { type: 'message_stop' } })

    expect(text.textDelta).toBe('hello')
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'stream_message_start', messageId: 'm1', apiMessageId: 'api-1' }),
      expect.objectContaining({ type: 'content_delta', delta: expect.objectContaining({ type: 'thinking', thinking: 'reason', parentToolUseId: 'parent-1' }) }),
      expect.objectContaining({ type: 'content_delta', delta: expect.objectContaining({ type: 'tool_use', toolUseId: 'tu1', status: 'streaming' }) }),
      expect.objectContaining({ type: 'tool_input_delta', toolUseId: 'tu1', partialJson: '{"command":' }),
      expect.objectContaining({ type: 'content_delta', delta: { type: 'text', text: 'hello', parentToolUseId: null } }),
      expect.objectContaining({ type: 'stream_message_stop', messageId: 'm1' }),
    ]))
  })

  it('marks a tool result a plugin rewrote (tool_result_meta.rewritten_by_plugin)', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })
    mapper.apply({ type: 'assistant', uuid: 'u-tool', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: {} }, { type: 'tool_use', id: 'tu2', name: 'Read', input: {} }] } })
    mapper.apply({
      type: 'user',
      uuid: 'u-result',
      tool_result_meta: [{ id: 'tu1', rewritten_by_plugin: true, screened_by_plugin: true }, { id: 'tu2', screened_by_plugin: true }],
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'hi\n[rewritten]' }, { type: 'tool_result', tool_use_id: 'tu2', content: 'file' }] },
    })
    const results = events.flatMap((e) => (e.type === 'content_delta' && e.delta.type === 'tool_result' ? [e.delta] : []))
    expect(results.map((r) => [r.toolUseId, 'rewrittenByPlugin' in r ? r.rewrittenByPlugin : undefined])).toEqual([['tu1', true], ['tu2', undefined]])
  })

  it('evicts only the refused partial on a refusal fallback, never the turn\'s earlier work', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })

    // A completed tool round, then the primary model's refused partial.
    mapper.apply({ type: 'assistant', uuid: 'u-tool', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: {} }] } })
    mapper.apply({ type: 'user', uuid: 'u-result', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } })
    mapper.apply({ type: 'assistant', uuid: 'u-refused', message: { content: [{ type: 'text', text: 'I can help with' }] } })
    mapper.apply({
      type: 'system',
      subtype: 'model_refusal_fallback',
      trigger: 'refusal',
      original_model: 'claude-opus-5[1m]',
      fallback_model: 'claude-opus-4-8',
      api_refusal_category: 'cyber',
      retracted_message_uuids: ['u-refused'],
    })
    // The replacement names what it supersedes; the ledger already forgot it.
    mapper.apply({ type: 'assistant', uuid: 'u-retry', supersedes: ['u-refused'], message: { content: [{ type: 'text', text: 'Sure' }] } })

    const retracted = events.filter((e) => e.type === 'content_retracted')
    expect(retracted).toEqual([
      { type: 'content_retracted', messageId: 'm1', blocks: [{ type: 'text', text: 'I can help with' }] },
    ])
    expect(events.some((e) => e.type === 'model_fallback' && e.refusalCategory === 'cyber')).toBe(true)
  })

  it('evicts the tool row a dead stream opened once the SDK silently retries the call', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })

    // Attempt 1 opens an Agent row, then the socket dies: no assistant frame,
    // no api_retry — the SDK just starts over with new block ids.
    mapper.apply({ type: 'stream_event', event: { type: 'message_start', message: { id: 'api-dead', model: 'claude-opus-5' } } })
    mapper.apply({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-dead', name: 'Agent' } } })
    mapper.apply({ type: 'stream_event', event: { type: 'message_start', message: { id: 'api-live', model: 'claude-opus-5' } } })
    mapper.apply({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-live', name: 'Agent' } } })
    mapper.apply({ type: 'assistant', uuid: 'u-live', message: { id: 'api-live', content: [{ type: 'tool_use', id: 'tu-live', name: 'Agent', input: { prompt: 'x' } }] } })
    mapper.apply({ type: 'user', uuid: 'u-result', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-live', content: 'done' }] } })
    mapper.apply({ type: 'result', subtype: 'success', usage: {} })

    const retractedAt = events.findIndex((e) => e.type === 'content_retracted')
    const liveStartAt = events.findIndex((e) => e.type === 'stream_message_start' && e.apiMessageId === 'api-live')
    expect(events.filter((e) => e.type === 'content_retracted')).toEqual([
      { type: 'content_retracted', messageId: 'm1', blocks: [{ type: 'tool_use', toolUseId: 'tu-dead' }] },
    ])
    expect(retractedAt).toBeGreaterThan(-1)
    expect(retractedAt).toBeLessThan(liveStartAt)
  })

  it('evicts a dead stream\'s leftovers at end of turn unless the user interrupted', () => {
    const run = (isInterrupted: boolean): AgentEvent[] => {
      const events: AgentEvent[] = []
      const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event), isInterrupted: () => isInterrupted })
      mapper.apply({ type: 'stream_event', event: { type: 'message_start', message: { id: 'api-dead', model: 'claude-opus-5' } } })
      mapper.apply({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-dead', name: 'Agent' } } })
      mapper.apply({ type: 'result', subtype: 'error_during_execution', errors: ['stream idle timeout'], usage: {} })
      return events.filter((e) => e.type === 'content_retracted')
    }

    expect(run(false)).toEqual([
      { type: 'content_retracted', messageId: 'm1', blocks: [{ type: 'tool_use', toolUseId: 'tu-dead' }] },
    ])
    expect(run(true)).toEqual([])
  })

  it('preserves desktop tool-result classification and task metadata', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })

    mapper.apply({
      type: 'assistant',
      message: { content: [
        { type: 'tool_use', id: 'bash-1', name: 'Bash', input: { command: 'false' } },
        { type: 'tool_use', id: 'task-1', name: 'TaskCreate', input: { subject: 'Ship' } },
      ] },
    })
    mapper.apply({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'bash-1', content: 'Exit code 1', is_error: true }] },
      tool_use_result: 'Error: Exit code 1',
    })
    mapper.apply({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'task-1', content: '{"task":{"id":"7","subject":"Ship"}}' }] },
      tool_use_result: { task: { id: '7', subject: 'Ship' } },
    })

    const results = events.filter(
      (event): event is Extract<AgentEvent, { type: 'content_delta' }> =>
        event.type === 'content_delta' && event.delta.type === 'tool_result',
    )
    expect(results[0]?.delta).toMatchObject({ toolUseId: 'bash-1' })
    expect(results[0]?.delta && 'isError' in results[0].delta).toBe(false)
    expect(results[1]?.delta).toMatchObject({
      toolUseId: 'task-1',
      todoToolName: 'TaskCreate',
      toolTodos: [{ content: 'Ship', status: 'pending', taskId: '7' }],
    })
  })

  it('carries an Artifact page title beside the model-facing result text', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })
    const text = 'Published /tmp/a.html at https://claude.ai/artifact/9aV (Version 1, version id 1792092641-f221)'

    mapper.apply({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'art-1', name: 'Artifact', input: { file_path: '/tmp/a.html' } }] } })
    mapper.apply({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'art-1', content: text }] },
      tool_use_result: { url: 'https://claude.ai/artifact/9aV', path: '/tmp/a.html', title: 'Artifact Tool Check' },
    })

    const result = events.find((event) => event.type === 'content_delta' && event.delta.type === 'tool_result')
    expect(result).toMatchObject({ delta: { toolUseId: 'art-1', summary: text, resultTitle: 'Artifact Tool Check' } })
  })

  it('maps rich system, progress, suggestion, and rate-limit events', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })

    mapper.apply({ type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'lint', hook_event: 'PostToolUse' })
    mapper.apply({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 100 } })
    mapper.apply({ type: 'system', subtype: 'task_started', task_id: 'bg1', tool_use_id: 'tu1', description: 'work' })
    mapper.apply({ type: 'system', subtype: 'task_progress', task_id: 'bg1', description: 'half', usage: { total_tokens: 9, tool_uses: 2, duration_ms: 50 } })
    mapper.apply({ type: 'tool_progress', tool_use_id: 'tu1', tool_name: 'Bash', elapsed_time_seconds: 2 })
    mapper.apply({ type: 'prompt_suggestion', suggestion: 'next' })
    mapper.apply({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.8 } })

    expect(events.map((event) => event.type)).toEqual([
      'hook_started',
      'compact_boundary',
      'task_started',
      'task_progress',
      'tool_progress',
      'prompt_suggestion',
      'rate_limit',
    ])
  })

  it('does not count an ambient housekeeping task as live background work', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })

    mapper.apply({ type: 'system', subtype: 'task_started', task_id: 'amb1', tool_use_id: 'tu1', description: 'watcher', ambient: true })
    mapper.apply({ type: 'result', subtype: 'success', session_id: 'sdk-session', result: 'done' })

    const statuses = events.filter((e) => e.type === 'status_change').map((e) => (e as { status: string }).status)
    expect(statuses).toContain('idle')
    expect(statuses).not.toContain('background')
  })

  it('marks a forked slash command task as skip_transcript, not a subagent card', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })

    // SDK 0.3.330 wire for `/code-review`: no launching tool_use, transcript skipped.
    mapper.apply({ type: 'system', subtype: 'task_started', task_id: 'fork1', description: '/code-review', subagent_type: 'general-purpose', task_type: 'local_agent', skip_transcript: true, ambient: true, spawn_depth: 1, is_backgrounded: false })
    mapper.apply({ type: 'system', subtype: 'task_started', task_id: 'a1', tool_use_id: 'tu1', description: 'helper', task_type: 'local_agent', spawn_depth: 1, parent_task_id: 'fork1' })

    expect(events.filter((e) => e.type === 'task_started')).toEqual([
      expect.objectContaining({ taskId: 'fork1', taskType: 'local_agent', skipTranscript: true, spawnDepth: 1 }),
      expect.objectContaining({ taskId: 'a1', toolUseId: 'tu1', skipTranscript: false, spawnDepth: 1 }),
    ])
  })

  it('re-emits a backgrounded task_started event on task_updated patch.is_backgrounded', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })

    mapper.apply({ type: 'system', subtype: 'task_started', task_id: 'fg1', tool_use_id: 'tu1', description: 'sleep 10', is_backgrounded: false })
    mapper.apply({ type: 'system', subtype: 'task_updated', task_id: 'fg1', patch: { is_backgrounded: true } })

    const started = events.filter((e) => e.type === 'task_started')
    expect(started).toEqual([
      expect.objectContaining({ taskId: 'fg1', toolUseId: 'tu1', description: 'sleep 10', isBackgrounded: false }),
      expect.objectContaining({ taskId: 'fg1', toolUseId: 'tu1', description: 'sleep 10', isBackgrounded: true }),
    ])
  })

  it('attaches desktop result metadata and terminal events', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({
      messageId: 'm1',
      emit: (event) => events.push(event),
      startedAt: 100,
      now: () => 250,
    })
    mapper.apply({
      type: 'assistant',
      uuid: 'assistant-uuid',
      message: { id: 'step-1', usage: { input_tokens: 7, output_tokens: 1 }, content: [] },
    })
    const result = mapper.apply({
      type: 'result',
      subtype: 'success',
      session_id: 'sdk-session',
      result: 'done',
      duration_api_ms: 90,
      total_cost_usd: 0.01,
      num_turns: 1,
      fast_mode_state: 'off',
      fast_mode_disabled_reason: 'preference',
      modelUsage: {
        'claude-x': {
          inputTokens: 1,
          outputTokens: 2,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          costUSD: 0.001,
          canonicalModel: 'claude-x-canonical',
          provider: 'firstParty',
        },
      },
    })

    expect(result).toMatchObject({ isResult: true, resultIsError: false, resultText: 'done' })
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'message_usage', inputTokens: 7 }),
      expect.objectContaining({
        type: 'message_complete',
        messageId: 'm1',
        metadata: expect.objectContaining({
          durationMs: 150,
          durationApiMs: 90,
          costUsd: 0.01,
          forkAnchorId: 'assistant-uuid',
          usage: expect.objectContaining({ inputTokens: 7 }),
          fastModeState: 'off',
          fastModeDisabledReason: 'preference',
          modelUsage: expect.objectContaining({
            'claude-x': expect.objectContaining({
              canonicalModel: 'claude-x-canonical',
              provider: 'firstParty',
            }),
          }),
        }),
      }),
      expect.objectContaining({ type: 'status_change', status: 'idle' }),
    ]))
  })

  it('records the TTL of the prompt cache a turn wrote', () => {
    const ttlOf = (cacheCreation: Record<string, number> | undefined) => {
      const events: AgentEvent[] = []
      const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })
      mapper.apply({
        type: 'assistant',
        message: { id: 'step-1', usage: { input_tokens: 7, output_tokens: 1, cache_creation: cacheCreation }, content: [] },
      })
      mapper.apply({ type: 'result', subtype: 'success', session_id: 'sdk-session', result: 'done' })
      const complete = events.find((event) => event.type === 'message_complete') as Extract<AgentEvent, { type: 'message_complete' }>
      return complete.metadata?.usage?.cacheTtl
    }

    expect(ttlOf({ ephemeral_1h_input_tokens: 8991, ephemeral_5m_input_tokens: 0 })).toBe('1h')
    expect(ttlOf({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 12 })).toBe('5m')
    expect(ttlOf({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 })).toBeUndefined()
    expect(ttlOf(undefined)).toBeUndefined()
  })

  it('maps a rejected rate-limit result with success subtype to a typed failure', () => {
    const resetsAt = 1_787_635_200
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm-rate-limit', emit: (event) => events.push(event) })

    mapper.apply({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' },
    })
    mapper.apply({
      type: 'assistant',
      error: 'rate_limit',
      message: { id: 'step-rate-limit', model: '<synthetic>', content: [] },
    })
    const result = mapper.apply({
      type: 'result',
      subtype: 'success',
      is_error: true,
      terminal_reason: 'api_error',
      api_error_status: 429,
      errors: [],
      result: "You've hit your session limit · resets 1:20pm (Asia/Shanghai)",
    })

    expect(result.resultIsError).toBe(true)
    expect(events.find((event) => event.type === 'message_complete')).toBeUndefined()
    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_error',
      messageId: 'm-rate-limit',
      error: "You've hit your session limit · resets 1:20pm (Asia/Shanghai)",
      errorInfo: expect.objectContaining({
        code: 'rate_limit',
        httpStatus: 429,
        terminalReason: 'api_error',
        resetsAt,
      }),
    }))
  })

  it('names the command synthetic slash output came from', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm-goal', emit: (event) => events.push(event) })

    mapper.apply({
      type: 'assistant',
      message: { id: 'step-goal', model: '<synthetic>', content: [{ type: 'text', text: 'Goal set: ship it' }] },
      local_command_run: { command: 'goal', args: 'ship it' },
    })
    mapper.apply({ type: 'result', subtype: 'success' })

    expect(events).toContainEqual({ type: 'slash_command_output', messageId: 'm-goal', content: 'Goal set: ship it', command: 'goal' })
  })

  it('does not turn an allowed-warning rate-limit event into a failed turn', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm-warning', emit: (event) => events.push(event) })

    mapper.apply({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed_warning', resetsAt: 1_787_635_200, utilization: 0.8 },
    })
    const result = mapper.apply({ type: 'result', subtype: 'success', result: 'done' })

    expect(result.resultIsError).toBe(false)
    expect(events).toContainEqual(expect.objectContaining({ type: 'message_complete', messageId: 'm-warning' }))
    expect(events.find((event) => event.type === 'message_error')).toBeUndefined()
  })

  it('maps session_init fastModeDisabledReason from system/init', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })
    mapper.apply({
      type: 'system',
      subtype: 'init',
      session_id: 's1',
      model: 'claude-x',
      tools: [],
      mcp_servers: [],
      permissionMode: 'default',
      slash_commands: ['help', 'exit'],
      terminal_slash_commands: ['exit', 'statusline'],
      skills: [],
      claude_code_version: '1',
      cwd: '/tmp',
      fast_mode_state: 'off',
      fast_mode_disabled_reason: 'model_not_allowed',
    })
    expect(events).toContainEqual(expect.objectContaining({
      type: 'session_init',
      session: expect.objectContaining({
        fastModeState: 'off',
        fastModeDisabledReason: 'model_not_allowed',
        slashCommands: ['help', 'exit'],
        terminalSlashCommands: ['exit', 'statusline'],
      }),
    }))
  })

  it('matches SDK resume-drops-turn refusal prefix and rejects unrelated errors', () => {
    expect(isResumeDropsTurnRefusal(`${RESUME_DROPS_TURN_REFUSAL_PREFIX} extra user message`)).toBe(true)
    expect(isResumeDropsTurnRefusal('failure-1; failure-2')).toBe(false)
    expect(isResumeDropsTurnRefusal('Resume rejected')).toBe(false)
  })

  it('decorates typed result errors with the desktop message semantics', () => {
    const events: AgentEvent[] = []
    const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })
    mapper.apply({ type: 'assistant', error: 'model_not_found', message: { content: [] } })
    const result = mapper.apply({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      api_error_status: 404,
      errors: ['missing model'],
    })

    expect(result.resultError).toBe('Model not available for this provider (HTTP 404): missing model')
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'message_error',
        error: 'Model not available for this provider (HTTP 404): missing model',
      }),
      expect.objectContaining({ type: 'status_change', status: 'idle' }),
    ]))
  })
})
