import { describe, expect, it } from 'vitest'
import { applyContentDelta } from '@superone/shared/content-delta'
import type { AgentEvent, ContentBlock } from '@superone/shared/agent-types'
import {
  mapXaiSessionUpdate,
  mapXaiStandaloneNotification,
} from './xai-event-map'
import {
  XAI_FOLLOW_UPS,
  XAI_SESSION_INTERJECTION,
  XAI_SESSION_NOTIFICATION,
  XAI_TASK_BACKGROUNDED,
  XAI_TASK_COMPLETED,
  createXaiCorrelationState,
  noteToolCorrelationFromAgentEvents,
  parseXaiSessionNotificationEnvelope,
} from './xai-state'

describe('ACP xAI AgentEvent mapping', () => {
  it.each(['x.ai/models/update', '_x.ai/models/update'])('maps %s into a model catalog', method => {
    const events = mapXaiStandaloneNotification(method, {
      sessionId: 's1', currentModelId: 'full', availableModels: [
        { modelId: 'fast', name: 'Fast' }, { modelId: 'full', name: 'Full' },
      ],
    }, createXaiCorrelationState())
    expect(events).toEqual([{ type: 'acp_models', status: 'ready', configId: null,
      selectedModelId: 'full', models: [
        { id: 'fast', name: 'Fast', description: '' }, { id: 'full', name: 'Full', description: '' },
      ] }])
  })

  it('echoes a session interjection as a user message', () => {
    const events = mapXaiStandaloneNotification(XAI_SESSION_INTERJECTION, {
      sessionId: 's1', text: 'also check the tests', interjectionId: 'ij-1',
    }, createXaiCorrelationState())
    expect(events).toEqual([{
      type: 'user_message_appended',
      message: expect.objectContaining({
        id: 'ij-1',
        role: 'user',
        content: [{ type: 'text', text: 'also check the tests' }],
      }),
    }])
  })

  it('leaves models/update and interjections to a host that handles them', () => {
    const ctx = { hostHandlesModelsUpdate: true, hostHandlesInterjections: true }
    expect(mapXaiStandaloneNotification('x.ai/models/update', {
      sessionId: 's1', availableModels: [{ modelId: 'fast', name: 'Fast' }],
    }, createXaiCorrelationState(), ctx)).toEqual([])
    expect(mapXaiStandaloneNotification(XAI_SESSION_INTERJECTION, {
      sessionId: 's1', text: 'also check the tests',
    }, createXaiCorrelationState(), ctx)).toEqual([])
  })

  it('parses session notification envelopes and rejects malformed payloads', () => {
    expect(parseXaiSessionNotificationEnvelope({
      session_id: 'session-1',
      update: { session_update: 'subagent_finished' },
      _meta: { event_seq: 3, event_id: 'event-3' },
    })).toMatchObject({
      sessionId: 'session-1',
      eventSeq: 3,
      eventId: 'event-3',
    })
    expect(parseXaiSessionNotificationEnvelope({ update: 'invalid' })).toBeNull()
  })

  it('correlates Grok plain-text subagent spawn ack to toolUseId', () => {
    const state = createXaiCorrelationState()
    noteToolCorrelationFromAgentEvents([{
      type: 'content_delta',
      messageId: 'message-1',
      delta: {
        type: 'tool_result',
        toolUseId: 'spawn-tool',
        summary: [
          'Subagent started in background.',
          'subagent_id: 019fdacb-c941-7893-979b-de49ff78a03f',
          'type: general-purpose',
        ].join('\n'),
        isError: false,
      },
    }], state)
    expect(state.subagentToolById.get('019fdacb-c941-7893-979b-de49ff78a03f')).toBe('spawn-tool')
    // Pure spawn ack must not dual-write bgTaskById (taskId falls back to subagentId).
    expect(state.bgTaskById.has('019fdacb-c941-7893-979b-de49ff78a03f')).toBe(false)
  })

  it('does not rebind subagent_id from a non-spawn tool that echoes the ack', () => {
    const state = createXaiCorrelationState()
    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_use',
          toolName: 'Agent',
          toolUseId: 'spawn-tool',
          input: '{}',
          status: 'complete',
        },
      },
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'spawn-tool',
          summary: 'Subagent started in background.\nsubagent_id: sa-1',
          isError: false,
        },
      },
    ], state)
    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_use',
          toolName: 'TaskOutput',
          toolUseId: 'out-tool',
          input: '{}',
          status: 'complete',
        },
      },
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'out-tool',
          summary: 'Subagent started in background.\nsubagent_id: sa-1',
          isError: false,
        },
      },
    ], state)
    expect(state.subagentToolById.get('sa-1')).toBe('spawn-tool')
  })

  it('does not correlate validate_only workflow tool results to run_id', () => {
    const state = createXaiCorrelationState()
    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'message-1',
        delta: {
          type: 'tool_use',
          toolName: 'Workflow',
          toolUseId: 'smoke-tool',
          input: JSON.stringify({ script: 'let meta = #{ name: "x" };', validate_only: true }),
          status: 'complete',
        },
      },
      {
        type: 'content_delta',
        messageId: 'message-1',
        delta: {
          type: 'tool_result',
          toolUseId: 'smoke-tool',
          summary: JSON.stringify({ run_id: 'wf-smoke', ok: true }),
          isError: false,
        },
      },
    ], state)
    expect(state.smokeWorkflowToolIds.has('smoke-tool')).toBe(true)
    expect(state.workflowToolByRunId.has('wf-smoke')).toBe(false)
  })

  it('correlates workflow progress and drops stale revisions', () => {
    const state = createXaiCorrelationState()
    noteToolCorrelationFromAgentEvents([{
      type: 'content_delta',
      messageId: 'message-1',
      delta: {
        type: 'tool_result',
        toolUseId: 'workflow-tool',
        summary: JSON.stringify({ run_id: 'workflow-1' }),
        isError: false,
      },
    }], state)

    const active = mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'workflow-1',
      revision: 2,
      name: 'review',
      objective: 'Review changes',
      status: 'active',
      current_phase: 'Inspect',
      phases: [{ title: 'Inspect', state: 'active' }],
      agents: [{ agent_id: 'agent-1', label: 'Reviewer', state: 'running', tokens_used: 100 }],
    }, state)
    expect(active[0]).toMatchObject({
      type: 'task_started',
      taskId: 'workflow-1',
      toolUseId: 'workflow-tool',
    })
    expect(active[1]).toMatchObject({
      type: 'task_progress',
      currentPhase: 'Inspect',
    })
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'workflow-1',
      revision: 1,
      status: 'complete',
    }, state)).toEqual([])
  })

  it('maps subagent progress and completion without changing parent usage', () => {
    const state = createXaiCorrelationState({ cwd: '/proj' })
    state.subagentToolById.set('subagent-1', 'subagent-tool')

    const spawned = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'subagent-1',
      child_session_id: 'subagent-1',
      subagent_type: 'explore',
      description: 'Inspect source',
    }, state)
    expect(spawned[0]).toMatchObject({
      type: 'task_started',
      taskId: 'subagent-1',
      toolUseId: 'subagent-tool',
      description: 'Inspect source',
      taskType: 'explore',
    })
    expect(spawned[0]).toMatchObject({
      outputFile: expect.stringContaining('/subagent-1/chat_history.jsonl'),
    })
    const progress = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_progress',
      subagent_id: 'subagent-1',
      child_session_id: 'subagent-1',
      tools_used: ['read_file', 'grep'],
      tokens_used: 500,
      context_window_tokens: 200_000,
    }, state)[0]
    expect(progress).toMatchObject({
      type: 'task_progress',
      taskId: 'subagent-1',
      // Stable id description — never last tools_used element as "active tool"
      description: 'subagent-1',
      activityText: 'read_file, grep',
      outputFile: expect.stringContaining('/subagent-1/chat_history.jsonl'),
    })
    expect(progress).not.toHaveProperty('toolEntries')
    expect(progress).not.toHaveProperty('lastToolName')
    expect(state.lastUsage).toBeNull()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'subagent_finished',
      subagent_id: 'subagent-1',
      child_session_id: 'subagent-1',
      status: 'failed',
      error: 'failed to inspect',
    }, state)[0]).toMatchObject({
      type: 'task_notification',
      taskStatus: 'failed',
      resultText: 'failed to inspect',
      outputFile: expect.stringContaining('/subagent-1/chat_history.jsonl'),
    })
  })

  it('does not bind workflow-owned subagents to the parent workflow toolUseId', () => {
    const state = createXaiCorrelationState()
    state.workflowToolByRunId.set('wf-1', 'workflow-tool')

    expect(mapXaiSessionUpdate({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'child-1',
      subagent_type: 'explore',
      description: 'Scan',
      workflow_run_id: 'wf-1',
    }, state)).toEqual([{
      type: 'task_started',
      taskId: 'child-1',
      description: 'Scan',
      taskType: 'explore',
    }])
    expect(state.workflowOwnedSubagents.has('child-1')).toBe(true)
    // Progress / finish for workflow children is mirrored via workflow_updated — emit nothing.
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'subagent_progress',
      subagent_id: 'child-1',
      tools_used: ['grep'],
      tokens_used: 10,
    }, state)).toEqual([])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'subagent_finished',
      subagent_id: 'child-1',
      status: 'completed',
      output: 'done',
    }, state)).toEqual([])
  })

  it('surfaces result_summary on workflow terminal notification', () => {
    const state = createXaiCorrelationState()
    state.workflowToolByRunId.set('wf-1', 'workflow-tool')
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'wf-1',
      revision: 9,
      name: 'review',
      status: 'complete',
      result_summary: 'All agents agreed: ship it.',
      phases: [{ title: 'Done', state: 'done' }],
    }, state)
    expect(events).toContainEqual(expect.objectContaining({
      type: 'task_notification',
      taskId: 'wf-1',
      toolUseId: 'workflow-tool',
      taskStatus: 'completed',
      resultText: 'All agents agreed: ship it.',
      summary: 'All agents agreed: ship it.',
    }))
  })

  it('maps goal_updated onto session_goal plus task progress', () => {
    const state = createXaiCorrelationState()
    const mid = mapXaiSessionUpdate({
      sessionUpdate: 'goal_updated',
      goal_id: 'g1',
      objective: 'Ship feature',
      status: 'active',
      phase: 'executing',
      tokens_used: 100,
      elapsed_ms: 1000,
    }, state)
    expect(mid[0]).toMatchObject({
      type: 'session_goal',
      goal: { objective: 'Ship feature', status: 'active', phase: 'executing', tokensUsed: 100 },
    })
    expect(mid[1]).toMatchObject({ type: 'task_started', taskId: 'g1', taskType: 'goal' })

    const cleared = mapXaiSessionUpdate({
      sessionUpdate: 'goal_updated',
      goal_id: 'g1',
      objective: 'Ship feature',
      status: 'cleared',
    }, state)
    expect(cleared[0]).toEqual({ type: 'session_goal', goal: null })
  })

  it('maps background tasks and follow-up suggestions with deduplication', () => {
    const state = createXaiCorrelationState()
    const background = {
      tool_call_id: 'bash-tool',
      task_id: 'task-1',
      command: 'sleep 1',
      output_file: '/tmp/task.log',
      description: 'Wait for result',
    }
    expect(mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, background, state)).toEqual([{
      type: 'task_started',
      taskId: 'task-1',
      toolUseId: 'bash-tool',
      description: 'Wait for result',
      taskType: 'bash',
      outputFile: '/tmp/task.log',
    }])
    expect(mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, background, state)).toEqual([])
    expect(mapXaiStandaloneNotification(XAI_TASK_COMPLETED, {
      task_snapshot: {
        task_id: 'task-1',
        output_file: '/tmp/task.log',
        output: 'done',
        completed: true,
        exit_code: 0,
      },
    }, state)[0]).toMatchObject({
      type: 'task_notification',
      taskId: 'task-1',
      taskStatus: 'completed',
    })
    expect(mapXaiStandaloneNotification(XAI_FOLLOW_UPS, {
      response_id: 'response-1',
      suggestions: [{ label: ' Run tests ' }, { label: 'Open PR' }],
    }, state)).toEqual([{
      type: 'prompt_suggestion',
      suggestion: 'Run tests',
      suggestions: ['Run tests', 'Open PR'],
    }])
  })

  it('classifies a background task as a monitor from description or the command prefix', () => {
    expect(mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, {
      tool_call_id: 'mon-tool',
      task_id: 'mon-1',
      command: 'tail -f build.log',
      monitor_description: 'watch the build',
    }, createXaiCorrelationState())).toEqual([{
      type: 'task_started',
      taskId: 'mon-1',
      toolUseId: 'mon-tool',
      description: 'watch the build',
      taskType: 'monitor',
    }])

    expect(mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, {
      tool_call_id: 'mon-tool',
      task_id: 'mon-2',
      command: '[monitor] tail -f build.log',
    }, createXaiCorrelationState())).toEqual([{
      type: 'task_started',
      taskId: 'mon-2',
      toolUseId: 'mon-tool',
      description: '[monitor] tail -f build.log',
      taskType: 'monitor',
    }])
  })

  it('maps a background_tasks snapshot onto the launch tool and ignores a historical failure', () => {
    const state = createXaiCorrelationState()
    const started = mapXaiSessionUpdate({
      sessionUpdate: 'background_tasks',
      tasks: [{
        task_id: 'task-9',
        command: 'bun install',
        description: 'Install deps',
        kind: 'bash',
        status: 'running',
        output_file: '/tmp/sessions/terminal/bash-tool.log',
      }],
    }, state)
    expect(started).toEqual([{
      type: 'task_started',
      taskId: 'task-9',
      toolUseId: 'bash-tool',
      description: 'Install deps',
      taskType: 'bash',
      outputFile: '/tmp/sessions/terminal/bash-tool.log',
    }])

    const moved = mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, {
      task_id: 'late',
      command: 'sleep 1',
      description: 'Wait',
    }, state)
    expect(moved[0]).toMatchObject({ type: 'task_started', taskId: 'late', taskType: 'bash' })
    expect(mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, {
      task_id: 'late',
      tool_call_id: 'bash-late',
      command: 'sleep 1',
      output_file: '/tmp/late.log',
    }, state)).toEqual([{
      type: 'task_progress',
      taskId: 'late',
      toolUseId: 'bash-late',
      description: 'sleep 1',
      outputFile: '/tmp/late.log',
      usage: { totalTokens: 0, toolUses: 0, durationMs: 0 },
    }])

    expect(mapXaiSessionUpdate({
      sessionUpdate: 'background_tasks',
      tasks: [{
        task_id: 'old-fail',
        command: 'false',
        kind: 'bash',
        status: 'failed',
        exit_code: 1,
        output_file: '/tmp/sessions/terminal/unknown.log',
      }],
    }, state)).toEqual([])

    const done = mapXaiSessionUpdate({
      sessionUpdate: 'background_tasks',
      tasks: [{
        task_id: 'task-9',
        command: 'bun install',
        kind: 'bash',
        status: 'completed',
        exit_code: 0,
        output_file: '/tmp/sessions/terminal/bash-tool.log',
      }],
    }, state)
    expect(done).toEqual([{
      type: 'task_notification',
      taskId: 'task-9',
      toolUseId: 'bash-tool',
      taskStatus: 'completed',
      outputFile: '/tmp/sessions/terminal/bash-tool.log',
      summary: 'exit 0',
    }])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'background_tasks',
      tasks: [],
    }, state)).toEqual([])
  })

  it('binds a spawn tool_call_id and an Agent ID ack', () => {
    const state = createXaiCorrelationState()
    const started = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'sa-9',
      tool_call_id: 'spawn-tool',
      description: 'Explore',
      subagent_type: 'general-purpose',
    }, state)
    expect(started[0]).toMatchObject({
      type: 'task_started',
      taskId: 'sa-9',
      toolUseId: 'spawn-tool',
      taskType: 'general-purpose',
    })
    const ack = createXaiCorrelationState()
    noteToolCorrelationFromAgentEvents([{
      type: 'content_delta',
      messageId: 'm1',
      delta: {
        type: 'tool_use',
        toolName: 'Agent',
        toolUseId: 'spawn-tool',
        input: '{}',
        status: 'complete',
      },
    }, {
      type: 'content_delta',
      messageId: 'm1',
      delta: {
        type: 'tool_result',
        toolUseId: 'spawn-tool',
        summary: 'Subagent is running in the background.\nAgent ID: sa-9',
        isError: false,
      },
    }], ack)
    expect(ack.subagentToolById.get('sa-9')).toBe('spawn-tool')
  })

  it('accumulates response_started/completed into mid-turn message_usage', () => {
    const state = createXaiCorrelationState()
    state.lastUsage = {
      categories: [],
      totalTokens: 50_000,
      maxTokens: 200_000,
      percentage: 25,
      model: 'grok',
    }

    // Messages backend: early input before the first call finishes.
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'response_started',
      input_tokens: 1_000,
      cache_read_input_tokens: 200,
    }, state, { messageId: 'message-1' })).toEqual([{
      type: 'message_usage',
      messageId: 'message-1',
      inputTokens: 1_000,
      outputTokens: 0,
      cacheReadTokens: 200,
      contextTokens: 50_000,
      contextWindow: 200_000,
    }])
    // Provisional only — accumulators still empty until completed.
    expect(state.turnTokens).toEqual({ input: 0, output: 0, cacheRead: 0 })

    expect(mapXaiSessionUpdate({
      sessionUpdate: 'response_completed',
      usage: {
        input_tokens: 1_000,
        output_tokens: 150,
        cache_read_input_tokens: 200,
      },
    }, state, { messageId: 'message-1' })).toEqual([{
      type: 'message_usage',
      messageId: 'message-1',
      inputTokens: 1_000,
      outputTokens: 150,
      cacheReadTokens: 200,
      contextTokens: 50_000,
      contextWindow: 200_000,
    }])
    expect(state.turnTokens).toEqual({ input: 1_000, output: 150, cacheRead: 200 })

    // Second model call (tool loop) accumulates.
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'response_completed',
      usage: {
        inputTokens: 800,
        outputTokens: 50,
        cacheReadInputTokens: 100,
      },
    }, state, { messageId: 'message-1' })).toEqual([{
      type: 'message_usage',
      messageId: 'message-1',
      inputTokens: 1_800,
      outputTokens: 200,
      cacheReadTokens: 300,
      contextTokens: 50_000,
      contextWindow: 200_000,
    }])
    expect(state.turnTokens).toEqual({ input: 1_800, output: 200, cacheRead: 300 })
  })

  it('maps usage, compaction, model, and retry lifecycle', () => {
    const state = createXaiCorrelationState()
    state.lastUsage = {
      categories: [],
      totalTokens: 42_000,
      maxTokens: 200_000,
      percentage: 21,
      model: 'grok',
    }
    // Seed mid-turn accumulators so turn_completed is proven to reset them.
    state.turnTokens = { input: 100, output: 20, cacheRead: 10 }
    const usage = mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      usage: {
        inputTokens: 1_200,
        cachedReadTokens: 400,
        outputTokens: 300,
        costUsdTicks: 1e10,
      },
    }, state, { messageId: 'message-1' })
    expect(usage).toEqual([{
      type: 'message_usage',
      messageId: 'message-1',
      inputTokens: 800,
      outputTokens: 300,
      cacheReadTokens: 400,
      contextTokens: 42_000,
      contextWindow: 200_000,
      costUsd: 1,
    }])
    expect(state.turnTokens).toEqual({ input: 0, output: 0, cacheRead: 0 })

    const compact = mapXaiSessionUpdate({
      sessionUpdate: 'auto_compact_completed',
      tokens_before: 42_000,
      tokens_after: 10_000,
      elapsed_ms: 50,
    }, state, { messageId: 'message-1' })
    expect(compact).toContainEqual({
      type: 'compact_boundary',
      trigger: 'auto',
      preTokens: 42_000,
      postTokens: 10_000,
      durationMs: 50,
    })
    expect(compact).toContainEqual(expect.objectContaining({
      type: 'message_usage',
      contextTokens: 10_000,
    }))
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'model_changed',
      model_id: 'grok-4',
      reasoning_effort: 'high',
    }, state)).toEqual([{
      type: 'agent_setting_change',
      selectedModel: 'grok-4',
      selectedEffort: 'high',
    }])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'retry_state',
      type: 'retrying',
      attempt: 2,
      maxRetries: 5,
      reason: 'timeout',
    }, state)).toEqual([{
      type: 'api_retry',
      attempt: 2,
      maxRetries: 5,
      delayMs: 0,
      phase: 'retrying',
      message: 'timeout',
    }])
  })

  it('maps last_turn_summary and session_recap', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'last_turn_summary',
      summary: '  queue_worker shutdown race fixed; suite green  ',
      prompt_id: 'prompt-42',
    }, state, { messageId: 'msg-1' })).toEqual([{
      type: 'turn_summary',
      summary: 'queue_worker shutdown race fixed; suite green',
      promptId: 'prompt-42',
      messageId: 'msg-1',
    }])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'last_turn_summary',
      summary: '   ',
    }, state)).toEqual([])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'session_recap',
      summary: 'You fixed the parser race and wired retry backoff.',
      auto: true,
    }, state)).toEqual([{
      type: 'session_recap',
      summary: 'You fixed the parser race and wired retry backoff.',
      auto: true,
    }])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'session_recap_unavailable',
    }, state)).toEqual([{ type: 'session_recap_unavailable' }])
  })

  it('defers late subagent_finished until spawn', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'subagent_finished',
      subagent_id: 'late',
      status: 'completed',
    }, state)).toEqual([])
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'late',
      description: 'Explore',
    }, state)
    expect(events.map((event) => event.type)).toEqual(['task_started', 'task_notification'])
  })

  it('flushes deferred finish when progress starts the subagent before spawn', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate({
      sessionUpdate: 'subagent_finished',
      subagent_id: 'late',
      status: 'completed',
    }, state)
    const progress = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_progress',
      subagent_id: 'late',
      duration_ms: 1,
      tool_call_count: 0,
      tokens_used: 0,
    }, state)
    expect(progress.map((event) => event.type)).toEqual(['task_started', 'task_notification'])
  })

  it('maps tool_call_delta_chunk onto a streaming tool chip', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'call_1',
      name: 'grep',
      arguments_delta: '{"q":',
    }, state, { messageId: 'msg-1' })[0]).toMatchObject({
      type: 'content_delta',
      messageId: 'msg-1',
      delta: { type: 'tool_use', toolName: 'Grep', toolUseId: 'call_1' },
    })
  })

  it('does not open a chip for hidden Grok tools while arguments stream', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'todo_1',
      name: 'todo_write',
      arguments_delta: '{"todos":[',
    }, state, { messageId: 'msg-1' })).toEqual([])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'env_1',
      name: 'use_tool',
    }, state, { messageId: 'msg-1' })).toEqual([])
  })

  it('writes streamed session collab arguments onto the tool block', () => {
    const state = createXaiCorrelationState()
    const full = JSON.stringify({
      tool_name: 'superone__session_collab_request',
      tool_input: {
        launches: [{ name: 'Reviewer', role: 'review', summary: 'Look at the diff' }],
      },
    })
    const splitAt = full.indexOf('"launches"')
    const chunks = [
      {
        sessionUpdate: 'tool_call_delta_chunk',
        tool_call_id: 'collab_1',
        name: 'use_tool',
        arguments_delta: full.slice(0, splitAt),
      },
      {
        sessionUpdate: 'tool_call_delta_chunk',
        tool_call_id: 'collab_1',
        arguments_delta: full.slice(splitAt),
      },
      {
        sessionUpdate: 'tool_call_delta_chunk',
        tool_call_id: 'collab_1',
        arguments_delta: '',
      },
    ]
    const events = chunks.flatMap((chunk) => mapXaiSessionUpdate(chunk, state, { messageId: 'msg-1' }))
    expect(events.some((event) => event.type === 'tool_input_delta')).toBe(false)
    let content: ContentBlock[] = []
    for (const event of events) {
      if (event.type === 'content_delta') content = applyContentDelta(content, event.delta)
    }
    expect(content).toHaveLength(1)
    expect(content[0]).toMatchObject({
      type: 'tool_use',
      toolName: 'mcp__superone__session_collab_request',
      toolUseId: 'collab_1',
    })
    expect(JSON.parse((content[0] as { input: string }).input)).toEqual({
      launches: [{ name: 'Reviewer', role: 'review', summary: 'Look at the diff' }],
    })
  })

  it('puts session_collab_send content on the tool block', () => {
    const state = createXaiCorrelationState()
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'send_1',
      name: 'use_tool',
      arguments_delta: JSON.stringify({
        tool_name: 'superone__session_collab_send',
        tool_input: { content: 'Review is complete.', to: 'peer' },
      }),
    }, state, { messageId: 'msg-1' })
    expect(events.map((event) => event.type)).toEqual(['content_delta'])
    expect(events[0]).toMatchObject({
      delta: {
        toolName: 'mcp__superone__session_collab_send',
        input: JSON.stringify({ content: 'Review is complete.', to: 'peer' }),
      },
    })
  })

  it('unwraps use_tool onto the inner MCP name once tool_name streams in', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'mcp_1',
      name: 'use_tool',
    }, state, { messageId: 'msg-1' })
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'mcp_1',
      arguments_delta: '{"tool_name":"GitHub__list_issues"}',
    }, state, { messageId: 'msg-1' })[0]).toMatchObject({
      type: 'content_delta',
      delta: { type: 'tool_use', toolName: 'mcp__GitHub__list_issues', toolUseId: 'mcp_1' },
    })
  })

  it('correlates later chunks that omit tool_call_id via tool_index', () => {
    const state = createXaiCorrelationState()
    const first = mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'call_2',
      tool_index: 3,
      name: 'search_replace',
    }, state, { messageId: 'msg-1' })
    expect(first[0]).toMatchObject({
      delta: { type: 'tool_use', toolName: 'Edit', toolUseId: 'call_2' },
    })
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_index: 3,
      arguments_delta: '{"path":"a.ts"}',
    }, state, { messageId: 'msg-1' })).toEqual([{
      type: 'tool_input_delta',
      messageId: 'msg-1',
      toolUseId: 'call_2',
      partialJson: '{"path":"a.ts"}',
    }])
  })

  it('does not unwrap use_tool from an unclosed tool_name fragment', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'env_2',
      name: 'use_tool',
      arguments_delta: '{"tool_name":"GitHub__',
    }, state, { messageId: 'msg-1' })).toEqual([])
  })

  it('drops child-session x.ai updates so subagent tools stay off the parent transcript', () => {
    const state = createXaiCorrelationState({ parentSessionId: 'parent-session' })
    expect(mapXaiStandaloneNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 'child-session',
      update: {
        sessionUpdate: 'tool_call_delta_chunk',
        tool_call_id: 'child_1',
        name: 'read_file',
      },
    }, state, { messageId: 'msg-1' })).toEqual([])
    expect(mapXaiStandaloneNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 'parent-session',
      update: {
        sessionUpdate: 'tool_call_delta_chunk',
        tool_call_id: 'parent_1',
        name: 'read_file',
      },
    }, state, { messageId: 'msg-1' })[0]).toMatchObject({
      delta: { type: 'tool_use', toolName: 'Read', toolUseId: 'parent_1' },
    })
  })

  it('deduplicates non-workflow notifications by event sequence', () => {
    const state = createXaiCorrelationState()
    const notification = (eventSeq: number): Record<string, unknown> => ({
      sessionId: 'session-1',
      update: { sessionUpdate: 'auto_compact_started' },
      _meta: { eventSeq },
    })
    expect(mapXaiStandaloneNotification(
      XAI_SESSION_NOTIFICATION,
      notification(2),
      state,
    )).toEqual([{ type: 'status_indicator', indicator: 'compacting' }])
    expect(mapXaiStandaloneNotification(
      XAI_SESSION_NOTIFICATION,
      notification(1),
      state,
    )).toEqual([])
  })

  it('flags a rate-limited turn terminal and clears it on the next served turn', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      stop_reason: 'rate_limit',
    }, state, { messageId: 'message-1' })).toEqual([
      { type: 'rate_limit', status: 'rejected', rateLimitType: 'api' },
    ])

    const served = mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      stop_reason: 'end_turn',
      usage: { inputTokens: 100, outputTokens: 10, modelCalls: 1 },
    }, state, { messageId: 'message-2' })
    expect(served[0]).toEqual({ type: 'rate_limit', status: 'allowed' })
    expect(served[1]).toMatchObject({ type: 'message_usage', messageId: 'message-2' })

    // Already clear — a served turn must not keep re-announcing it.
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      stop_reason: 'end_turn',
    }, state, { messageId: 'message-3' })).toEqual([])
  })
})

describe('parseXaiSessionNotificationEnvelope', () => {
  it('parses camelCase outer + snake_case update', () => {
    const env = parseXaiSessionNotificationEnvelope({
      sessionId: 's1',
      update: { sessionUpdate: 'workflow_updated', run_id: 'wf_1' },
      _meta: { eventId: 'e1', eventSeq: 3 },
    })
    expect(env).toMatchObject({
      sessionId: 's1',
      eventSeq: 3,
      eventId: 'e1',
    })
    expect(env?.update.sessionUpdate).toBe('workflow_updated')
  })

  it('tolerates snake_case outer keys', () => {
    const env = parseXaiSessionNotificationEnvelope({
      session_id: 's2',
      update: { session_update: 'subagent_finished', subagent_id: 'sa1' },
    })
    expect(env?.sessionId).toBe('s2')
  })

  it('returns null for garbage', () => {
    expect(parseXaiSessionNotificationEnvelope(null)).toBeNull()
    expect(parseXaiSessionNotificationEnvelope({})).toBeNull()
    expect(parseXaiSessionNotificationEnvelope({ update: 'x' })).toBeNull()
  })
})

describe('mapXaiSessionUpdate — workflow', () => {
  it('maps active workflow to task_started + task_progress', () => {
    const state = createXaiCorrelationState()
    state.workflowToolByRunId.set('wf_1', 'tool_wf')
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'wf_1',
      revision: 1,
      name: 'review-changes',
      objective: 'Review the PR',
      status: 'active',
      phases: [
        { title: 'Plan', state: 'done' },
        { title: 'Execute', state: 'active' },
      ],
      current_phase: 'Execute',
      agents: [
        { agent_id: 'a1', label: 'Explore', state: 'running', tokens_used: 100 },
      ],
      elapsed_ms: 12000,
      agents_used: 1,
    }, state)

    expect(events[0]).toMatchObject({
      type: 'task_started',
      taskId: 'wf_1',
      toolUseId: 'tool_wf',
      taskType: 'workflow',
    })
    expect(events[1]).toMatchObject({
      type: 'task_progress',
      taskId: 'wf_1',
      toolUseId: 'tool_wf',
    })
    expect((events[1] as Extract<AgentEvent, { type: 'task_progress' }>).summary).toContain('Execute')
    expect((events[1] as Extract<AgentEvent, { type: 'task_progress' }>).workflowAgents?.[0]).toMatchObject({
      agentId: 'a1',
      label: 'Explore',
      tokens: 100,
      state: 'running',
    })
    expect((events[1] as Extract<AgentEvent, { type: 'task_progress' }>).currentPhase).toBe('Execute')
    expect((events[1] as Extract<AgentEvent, { type: 'task_progress' }>).workflowPhases).toEqual([
      { title: 'Plan', state: 'done' },
      { title: 'Execute', state: 'active' },
    ])
  })

  it('maps complete with result_summary to task_notification', () => {
    const state = createXaiCorrelationState()
    // first start
    mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'wf_2',
      revision: 1,
      name: 'r',
      objective: 'o',
      status: 'active',
      elapsed_ms: 1,
    }, state)
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'wf_2',
      revision: 2,
      name: 'r',
      objective: 'o',
      status: 'complete',
      elapsed_ms: 5000,
      result_summary: 'All good',
    }, state)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'task_notification',
      taskStatus: 'completed',
      resultText: 'All good',
    })
  })

  it('drops stale revisions', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'wf_3',
      revision: 2,
      name: 'r',
      objective: 'o',
      status: 'active',
      elapsed_ms: 1,
    }, state)
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'wf_3',
      revision: 1,
      name: 'r',
      objective: 'o',
      status: 'active',
      elapsed_ms: 1,
    }, state)
    expect(events).toEqual([])
  })

  it('maps failed / cancelled statuses', () => {
    const state = createXaiCorrelationState()
    const failed = mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'wf_f',
      revision: 1,
      name: 'r',
      objective: 'o',
      status: 'failed',
      elapsed_ms: 1,
    }, state)
    expect(failed.find((e) => e.type === 'task_notification')).toMatchObject({
      taskStatus: 'failed',
    })

    const cancelled = mapXaiSessionUpdate({
      sessionUpdate: 'workflow_updated',
      run_id: 'wf_c',
      revision: 1,
      name: 'r',
      objective: 'o',
      status: 'cancelled',
      elapsed_ms: 1,
    }, state)
    expect(cancelled.find((e) => e.type === 'task_notification')).toMatchObject({
      taskStatus: 'stopped',
    })
  })
})

describe('mapXaiSessionUpdate — subagent', () => {
  it('maps spawned / progress / finished', () => {
    const state = createXaiCorrelationState({ cwd: '/Users/me/proj' })
    state.subagentToolById.set('sa1', 'tool_sa')

    const spawned = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'sa1',
      parent_session_id: 'p',
      child_session_id: 'sa1',
      subagent_type: 'explore',
      description: 'Search codebase',
    }, state)
    expect(spawned[0]).toMatchObject({
      type: 'task_started',
      taskId: 'sa1',
      toolUseId: 'tool_sa',
      description: 'Search codebase',
      taskType: 'explore',
      outputFile: expect.stringContaining('%2FUsers%2Fme%2Fproj/sa1/chat_history.jsonl'),
    })

    const progress = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_progress',
      subagent_id: 'sa1',
      parent_session_id: 'p',
      child_session_id: 'sa1',
      duration_ms: 2000,
      turn_count: 1,
      tool_call_count: 3,
      tokens_used: 500,
      context_window_tokens: 200_000,
      context_usage_pct: 1,
      tools_used: ['read_file', 'grep'],
      error_count: 0,
    }, state)
    expect(progress[0]).toMatchObject({
      type: 'task_progress',
      taskId: 'sa1',
      description: 'sa1',
      activityText: 'read_file, grep',
      outputFile: expect.stringContaining('/sa1/chat_history.jsonl'),
    })
    // tools_used is a distinct-name set — no call-history rows, no lastToolName from set order
    expect(progress[0]).not.toHaveProperty('toolEntries')
    expect(progress[0]).not.toHaveProperty('lastToolName')
    // Subagent occupancy must not pollute parent context ring cache.
    expect(state.lastUsage).toBeNull()

    const finished = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_finished',
      subagent_id: 'sa1',
      child_session_id: 'sa1',
      status: 'failed',
      error: 'boom',
      tool_calls: 3,
      turns: 1,
      duration_ms: 3000,
      tokens_used: 600,
    }, state)
    expect(finished[0]).toMatchObject({
      type: 'task_notification',
      taskStatus: 'failed',
      resultText: 'boom',
      outputFile: expect.stringContaining('/sa1/chat_history.jsonl'),
    })
  })

  it('defers subagent_finished until spawn, then applies both', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'subagent_finished',
      subagent_id: 'late',
      status: 'completed',
    }, state)).toEqual([])
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'late',
      description: 'Explore',
      subagent_type: 'explore',
    }, state)
    expect(events[0]).toMatchObject({ type: 'task_started', taskId: 'late', description: 'Explore' })
    expect(events[1]).toMatchObject({ type: 'task_notification', taskId: 'late', taskStatus: 'completed' })
  })

  it('flushes deferred finish when progress synthesizes start before spawn', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'subagent_finished',
      subagent_id: 'late',
      status: 'completed',
    }, state)).toEqual([])
    const progress = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_progress',
      subagent_id: 'late',
      child_session_id: 'late',
      duration_ms: 10,
      tool_call_count: 0,
      tokens_used: 0,
    }, state)
    expect(progress.map((e) => e.type)).toEqual(['task_started', 'task_notification'])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'late',
      description: 'Explore',
    }, state)).toEqual([])
  })
})

/**
 * Grok's goal driver spawns its planner/worker/verifier itself (recorded
 * `updates.jsonl`: goal_updated → subagent_spawned "goal plan writer" with no
 * tool call in between). Nothing else would put a card in the transcript.
 */
describe('mapXaiSessionUpdate — goal-driven subagent', () => {
  const goal = (status: string, goal_id = 'g1') => ({
    sessionUpdate: 'goal_updated', goal_id, objective: 'Ship it', status, phase: 'executing',
  })
  const spawn = (subagent_id: string, extra: Record<string, unknown> = {}) => ({
    sessionUpdate: 'subagent_spawned', subagent_id, child_session_id: subagent_id,
    subagent_type: 'general-purpose', description: 'goal plan writer', ...extra,
  })

  it('marks an unbound spawn during a live goal as hostSpawned', () => {
    const state = createXaiCorrelationState({ cwd: '/p' })
    mapXaiSessionUpdate(goal('active'), state)
    const [started] = mapXaiSessionUpdate(spawn('planner'), state)
    expect(started).toMatchObject({ type: 'task_started', taskId: 'planner', hostSpawned: true })
    expect(started).not.toHaveProperty('toolUseId')
  })

  it('keeps the flag while the goal is paused', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate(goal('user_paused'), state)
    expect(mapXaiSessionUpdate(spawn('resumed'), state)[0]).toMatchObject({ hostSpawned: true })
  })

  it('does not flag a tool-bound or workflow-owned spawn', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate(goal('active'), state)
    state.subagentToolById.set('bound', 'tool_1')
    expect(mapXaiSessionUpdate(spawn('bound'), state)[0]).not.toHaveProperty('hostSpawned')
    expect(mapXaiSessionUpdate(spawn('wf', { workflow_run_id: 'run1' }), state)[0])
      .not.toHaveProperty('hostSpawned')
  })

  it('stops flagging once the goal completes or is cleared', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate(goal('active'), state)
    mapXaiSessionUpdate(goal('complete'), state)
    expect(mapXaiSessionUpdate(spawn('after-complete'), state)[0]).not.toHaveProperty('hostSpawned')

    mapXaiSessionUpdate(goal('active', 'g2'), state)
    // `/goal clear` reports an empty goal_id.
    expect(mapXaiSessionUpdate(goal('cleared', ''), state)).toEqual([])
    expect(mapXaiSessionUpdate(spawn('after-clear'), state)[0]).not.toHaveProperty('hostSpawned')
  })

  it('does not flag a spawn with no goal at all', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate(spawn('plain'), state)[0]).not.toHaveProperty('hostSpawned')
  })

  it('flags a progress-synthesized start the same way', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate(goal('active'), state)
    const [started] = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_progress', subagent_id: 'early', child_session_id: 'early',
      duration_ms: 10, tool_call_count: 0, tokens_used: 0,
    }, state)
    expect(started).toMatchObject({ type: 'task_started', taskId: 'early', hostSpawned: true })
  })
})

describe('mapXaiSessionUpdate — session meta', () => {
  it('maps auto-compact lifecycle', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({ sessionUpdate: 'auto_compact_started', tokens_used: 1, context_window: 2, percentage: 80, reason: 'x' }, state)).toEqual([
      { type: 'status_indicator', indicator: 'compacting' },
    ])
    const done = mapXaiSessionUpdate({
      sessionUpdate: 'auto_compact_completed',
      tokens_before: 1000,
      tokens_after: 400,
      elapsed_ms: 50,
    }, state)
    expect(done).toContainEqual({ type: 'status_indicator', indicator: null, compactResult: 'success' })
    expect(done).toContainEqual({
      type: 'compact_boundary',
      trigger: 'auto',
      preTokens: 1000,
      postTokens: 400,
      durationMs: 50,
    })
  })

  it('maps turn_completed usage to uncached footer + context occupancy', () => {
    const state = createXaiCorrelationState()
    // Live context occupancy from session/update _meta.totalTokens
    state.lastUsage = {
      categories: [],
      totalTokens: 42_000,
      maxTokens: 200_000,
      percentage: 21,
      model: 'grok',
    }
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      prompt_id: 'p1',
      stop_reason: 'end_turn',
      usage: {
        // ACP identity: full input includes cache reads
        inputTokens: 1200,
        cachedReadTokens: 400,
        outputTokens: 300,
        totalTokens: 1500, // billing sum — must NOT become contextTokens
        costUsdTicks: 1e10, // $1
      },
    }, state, { messageId: 'msg-1' })
    expect(events).toEqual([{
      type: 'message_usage',
      messageId: 'msg-1',
      inputTokens: 800, // 1200 - 400 uncached
      outputTokens: 300,
      cacheReadTokens: 400,
      contextTokens: 42_000, // live occupancy, not billing total
      contextWindow: 200_000,
      costUsd: 1,
    }])
    expect(state.lastUsage?.totalTokens).toBe(42_000)
    expect(state.turnTokens).toEqual({ input: 0, output: 0, cacheRead: 0 })
  })

  it('accumulates response_started/completed into mid-turn message_usage', () => {
    const state = createXaiCorrelationState()
    state.lastUsage = {
      categories: [],
      totalTokens: 50_000,
      maxTokens: 200_000,
      percentage: 25,
      model: 'grok',
    }

    expect(mapXaiSessionUpdate({
      sessionUpdate: 'response_started',
      input_tokens: 1_000,
      cache_read_input_tokens: 200,
    }, state, { messageId: 'msg-1' })).toEqual([{
      type: 'message_usage',
      messageId: 'msg-1',
      inputTokens: 1_000,
      outputTokens: 0,
      cacheReadTokens: 200,
      contextTokens: 50_000,
      contextWindow: 200_000,
    }])
    expect(state.turnTokens).toEqual({ input: 0, output: 0, cacheRead: 0 })

    expect(mapXaiSessionUpdate({
      sessionUpdate: 'response_completed',
      usage: {
        input_tokens: 1_000,
        output_tokens: 150,
        cache_read_input_tokens: 200,
      },
    }, state, { messageId: 'msg-1' })).toEqual([{
      type: 'message_usage',
      messageId: 'msg-1',
      inputTokens: 1_000,
      outputTokens: 150,
      cacheReadTokens: 200,
      contextTokens: 50_000,
      contextWindow: 200_000,
    }])

    expect(mapXaiSessionUpdate({
      sessionUpdate: 'response_completed',
      usage: {
        inputTokens: 800,
        outputTokens: 50,
        cacheReadInputTokens: 100,
      },
    }, state, { messageId: 'msg-1' })).toEqual([{
      type: 'message_usage',
      messageId: 'msg-1',
      inputTokens: 1_800,
      outputTokens: 200,
      cacheReadTokens: 300,
      contextTokens: 50_000,
      contextWindow: 200_000,
    }])
    expect(state.turnTokens).toEqual({ input: 1_800, output: 200, cacheRead: 300 })
  })

  it('falls back to fullInput+output for single-call turn without meta occupancy', () => {
    const state = createXaiCorrelationState()
    state.lastUsage = {
      categories: [],
      totalTokens: 0,
      maxTokens: 500_000,
      percentage: 0,
      model: 'grok',
    }
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      prompt_id: 'p1',
      stop_reason: 'end_turn',
      usage: {
        inputTokens: 1000,
        cachedReadTokens: 200,
        outputTokens: 100,
        totalTokens: 1100,
        modelCalls: 1,
      },
    }, state, { messageId: 'msg-1' })
    expect(events[0]).toMatchObject({
      type: 'message_usage',
      inputTokens: 800,
      outputTokens: 100,
      contextTokens: 1100, // fullInput + output for single call
      contextWindow: 500_000,
    })
  })

  it('updates context ring after auto-compact completes', () => {
    const state = createXaiCorrelationState()
    state.lastUsage = {
      categories: [],
      totalTokens: 1000,
      maxTokens: 200_000,
      percentage: 1,
      model: 'grok',
    }
    state.lastMessageId = 'msg-1'
    const done = mapXaiSessionUpdate({
      sessionUpdate: 'auto_compact_completed',
      tokens_before: 1000,
      tokens_after: 400,
      elapsed_ms: 50,
    }, state)
    expect(done).toContainEqual({
      type: 'message_usage',
      messageId: 'msg-1',
      inputTokens: 0,
      outputTokens: 0,
      contextTokens: 400,
      contextWindow: 200_000,
    })
    expect(state.lastUsage?.totalTokens).toBe(400)
  })

  it('maps model_changed and retry_state', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'model_changed',
      model_id: 'grok-4',
      reasoning_effort: 'high',
    }, state)).toEqual([{
      type: 'agent_setting_change',
      selectedModel: 'grok-4',
      selectedEffort: 'high',
    }])

    expect(mapXaiSessionUpdate({
      sessionUpdate: 'retry_state',
      type: 'retrying',
      attempt: 2,
      maxRetries: 5,
      reason: 'timeout',
    }, state)).toEqual([{
      type: 'api_retry',
      attempt: 2,
      maxRetries: 5,
      delayMs: 0,
      phase: 'retrying',
      message: 'timeout',
    }])
  })

  it('ignores unknown sessionUpdate without throwing', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({ sessionUpdate: 'totally_new_future_variant', foo: 1 }, state)).toEqual([])
  })
})

describe('mapXaiSessionUpdate — turn_completed rate limit', () => {
  it('flags a quota-exhausted turn even though it carries no usage', () => {
    const state = createXaiCorrelationState()
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      prompt_id: 'p1',
      stop_reason: 'rate_limit',
    }, state, { messageId: 'msg-1' })
    expect(events).toEqual([{ type: 'rate_limit', status: 'rejected', rateLimitType: 'api' }])
  })

  it('clears the limit on the next served turn, ahead of its usage', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      prompt_id: 'p1',
      stop_reason: 'rate_limit',
    }, state, { messageId: 'msg-1' })

    const events = mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      prompt_id: 'p2',
      stop_reason: 'end_turn',
      usage: { inputTokens: 100, outputTokens: 10, modelCalls: 1 },
    }, state, { messageId: 'msg-2' })

    expect(events[0]).toEqual({ type: 'rate_limit', status: 'allowed' })
    expect(events[1]).toMatchObject({ type: 'message_usage', messageId: 'msg-2' })
  })

  it('stays silent on served turns when no limit was hit', () => {
    const state = createXaiCorrelationState()
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      prompt_id: 'p1',
      stop_reason: 'end_turn',
      usage: { inputTokens: 100, outputTokens: 10, modelCalls: 1 },
    }, state, { messageId: 'msg-1' })
    expect(events.some((e) => e.type === 'rate_limit')).toBe(false)
  })

  it('does not raise the quota gauge for a capacity 429', () => {
    const state = createXaiCorrelationState()
    const reason = 'API error (status 429 Too Many Requests): resource-exhausted: '
      + 'The model is currently at capacity due to high demand. Please try again in a few minutes.'
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'retry_state',
      type: 'exhausted',
      attempts: 2,
      reason,
      isRateLimited: true,
    }, state)).toEqual([])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'turn_completed',
      prompt_id: 'p1',
      stop_reason: 'rate_limit',
    }, state, { messageId: 'msg-1' })).toEqual([])
  })

  it('still flags a free-usage exhaustion as a rejected quota', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'retry_state',
      type: 'exhausted',
      attempts: 1,
      reason: 'API error (status 429 Too Many Requests): subscription:free-usage-exhausted: quota spent',
      isRateLimited: true,
    }, state)).toEqual([{ type: 'rate_limit', status: 'rejected', rateLimitType: 'api' }])
  })

  it('re-flags every rejected turn so a retry is not silent', () => {
    const state = createXaiCorrelationState()
    const update = { sessionUpdate: 'turn_completed', prompt_id: 'p1', stop_reason: 'rate_limit' }
    mapXaiSessionUpdate(update, state, { messageId: 'msg-1' })
    const second = mapXaiSessionUpdate({ ...update, prompt_id: 'p2' }, state, { messageId: 'msg-2' })
    expect(second).toEqual([{ type: 'rate_limit', status: 'rejected', rateLimitType: 'api' }])
  })
})

describe('mapXaiStandaloneNotification', () => {
  it('routes session_notification envelope', () => {
    const state = createXaiCorrelationState()
    const events = mapXaiStandaloneNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 's',
      update: {
        sessionUpdate: 'workflow_updated',
        run_id: 'wf_x',
        revision: 1,
        name: 'n',
        objective: 'o',
        status: 'active',
        elapsed_ms: 0,
      },
    }, state)
    expect(events.some((e) => e.type === 'task_started')).toBe(true)
  })

  it('keeps late subagent lifecycle even when eventSeq is behind', () => {
    const state = createXaiCorrelationState()
    state.lastEventSeq = 10
    const finish = mapXaiStandaloneNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 's',
      update: { sessionUpdate: 'subagent_finished', subagent_id: 'sa-late', status: 'completed' },
      _meta: { eventSeq: 8 },
    }, state)
    expect(finish).toEqual([])
    const spawn = mapXaiStandaloneNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 's',
      update: { sessionUpdate: 'subagent_spawned', subagent_id: 'sa-late', description: 'Review' },
      _meta: { eventSeq: 7 },
    }, state)
    expect(spawn.map((e) => e.type)).toEqual(['task_started', 'task_notification'])
  })

  it('writes streamed session collab arguments onto the tool block', () => {
    const state = createXaiCorrelationState()
    const events = mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'collab_1',
      name: 'use_tool',
      arguments_delta: JSON.stringify({
        tool_name: 'superone__session_collab_request',
        tool_input: {
          launches: [{ name: 'Reviewer', role: 'review', summary: 'Look at the diff' }],
        },
      }),
    }, state, { messageId: 'msg-1' })
    expect(events.map((event) => event.type)).toEqual(['content_delta'])
    expect(events[0]).toMatchObject({
      type: 'content_delta',
      delta: {
        type: 'tool_use',
        toolUseId: 'collab_1',
        toolName: 'mcp__superone__session_collab_request',
        input: JSON.stringify({
          launches: [{ name: 'Reviewer', role: 'review', summary: 'Look at the diff' }],
        }),
      },
    })
  })

  it('maps tool_call_delta_chunk to a streaming tool chip plus input delta', () => {
    const state = createXaiCorrelationState()
    const first = mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'call_1',
      tool_index: 0,
      name: 'search_replace',
      arguments_delta: '{"path":',
    }, state, { messageId: 'msg-1' })
    expect(first).toEqual([
      {
        type: 'content_delta',
        messageId: 'msg-1',
        delta: {
          type: 'tool_use',
          toolUseId: 'call_1',
          toolName: 'Edit',
          input: '',
          status: 'streaming',
        },
      },
      {
        type: 'tool_input_delta',
        messageId: 'msg-1',
        toolUseId: 'call_1',
        partialJson: '{"path":',
      },
    ])
    const next = mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'call_1',
      tool_index: 0,
      arguments_delta: '"a.ts"}',
    }, state, { messageId: 'msg-1' })
    expect(next).toEqual([{
      type: 'tool_input_delta',
      messageId: 'msg-1',
      toolUseId: 'call_1',
      partialJson: '"a.ts"}',
    }])
  })

  it('does not open a running chip for hidden Grok tools while arguments stream', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'todo_1',
      name: 'todo_write',
      arguments_delta: '{"todos":[',
    }, state, { messageId: 'msg-1' })).toEqual([])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'rename_1',
      name: 'use_tool',
      arguments_delta: '{"tool_name":"superone__session_rename"}',
    }, state, { messageId: 'msg-1' })).toEqual([])
  })

  it('correlates later chunks that omit tool_call_id via tool_index', () => {
    const state = createXaiCorrelationState()
    mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_call_id: 'call_2',
      tool_index: 3,
      name: 'search_replace',
    }, state, { messageId: 'msg-1' })
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'tool_call_delta_chunk',
      tool_index: 3,
      arguments_delta: '{"path":"a.ts"}',
    }, state, { messageId: 'msg-1' })).toEqual([{
      type: 'tool_input_delta',
      messageId: 'msg-1',
      toolUseId: 'call_2',
      partialJson: '{"path":"a.ts"}',
    }])
  })

  it('drops child-session x.ai tool deltas off the parent transcript', () => {
    const state = createXaiCorrelationState({ parentSessionId: 'parent-session' })
    expect(mapXaiStandaloneNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 'child-session',
      update: {
        sessionUpdate: 'tool_call_delta_chunk',
        tool_call_id: 'child_1',
        name: 'read_file',
      },
    }, state, { messageId: 'msg-1' })).toEqual([])
  })

  it('includes scheduled-task deletion reason when present', () => {
    const state = createXaiCorrelationState()
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'scheduled_task_deleted',
      task_id: 't1',
      reason: 'expired',
    }, state)).toEqual([{
      type: 'task_notification',
      taskId: 't1',
      taskStatus: 'stopped',
      outputFile: '',
      summary: 'scheduled task deleted (expired)',
    }])
  })

  it('drops stale eventSeq for non-workflow', () => {
    const state = createXaiCorrelationState()
    state.lastEventSeq = 10
    const events = mapXaiStandaloneNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 's',
      update: { sessionUpdate: 'auto_compact_started', tokens_used: 1, context_window: 2, percentage: 1, reason: 'x' },
      _meta: { eventSeq: 5 },
    }, state)
    expect(events).toEqual([])
  })

  it('maps task_backgrounded / task_completed / follow_ups', () => {
    const state = createXaiCorrelationState()
    const bg = mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, {
      tool_call_id: 'tc1',
      task_id: 'bg1',
      command: 'sleep 10',
      cwd: '/tmp',
      output_file: '/tmp/out.log',
      description: 'Wait',
    }, state)
    expect(bg).toEqual([{
      type: 'task_started',
      taskId: 'bg1',
      toolUseId: 'tc1',
      description: 'Wait',
      taskType: 'bash',
      outputFile: '/tmp/out.log',
    }])

    // Dual emission dedup
    expect(mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, {
      tool_call_id: 'tc1',
      task_id: 'bg1',
      command: 'sleep 10',
      cwd: '/tmp',
      output_file: '/tmp/out.log',
    }, state)).toEqual([])

    const done = mapXaiStandaloneNotification(XAI_TASK_COMPLETED, {
      task_snapshot: {
        task_id: 'bg1',
        command: 'sleep 10',
        cwd: '/tmp',
        output_file: '/tmp/out.log',
        output: 'done\n',
        completed: true,
        exit_code: 0,
      },
    }, state)
    expect(done[0]).toMatchObject({
      type: 'task_notification',
      taskId: 'bg1',
      taskStatus: 'completed',
      outputFile: '/tmp/out.log',
    })

    const follow = mapXaiStandaloneNotification(XAI_FOLLOW_UPS, {
      response_id: 'resp-1',
      suggestions: [
        { label: '  Run tests  ' },
        { label: '' },
        { label: 'Open PR' },
      ],
    }, state)
    expect(follow).toEqual([{
      type: 'prompt_suggestion',
      suggestion: 'Run tests',
      suggestions: ['Run tests', 'Open PR'],
    }])
  })

  it('classifies a background task as a monitor from description or the command prefix', () => {
    const described = mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, {
      tool_call_id: 'mon-tool',
      task_id: 'mon-1',
      command: 'tail -f build.log',
      monitor_description: 'watch the build',
    }, createXaiCorrelationState())
    expect(described).toEqual([{
      type: 'task_started',
      taskId: 'mon-1',
      toolUseId: 'mon-tool',
      description: 'watch the build',
      taskType: 'monitor',
    }])

    const prefixed = mapXaiStandaloneNotification(XAI_TASK_BACKGROUNDED, {
      tool_call_id: 'mon-tool',
      task_id: 'mon-2',
      command: '[monitor] tail -f build.log',
    }, createXaiCorrelationState())
    expect(prefixed).toEqual([{
      type: 'task_started',
      taskId: 'mon-2',
      toolUseId: 'mon-tool',
      description: '[monitor] tail -f build.log',
      taskType: 'monitor',
    }])
  })

  it('maps a background_tasks snapshot onto the launch tool and ignores a historical failure', () => {
    const state = createXaiCorrelationState()
    const started = mapXaiSessionUpdate({
      sessionUpdate: 'background_tasks',
      tasks: [{
        task_id: 'task-9',
        command: 'bun install',
        description: 'Install deps',
        kind: 'bash',
        status: 'running',
        output_file: '/tmp/sessions/terminal/bash-tool.log',
      }],
    }, state)
    expect(started).toEqual([{
      type: 'task_started',
      taskId: 'task-9',
      toolUseId: 'bash-tool',
      description: 'Install deps',
      taskType: 'bash',
      outputFile: '/tmp/sessions/terminal/bash-tool.log',
    }])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'background_tasks',
      tasks: [{
        task_id: 'old-fail',
        command: 'false',
        kind: 'bash',
        status: 'failed',
        exit_code: 1,
      }],
    }, state)).toEqual([])
    expect(mapXaiSessionUpdate({
      sessionUpdate: 'background_tasks',
      tasks: [{
        task_id: 'task-9',
        command: 'bun install',
        kind: 'bash',
        status: 'completed',
        exit_code: 0,
        output_file: '/tmp/sessions/terminal/bash-tool.log',
      }],
    }, state)[0]).toMatchObject({
      type: 'task_notification',
      taskId: 'task-9',
      toolUseId: 'bash-tool',
      taskStatus: 'completed',
    })
  })

  it('binds spawn tool_call_id onto task_started', () => {
    const state = createXaiCorrelationState()
    const started = mapXaiSessionUpdate({
      sessionUpdate: 'subagent_spawned',
      subagent_id: 'sa-9',
      tool_call_id: 'spawn-tool',
      description: 'Explore',
      subagent_type: 'general-purpose',
    }, state)
    expect(started[0]).toMatchObject({
      type: 'task_started',
      taskId: 'sa-9',
      toolUseId: 'spawn-tool',
      taskType: 'general-purpose',
    })
    expect(started[0]).not.toMatchObject({ hostSpawned: true })
  })

  it('maps goal_updated progress and complete', () => {
    const state = createXaiCorrelationState()
    const mid = mapXaiStandaloneNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 's',
      update: {
        sessionUpdate: 'goal_updated',
        goal_id: 'g1',
        objective: 'Ship feature',
        status: 'active',
        phase: 'executing',
        tokens_used: 100,
        elapsed_ms: 1000,
      },
    }, state)
    expect(mid[0]).toMatchObject({
      type: 'session_goal',
      goal: { objective: 'Ship feature', status: 'active', phase: 'executing', tokensUsed: 100 },
    })
    expect(mid[1]).toMatchObject({ type: 'task_started', taskId: 'g1', taskType: 'goal' })
    expect(mid[2]).toMatchObject({ type: 'task_progress', taskId: 'g1' })

    const done = mapXaiSessionUpdate({
      sessionUpdate: 'goal_updated',
      goal_id: 'g1',
      objective: 'Ship feature',
      status: 'complete',
      phase: 'idle',
      tokens_used: 200,
      elapsed_ms: 5000,
    }, state)
    expect(done[0]).toMatchObject({
      type: 'session_goal',
      goal: { status: 'complete' },
    })
    expect(done[1]).toMatchObject({ type: 'task_notification', taskStatus: 'completed' })
  })
})

describe('noteToolCorrelationFromAgentEvents', () => {
  it('stashes run_id from workflow tool_result JSON', () => {
    const state = createXaiCorrelationState()
    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'tu_wf',
          summary: JSON.stringify({ run_id: 'wf_corr', task_id: 't1', name: 'review' }),
          isError: false,
        },
      },
    ], state)
    expect(state.workflowToolByRunId.get('wf_corr')).toBe('tu_wf')
  })

  it('stashes run_id from real Grok WorkflowToolOutput (includes message)', () => {
    const state = createXaiCorrelationState()
    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'tu_wf',
          summary: JSON.stringify({
            run_id: 'wf_real',
            task_id: 'wf_real',
            name: 'review-changes',
            message: 'Workflow review-changes started. Progress appears under /workflows.',
          }),
          isError: false,
        },
      },
    ], state)
    expect(state.workflowToolByRunId.get('wf_real')).toBe('tu_wf')
  })

  it('does not bind run_id for validate_only workflow smoke-checks', () => {
    const state = createXaiCorrelationState()
    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_use',
          toolName: 'Workflow',
          toolUseId: 'tu_smoke',
          input: JSON.stringify({ script: 'let meta = #{ name: "x" };', validate_only: true }),
          status: 'complete',
        },
      },
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'tu_smoke',
          summary: JSON.stringify({ run_id: 'wf-smoke', ok: true }),
          isError: false,
        },
      },
    ], state)
    expect(state.smokeWorkflowToolIds.has('tu_smoke')).toBe(true)
    expect(state.workflowToolByRunId.has('wf-smoke')).toBe(false)
  })

  it('stashes subagent_id from Grok plain-text spawn ack', () => {
    const state = createXaiCorrelationState()
    const summary = [
      'Subagent started in background.',
      'subagent_id: 019fdacb-c941-7893-979b-de49ff78a03f',
      'type: general-purpose',
      'description: [reviewer] commit 498e25ff',
      '',
      'Use get_command_or_subagent_output with task_ids=["019fdacb-c941-7893-979b-de49ff78a03f"] and',
      'timeout_ms to wait for results.',
    ].join('\n')
    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'tu_spawn',
          summary,
          isError: false,
        },
      },
    ], state)
    expect(state.subagentToolById.get('019fdacb-c941-7893-979b-de49ff78a03f')).toBe('tu_spawn')
    // Pure spawn ack must not dual-write bgTaskById (taskId falls back to subagentId).
    expect(state.bgTaskById.has('019fdacb-c941-7893-979b-de49ff78a03f')).toBe(false)
  })

  it('does not rebind subagent_id when a later tool echoes the spawn ack', () => {
    const state = createXaiCorrelationState()
    const summary = [
      'Subagent started in background.',
      'subagent_id: sa-echo',
    ].join('\n')
    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_use',
          toolName: 'Agent',
          toolUseId: 'tu_spawn',
          input: '{"description":"x"}',
          status: 'complete',
        },
      },
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'tu_spawn',
          summary,
          isError: false,
        },
      },
    ], state)
    expect(state.subagentToolById.get('sa-echo')).toBe('tu_spawn')

    noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_use',
          toolName: 'TaskOutput',
          toolUseId: 'tu_out',
          input: '{"task_ids":["sa-echo"]}',
          status: 'complete',
        },
      },
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'tu_out',
          summary: 'subagent_id: sa-echo\nstarted in background',
          isError: false,
        },
      },
    ], state)
    expect(state.subagentToolById.get('sa-echo')).toBe('tu_spawn')
  })

  it('emits migration task_progress when correlating after provisional start', () => {
    const state = createXaiCorrelationState()
    state.subagentStarted.add('sa-late')
    const migrate = noteToolCorrelationFromAgentEvents([
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_use',
          toolName: 'Agent',
          toolUseId: 'tu_late',
          input: '{}',
          status: 'complete',
        },
      },
      {
        type: 'content_delta',
        messageId: 'm1',
        delta: {
          type: 'tool_result',
          toolUseId: 'tu_late',
          summary: 'Subagent started in background.\nsubagent_id: sa-late',
          isError: false,
        },
      },
    ], state)
    expect(state.subagentToolById.get('sa-late')).toBe('tu_late')
    expect(migrate).toEqual([{
      type: 'task_progress',
      taskId: 'sa-late',
      toolUseId: 'tu_late',
      description: 'sa-late',
      usage: { totalTokens: 0, toolUses: 0, durationMs: 0 },
    }])
  })
})
