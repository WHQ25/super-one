import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import {
  createCodexAgentEventMapper,
  mapCodexThreadItem,
} from './agent-event-mapper'
import {
  fetchCodexRateLimitSnapshot,
  resolveCodexAutoResumeResetAt,
} from './protocol-v149'

describe('Codex AgentEvent mapper', () => {
  it('keeps a sleeping turn active and clears the indicator on wake or interruption', () => {
    const events: AgentEvent[] = []
    const mapper = createCodexAgentEventMapper({ messageId: 'reply', turnId: 'current', emit: (event) => events.push(event) })
    const item = { id: 'sleep', type: 'sleep', durationMs: 60_000 }
    mapper.start('thread')
    mapper.apply({ method: 'item/started', params: { threadId: 'thread', turnId: 'older', item } })
    mapper.apply({ method: 'item/started', params: { threadId: 'thread', turnId: 'current', item } })
    mapper.apply({ method: 'item/completed', params: { threadId: 'thread', turnId: 'current', item: { ...item, id: 'older-sleep' } } })
    expect(events.filter((event) => event.type === 'agent_sleep')).toEqual([{ type: 'agent_sleep', sleeping: true }])
    expect(events).not.toContainEqual({ type: 'status_change', status: 'idle' })

    mapper.apply({ method: 'item/completed', params: { threadId: 'thread', turnId: 'current', item } })
    mapper.apply({ method: 'item/started', params: { threadId: 'thread', turnId: 'current', item: { ...item, id: 'next-sleep' } } })
    mapper.apply({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'current', status: 'interrupted' } } })
    expect(events.filter((event) => event.type === 'agent_sleep').map((event) => event.sleeping)).toEqual([true, false, true, false])
    expect(events.at(-1)).toEqual({ type: 'status_change', status: 'idle' })
  })

  it('counts retried errors and attaches structured failure detail when the turn gives up', () => {
    const events: AgentEvent[] = []
    const mapper = createCodexAgentEventMapper({
      messageId: 'message-retry',
      emit: (event) => events.push(event),
      model: 'gpt-5.4',
      now: () => 1_000,
    })

    mapper.start('thread-retry')
    // Retried errors are not terminal — they must not surface as a failure…
    mapper.apply({ method: 'error', params: { message: 'stream reset', willRetry: true } })
    mapper.apply({ method: 'error', params: { message: 'stream reset', willRetry: true } })
    expect(events.some((e) => e.type === 'message_error')).toBe(false)

    // …but the give-up must report how many attempts they burned.
    mapper.apply({ method: 'error', params: { message: 'API error (status 429): rate limit reached' } })

    const failure = events.find((e) => e.type === 'message_error')
    expect(failure).toMatchObject({
      messageId: 'message-retry',
      errorInfo: {
        raw: 'API error (status 429): rate limit reached',
        code: 'rate_limit',
        httpStatus: 429,
        retries: { attempts: 2 },
      },
    })
  })

  it('projects the desktop item, usage, MCP, and lifecycle semantics', () => {
    const events: AgentEvent[] = []
    const mapper = createCodexAgentEventMapper({
      messageId: 'message-1',
      emit: (event) => events.push(event),
      model: 'gpt-5.4',
      now: () => 1_000,
    })

    mapper.start('thread-1')
    mapper.apply({
      method: 'item/started',
      params: { item: { id: 'reason-1', type: 'reasoning', summary: [{ text: 'Inspect' }] } },
    })
    mapper.apply({
      method: 'item/reasoning/summary_text_delta',
      params: { itemId: 'reason-1', delta: ' details' },
    })
    mapper.apply({
      method: 'item/started',
      params: { item: { id: 'answer-1', type: 'agentMessage', text: '' } },
    })
    const delta = mapper.apply({
      method: 'item/agentMessage/delta',
      params: { itemId: 'answer-1', delta: 'done' },
    })
    mapper.apply({
      method: 'thread/tokenUsage/updated',
      params: {
        tokenUsage: {
          last: { inputTokens: 12, cachedInputTokens: 2, outputTokens: 4 },
          total: { inputTokens: 12, cachedInputTokens: 2, outputTokens: 4 },
          modelContextWindow: 128_000,
        },
      },
    })
    mapper.apply({
      method: 'mcpServer/startupStatus/updated',
      params: { name: 'superone', status: 'ready' },
    })
    mapper.apply({
      method: 'turn/completed',
      params: { turn: { id: 'turn-1', status: 'completed' } },
    })

    expect(delta.textDelta).toBe('done')
    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'status_change',
      'codex_thread_started',
      // An empty reply draws nothing until its text arrives.
      'content_delta',
      'content_delta',
      'content_delta',
      'message_usage',
      'codex_mcp_startup',
      'codex_turn_metadata',
      'message_complete',
      'status_change',
    ])
    const complete = events.find((event) => event.type === 'message_complete')
    expect(complete?.metadata?.codex).toMatchObject({
      threadId: 'thread-1',
      turnId: 'turn-1',
      model: 'gpt-5.4',
      usage: { lastInputTokens: 12, lastOutputTokens: 4, contextWindow: 128_000 },
    })
    expect((complete?.metadata?.codex as unknown as { finalResponse: string }).finalResponse).toBe('done')
    expect(complete?.metadata?.codex?.items).toEqual([])
    expect(events.flatMap(event => event.type === 'content_delta' ? [event.delta] : [])).toMatchObject([
      { type: 'thinking', id: 'reason-1', thinking: 'Inspect' },
      { type: 'thinking', id: 'reason-1', thinking: ' details' },
      { type: 'text', id: 'answer-1', text: 'done' },
    ])
  })

  it('does not treat async attention-only messages as the turn final response', () => {
    const events: AgentEvent[] = []
    const mapper = createCodexAgentEventMapper({
      messageId: 'message-async',
      emit: (event) => events.push(event),
      now: () => 1_000,
    })
    mapper.start('thread-async')
    mapper.apply({
      method: 'item/completed',
      params: { item: { id: 'note-1', type: 'agentMessage', delivery: 'async', text: 'ping', questions: null } },
    })
    expect(events.some((event) => event.type === 'message_complete')).toBe(false)
    mapper.apply({
      method: 'turn/completed',
      params: { turn: { id: 'turn-async', status: 'completed' } },
    })
    const complete = events.find((event) => event.type === 'message_complete')
    expect((complete?.metadata?.codex as { finalResponse?: string } | undefined)?.finalResponse).toBe('')
  })

  it('preserves MCP tool result _meta auth challenges', () => {
    expect(mapCodexThreadItem({
      id: 'mcp-1',
      type: 'mcpToolCall',
      server: 'linear',
      tool: 'list_issues',
      status: 'failed',
      result: {
        content: [],
        _meta: { 'mcp/www_authenticate': { authorizationUrl: 'https://auth.example/go' } },
      },
    })).toMatchObject({
      id: 'mcp-1',
      type: 'mcp_tool_call',
      authRequired: true,
      error: { message: 'MCP authentication required' },
      result: {
        meta: { 'mcp/www_authenticate': { authorizationUrl: 'https://auth.example/go' } },
      },
    })
  })

  it('does not mark a user-denied MCP tool as an auth challenge', () => {
    expect(mapCodexThreadItem({
      id: 'mcp-deny',
      type: 'mcpToolCall',
      server: 'linear',
      tool: 'list_issues',
      status: 'failed',
      error: { message: 'User denied the request' },
    })).toMatchObject({
      id: 'mcp-deny',
      error: { message: 'User denied the request' },
    })
    expect(mapCodexThreadItem({
      id: 'mcp-deny',
      type: 'mcpToolCall',
      server: 'linear',
      tool: 'list_issues',
      status: 'failed',
      error: { message: 'User denied the request' },
    })).not.toHaveProperty('authRequired')
  })

  it('keeps desktop Grok-style collaboration item normalization', () => {
    expect(mapCodexThreadItem({
      id: 'collab-1',
      type: 'collabAgentToolCall',
      tool: 'spawn_agent',
      status: 'completed',
      new_thread_id: 'child-1',
      agents_states: { 'child-1': { status: 'running', message: 'working' } },
    })).toMatchObject({
      id: 'collab-1',
      type: 'collab_tool_call',
      tool: 'spawnAgent',
      receiverThreadIds: ['child-1'],
      agentsStates: { 'child-1': { status: 'running', message: 'working' } },
    })
  })

  it('maps contextCompaction lifecycle to the shared compact UI without a Codex item', () => {
    const events: AgentEvent[] = []
    let now = 500
    const mapper = createCodexAgentEventMapper({
      messageId: 'compact-message',
      emit: (event) => events.push(event),
      turnKind: 'compact',
      now: () => now,
    })

    mapper.start('thread-1')
    mapper.apply({
      method: 'thread/tokenUsage/updated',
      params: {
        tokenUsage: {
          last: { inputTokens: 9_000, cachedInputTokens: 0, outputTokens: 0 },
          total: { inputTokens: 9_000, cachedInputTokens: 0, outputTokens: 0 },
          modelContextWindow: 128_000,
        },
      },
    })
    now = 1_000
    mapper.apply({
      method: 'item/started',
      params: {
        turnId: 'compact-turn',
        startedAtMs: 1_000,
        item: { id: 'compact-item', type: 'contextCompaction' },
      },
    })
    now = 2_250
    mapper.apply({
      method: 'item/completed',
      params: {
        turnId: 'compact-turn',
        completedAtMs: 2_250,
        item: { id: 'compact-item', type: 'contextCompaction' },
      },
    })
    mapper.apply({
      method: 'thread/compacted',
      params: { threadId: 'thread-1', turnId: 'compact-turn' },
    })

    const compactEvents = events.filter((event) => event.type === 'compact_boundary')
    expect(compactEvents).toEqual([{
      type: 'compact_boundary',
      trigger: 'manual',
      preTokens: 9_000,
      postTokens: 9_000,
      durationMs: 1_250,
      messageId: 'compact-message',
    }])
    expect(events.filter((event) => event.type === 'status_indicator')).toEqual([
      { type: 'status_indicator', indicator: 'compacting' },
      { type: 'status_indicator', indicator: null, compactResult: 'success' },
    ])
    expect(mapper.items()).toEqual([])
  })

  it('emits multiple distinct compactions within one turn while deduplicating completed items', () => {
    const events: AgentEvent[] = []
    const mapper = createCodexAgentEventMapper({ messageId: 'message', emit: event => events.push(event) })
    mapper.start('thread')
    for (const id of ['first', 'second']) {
      mapper.apply({ method: 'item/started', params: { turnId: 'turn', item: { id, type: 'contextCompaction' } } })
      mapper.apply({ method: 'item/completed', params: { turnId: 'turn', item: { id, type: 'contextCompaction' } } })
      mapper.apply({ method: 'item/completed', params: { turnId: 'turn', item: { id, type: 'contextCompaction' } } })
      mapper.apply({ method: 'thread/compacted', params: { turnId: 'turn', threadId: 'thread' } })
    }
    expect(events.filter(event => event.type === 'compact_boundary')).toHaveLength(2)
  })

  it('keeps a moderated agent message as its text', () => {
    expect(mapCodexThreadItem({
      id: 'answer-1',
      type: 'agentMessage',
      text: 'Answer',
      moderation: { moderated: true, display: { action: 'hide', blockType: 'wellbeing' } },
    })).toEqual({ id: 'answer-1', type: 'agent_message', text: 'Answer' })
    expect(mapCodexThreadItem({
      id: 'answer-2',
      type: 'agentMessage',
      text: 'Answer',
      moderation: {
        moderated: true,
        display: { version: 1, mode: 'hide', replacement: { kind: 'wellbeingPromptHelpline' } },
      },
    })).toEqual({ id: 'answer-2', type: 'agent_message', text: 'Answer' })
  })

  it('keeps async agent delivery out of the inline final response', () => {
    const events: AgentEvent[] = []
    const mapper = createCodexAgentEventMapper({ messageId: 'm', emit: (event) => events.push(event) })
    mapper.start('t')
    const questions = [
      { title: 'Which environment?', options: ['Staging', 'Production'] },
      { title: 'What deadline?', options: null },
    ]
    mapper.apply({ method: 'item/started', params: { item: { id: 'bg', type: 'agentMessage', text: '', delivery: 'async', questions } } })
    expect(mapper.apply({ method: 'item/agentMessage/delta', params: { itemId: 'bg', delta: 'background' } }).textDelta).toBeNull()
    mapper.apply({ method: 'item/completed', params: { item: { id: 'bg', type: 'agentMessage', text: 'background', delivery: 'async' } } })
    mapper.apply({ method: 'item/completed', params: { item: { id: 'inline', type: 'agentMessage', text: 'answer' } } })
    mapper.apply({ method: 'turn/completed', params: { turn: { id: 'turn', status: 'completed' } } })
    const complete = events.find((event) => event.type === 'message_complete')
    expect(complete?.metadata?.codex?.finalResponse).toBe('answer')
    expect(mapper.items()[0]).toMatchObject({ delivery: 'async', text: 'background', questions })
  })

  it('preserves 149 image failures and structured safety errors', () => {
    expect(mapCodexThreadItem({
      id: 'image',
      type: 'imageGeneration',
      status: 'failed',
      failure: { type: 'usageLimitExceeded', limitId: 'images', resetsAt: 42 },
    })).toMatchObject({ failure: { type: 'usageLimitExceeded', limitId: 'images', resetsAt: 42 } })

    const events: AgentEvent[] = []
    const mapper = createCodexAgentEventMapper({ messageId: 'm', emit: (event) => events.push(event) })
    mapper.start('t')
    mapper.apply({
      method: 'error',
      params: { message: 'review denied', codexErrorInfo: 'misalignmentPolicyViolation' },
    })
    expect(events.find((event) => event.type === 'message_error')).toMatchObject({
      errorInfo: { code: 'misalignmentPolicyViolation' },
    })
  })

  it('attaches resetsAt on usageLimitExceeded only when exhausted windows reset within 5 hours', () => {
    const nowMs = Date.UTC(2026, 11, 23, 7, 15, 0)
    const nowSec = Math.floor(nowMs / 1000)

    const within5h: AgentEvent[] = []
    const m1 = createCodexAgentEventMapper({ messageId: 'm1', emit: (event) => within5h.push(event), now: () => nowMs })
    m1.start('t1')
    m1.apply({
      method: 'account/rateLimits/updated',
      params: {
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec + 4_560 },
          secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: nowSec + 86_400 },
        },
      },
    })
    m1.apply({
      method: 'account/rateLimits/updated',
      params: { rateLimits: { rateLimitReachedType: 'rate_limit_reached' } },
    })
    m1.apply({
      method: 'error',
      params: { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' },
    })
    expect(within5h.find((event) => event.type === 'message_error')).toMatchObject({
      errorInfo: { code: 'usageLimitExceeded', resetsAt: nowSec + 4_560 },
    })

    const over5h: AgentEvent[] = []
    const m2 = createCodexAgentEventMapper({ messageId: 'm2', emit: (event) => over5h.push(event), now: () => nowMs })
    m2.start('t2')
    m2.apply({
      method: 'account/rateLimits/updated',
      params: {
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec + 3_600 },
          secondary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: nowSec + 6 * 3_600 },
        },
      },
    })
    m2.apply({
      method: 'error',
      params: { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' },
    })
    const overError = over5h.find((event) => event.type === 'message_error')
    expect(overError).toMatchObject({ errorInfo: { code: 'usageLimitExceeded' } })
    expect(overError?.type === 'message_error' ? overError.errorInfo?.resetsAt : undefined).toBeUndefined()

    expect(resolveCodexAutoResumeResetAt({
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec + 5 * 3_600 },
      secondary: null,
      rateLimitReachedType: null,
    }, nowMs)).toBe(nowSec + 5 * 3_600)
    expect(resolveCodexAutoResumeResetAt({
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec + 5 * 3_600 + 1 },
      secondary: null,
      rateLimitReachedType: null,
    }, nowMs)).toBeUndefined()
    expect(resolveCodexAutoResumeResetAt({
      primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: nowSec + 600 },
      secondary: null,
      rateLimitReachedType: null,
    }, nowMs)).toBeUndefined()
    expect(resolveCodexAutoResumeResetAt({
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec - 1 },
      secondary: null,
      rateLimitReachedType: null,
    }, nowMs)).toBeUndefined()
    expect(resolveCodexAutoResumeResetAt({
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: null },
      secondary: null,
      rateLimitReachedType: null,
    }, nowMs)).toBeUndefined()
  })

  it('fetches structured rate limits and returns null on RPC failure', async () => {
    const ok = await fetchCodexRateLimitSnapshot({
      request: async () => ({
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        },
      }),
    })
    expect(ok).toEqual({
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_800_000_000 },
      secondary: null,
      rateLimitReachedType: null,
    })
    const failed = await fetchCodexRateLimitSnapshot({
      request: async () => {
        throw new Error('unsupported')
      },
    })
    expect(failed).toBeNull()
  })
})

describe('provider item lifecycle timestamps', () => {
  it('restores recorded reasoning times instead of timing history parsing', () => {
    expect(mapCodexThreadItem({ type: 'reasoning', id: 'r', summary: ['done'], startedAtMs: 1000, completedAtMs: 1300 }, undefined, () => 9000))
      .toMatchObject({ startedAt: 1000, endedAt: 1300 })
    expect(mapCodexThreadItem({ type: 'reasoning', id: 'old', summary: ['old'], startedAtMs: null, completedAtMs: null }, undefined, () => 9000))
      .toMatchObject({ startedAt: 9000, endedAt: 9000 })
  })
  it('uses recorded generation duration and ignores reversed timestamps', () => {
    expect(mapCodexThreadItem({ type: 'imageGeneration', id: 'image', savedPath: '/tmp/image.png', startedAtMs: 1000, completedAtMs: 1800 }))
      .toMatchObject({ generationMs: 800, savedPath: '/tmp/image.png' })
    expect(mapCodexThreadItem({ type: 'imageGeneration', id: 'bad', startedAtMs: 1800, completedAtMs: 1000 })).not.toHaveProperty('generationMs')
  })
})
