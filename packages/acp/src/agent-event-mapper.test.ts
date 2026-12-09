import { describe, expect, it } from 'vitest'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { AgentEvent } from '@superone/shared/agent-types'
import {
  cancelOpenAcpTools,
  createAcpAgentEventMapper,
  grokPromptMetaMode,
  mapSessionUpdate,
  mapStopReason,
  trackOpenAcpTools,
} from './agent-event-mapper'
import { formatAcpRawOutput } from './tool-result-map'
import { AcpKnownToolCalls, normalizeAcpTool } from './tool-normalization'
import { XAI_SESSION_NOTIFICATION, XAI_TASK_BACKGROUNDED, XAI_TASK_COMPLETED } from './xai-state'

function update(value: Record<string, unknown>): SessionUpdate {
  return value as unknown as SessionUpdate
}

describe('ACP AgentEvent mapper', () => {
  it('emits todos_updated for a plan and for a merged todo_write result', () => {
    const plan = mapSessionUpdate(update({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Explore', status: 'completed' },
        { content: 'Implement', status: 'in_progress' },
      ],
    }), { messageId: 'message-1' })
    expect(plan.at(-1)).toEqual({
      type: 'todos_updated',
      todos: [
        { id: '1', subject: 'Explore', description: '', status: 'completed' },
        { id: '2', subject: 'Implement', description: '', status: 'in_progress', activeForm: 'Implement' },
      ],
    })

    const written = mapSessionUpdate(update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_todo',
      title: 'todo_write',
      status: 'completed',
      rawInput: { merge: true, todos: [{ id: '2', status: 'in_progress' }] },
      rawOutput: {
        type: 'Todo',
        TodosUpdated: {
          state: { todos: { '1': { content: 'Explore', status: 'pending' } } },
        },
      },
    }), { messageId: 'message-1' })
    expect(written.at(-1)).toEqual({
      type: 'todos_updated',
      todos: [{ id: '1', subject: 'Explore', description: '', status: 'pending' }],
    })
    expect(written.findIndex((event) => event.type === 'todos_updated')).toBeGreaterThan(
      written.findIndex((event) => event.type === 'content_delta' && event.delta.type === 'tool_result'),
    )
  })

  it('projects text, thought, tools, usage, and lifecycle without legacy deltas', () => {
    const events: AgentEvent[] = []
    const mapper = createAcpAgentEventMapper({
      messageId: 'message-1',
      emit: (event) => events.push(event),
      now: () => 1_000,
    })

    mapper.start('acp-session-1')
    expect(mapper.apply(update({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'native-1',
      content: { type: 'text', text: 'hello' },
    })).textDelta).toBe('hello')
    mapper.apply(update({
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'native-1',
      content: { type: 'text', text: 'thinking' },
    }))
    mapper.apply(update({
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-1',
      kind: 'execute',
      title: 'Run command',
      status: 'in_progress',
      rawInput: { command: 'pwd' },
      content: [],
    }))
    mapper.apply(update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'completed',
      rawOutput: { stdout: '/tmp/project' },
      content: [],
    }))
    mapper.apply(update({
      sessionUpdate: 'usage_update',
      used: 120,
      size: 1_000,
      cost: { amount: 0.05, currency: 'USD' },
    }))
    mapper.complete('end_turn')

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'status_change',
      'provider_session_id',
      'content_delta',
      'content_delta',
      'content_delta',
      'content_delta',
      'message_usage',
      'message_complete',
      'status_change',
    ])
    const blocks = events
      .filter((event) => event.type === 'content_delta')
      .map((event) => event.delta)
    expect(blocks).toContainEqual(expect.objectContaining({ type: 'thinking', thinking: 'thinking' }))
    expect(blocks).toContainEqual(expect.objectContaining({ type: 'tool_use', toolName: 'Bash', toolUseId: 'tool-1' }))
    expect(blocks).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: 'tool-1', summary: '/tmp/project' }))
  })

  it('preserves Grok config and command extensions', () => {
    expect(mapSessionUpdate(update({
      sessionUpdate: 'config_option_update',
      configOptions: [{
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'grok-code',
        options: [{ value: 'grok-code', name: 'Grok Code' }],
      }],
    }), { messageId: 'message-1' })).toContainEqual(expect.objectContaining({
      type: 'acp_models',
      selectedModelId: 'grok-code',
    }))

    expect(mapSessionUpdate(update({
      sessionUpdate: 'config_option_update',
      configOptions: [{
        id: 'reasoning_effort',
        name: 'Reasoning Effort',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [
          { value: 'high', name: 'High' },
          { value: 'low', name: 'Low' },
        ],
      }],
    }), { messageId: 'message-1' })).toContainEqual(expect.objectContaining({
      type: 'acp_modes',
      configId: 'reasoning_effort',
      selectedModeId: 'high',
      modes: [
        { id: 'low', name: 'Low', description: '' },
        { id: 'high', name: 'High', description: '' },
      ],
    }))

    expect(mapSessionUpdate(update({
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: 'review', description: 'Review changes', input: { hint: '[path]' } },
        { name: 'always-approve', description: 'hidden' },
      ],
    }), { messageId: 'message-1' })).toEqual([{
      type: 'acp_commands',
      commands: [{
        name: 'review',
        description: 'Review changes',
        argumentHint: '[path]',
        isSkill: false,
      }],
    }])
  })

  it('fills argumentHint from skill path when input.hint is missing (arguments:)', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const dir = mkdtempSync(join(tmpdir(), 'acp-pkg-arg-hint-'))
    const skillPath = join(dir, 'SKILL.md')
    try {
      writeFileSync(
        skillPath,
        '---\nname: release\narguments: "[channel] [bump]"\n---\n',
        'utf8',
      )
      expect(mapSessionUpdate(update({
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'release', description: 'Ship', input: null, _meta: { path: skillPath } },
        ],
      }), { messageId: 'message-1' })).toEqual([{
        type: 'acp_commands',
        commands: [{
          name: 'release',
          description: 'Ship',
          argumentHint: '[channel] [bump]',
          isSkill: true,
        }],
      }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('shares correlation and context state across standard and xAI updates', () => {
    const events: AgentEvent[] = []
    const mapper = createAcpAgentEventMapper({
      messageId: 'message-1',
      emit: (event) => events.push(event),
    })

    mapper.start('acp-session-1')
    mapper.apply(update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'workflow-tool',
      status: 'completed',
      rawOutput: { run_id: 'workflow-1' },
      content: [],
    }), { totalTokens: 42_000 })
    mapper.applyXaiNotification(XAI_SESSION_NOTIFICATION, {
      sessionId: 'acp-session-1',
      update: {
        sessionUpdate: 'workflow_updated',
        run_id: 'workflow-1',
        revision: 1,
        name: 'review',
        objective: 'Review changes',
        status: 'active',
      },
    })

    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_usage',
      messageId: 'message-1',
      contextTokens: 42_000,
    }))
    expect(events).toContainEqual(expect.objectContaining({
      type: 'task_started',
      taskId: 'workflow-1',
      toolUseId: 'workflow-tool',
    }))
  })

  it('holds background after the turn while a monitor is live', () => {
    const events: AgentEvent[] = []
    const mapper = createAcpAgentEventMapper({
      messageId: 'message-1',
      emit: (event) => events.push(event),
    })

    mapper.start('acp-session-1')
    mapper.applyXaiNotification(XAI_TASK_BACKGROUNDED, {
      tool_call_id: 'mon-tool',
      task_id: 'mon-1',
      command: 'tail -f build.log',
      monitor_description: 'watch the build',
    })
    mapper.complete('end_turn')
    expect(events.at(-1)).toEqual({ type: 'status_change', status: 'background' })

    mapper.applyXaiNotification(XAI_TASK_COMPLETED, {
      task_snapshot: {
        task_id: 'mon-1',
        completed: true,
        exit_code: 0,
      },
    })
    expect(events.at(-1)).toEqual({ type: 'status_change', status: 'idle' })
  })

  it('holds background after the turn while a bash task is live', () => {
    const events: AgentEvent[] = []
    const mapper = createAcpAgentEventMapper({
      messageId: 'message-1',
      emit: (event) => events.push(event),
    })

    mapper.start('acp-session-1')
    mapper.applyXaiNotification(XAI_TASK_BACKGROUNDED, {
      tool_call_id: 'bash-tool',
      task_id: 'bash-1',
      command: 'sleep 1200',
      description: 'wait',
      output_file: '/tmp/bash-1.log',
    })
    mapper.complete('end_turn')
    expect(events.at(-1)).toEqual({ type: 'status_change', status: 'background' })

    mapper.applyXaiNotification(XAI_TASK_COMPLETED, {
      task_snapshot: {
        task_id: 'bash-1',
        completed: true,
        exit_code: 0,
      },
    })
    expect(events.at(-1)).toEqual({ type: 'status_change', status: 'idle' })
  })
})

const ctx = { messageId: 'msg-1' }

function toolUseDelta(events: ReturnType<typeof mapSessionUpdate>) {
  const event = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_use')
  if (!event || event.type !== 'content_delta' || event.delta.type !== 'tool_use') {
    throw new Error('expected tool_use delta')
  }
  return event.delta
}

describe('mapSessionUpdate', () => {
  it('maps agent_message_chunk text to content_delta', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Hello' },
    }
    const events = mapSessionUpdate(update, ctx)
    expect(events).toEqual([{
      type: 'content_delta',
      messageId: 'msg-1',
      delta: { type: 'text', text: 'Hello' },
    }])
  })

  it('maps agent_thought_chunk to thinking delta', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'reasoning…' },
    }
    const events = mapSessionUpdate(update, ctx)
    expect(events[0]).toMatchObject({
      type: 'content_delta',
      delta: { type: 'thinking', thinking: 'reasoning…' },
    })
  })

  it('maps tool_call to Claude-shaped tool_use', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_1',
      title: 'Read file',
      kind: 'read',
      status: 'pending',
      rawInput: { path: '/tmp/a.ts' },
      locations: [{ path: '/tmp/a.ts' }],
    }
    const events = mapSessionUpdate(update, ctx)
    expect(events).toHaveLength(1)
    const delta = toolUseDelta(events)
    expect(delta).toMatchObject({
      type: 'tool_use',
      toolUseId: 'call_1',
      toolName: 'Read',
      status: 'streaming',
      toolFilePath: '/tmp/a.ts',
      toolSummary: 'Read file',
    })
    expect(JSON.parse(delta.input as string)).toEqual({ file_path: '/tmp/a.ts' })
  })

  it('maps completed edit tool_call_update with diff into Edit tool_use + result', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_edit',
      kind: 'edit',
      status: 'completed',
      content: [{
        type: 'diff',
        path: '/tmp/a.ts',
        oldText: 'a',
        newText: 'b',
      }],
    }
    const events = mapSessionUpdate(update, ctx)
    const use = toolUseDelta(events)
    expect(use.toolName).toBe('Edit')
    expect(use.status).toBe('complete')
    expect(JSON.parse(use.input as string)).toEqual({
      file_path: '/tmp/a.ts',
      old_string: 'a',
      new_string: 'b',
    })
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({
      type: 'content_delta',
      delta: {
        type: 'tool_result',
        toolUseId: 'call_edit',
        isError: false,
      },
    })
  })

  it('maps completed tool_call_update to tool_result', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_1',
      status: 'completed',
      content: [{
        type: 'content',
        content: { type: 'text', text: 'file body' },
      }],
    }
    const events = mapSessionUpdate(update, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({
      type: 'content_delta',
      delta: {
        type: 'tool_result',
        toolUseId: 'call_1',
        summary: 'file body',
        isError: false,
      },
    })
  })

  it('stamps a Grok BackgroundTaskStarted output file onto the bash result', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_bg',
      status: 'completed',
      content: [{
        type: 'content',
        content: { type: 'text', text: 'Background task bash-1 started' },
      }],
      rawOutput: {
        type: 'BackgroundTaskStarted',
        task_id: 'bash-1',
        task_type: 'bash',
        output_file: '/tmp/sessions/terminal/bash-1.log',
      },
    }, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({
      type: 'content_delta',
      delta: {
        type: 'tool_result',
        toolUseId: 'call_bg',
        summary: 'Background task bash-1 started',
        outputPath: '/tmp/sessions/terminal/bash-1.log',
      },
    })
  })

  it('prefixes only a failed Generic Auto classifier deny', () => {
    const text = 'Tool `Bash` was not executed: Auto mode blocked this action (shell)'
    const completed = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_ok',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text } }],
    }, ctx)
    const failed = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_deny',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text } }],
    }, ctx)
    expect(completed.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')).toMatchObject({
      delta: { summary: text, isError: false },
    })
    expect(failed.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')).toMatchObject({
      delta: { summary: `[denied] ${text}`, isError: true },
    })
  })

  it('maps execute tool_call to Bash', () => {
    // Grok sends execute calls without a title.
    const update = {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_bash',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { cmd: 'pwd' },
    } as SessionUpdate
    const delta = toolUseDelta(mapSessionUpdate(update, ctx))
    expect(delta.toolName).toBe('Bash')
    expect(JSON.parse(delta.input as string)).toEqual({ command: 'pwd' })
  })

  it('maps plan entries to hidden TodoWrite tool_use + tool_result', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Explore', priority: 'high', status: 'completed' },
        { content: 'Implement', priority: 'medium', status: 'in_progress' },
      ],
    }
    const events = mapSessionUpdate(update, ctx)
    expect(events).toHaveLength(3)
    const use = toolUseDelta(events)
    expect(use.toolName).toBe('TodoWrite')
    expect(use.toolUseId).toBe('acp-plan:msg-1')
    const todos = JSON.parse(use.input as string).todos
    expect(todos).toEqual([
      { content: 'Explore', status: 'completed' },
      { content: 'Implement', status: 'in_progress', activeForm: 'Implement' },
    ])
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({
      type: 'content_delta',
      delta: { type: 'tool_result', toolUseId: 'acp-plan:msg-1', isError: false },
    })
    expect(events[2]).toEqual({
      type: 'todos_updated',
      todos: [
        { id: '1', subject: 'Explore', description: '', status: 'completed' },
        { id: '2', subject: 'Implement', description: '', status: 'in_progress', activeForm: 'Implement' },
      ],
    })
  })

  it('publishes the merged todo_write list after the tool result', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_todo',
      title: 'todo_write',
      status: 'completed',
      rawInput: { merge: true, todos: [{ id: '2', status: 'in_progress' }] },
      rawOutput: {
        type: 'Todo',
        TodosUpdated: {
          state: {
            todos: {
              '1': { content: 'Explore', status: 'pending' },
              '2': { content: 'Implement', status: 'in_progress' },
            },
          },
        },
      },
    }, ctx)
    const resultIndex = events.findIndex((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(resultIndex).toBeGreaterThanOrEqual(0)
    expect(events.at(-1)).toEqual({
      type: 'todos_updated',
      todos: [
        { id: '1', subject: 'Explore', description: '', status: 'pending' },
        { id: '2', subject: 'Implement', description: '', status: 'in_progress', activeForm: 'Implement' },
      ],
    })
    expect(events.length - 1).toBeGreaterThan(resultIndex)
  })

  it('falls back to the todo_write input when the tool returns no snapshot', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_todo',
      title: 'todo_write',
      status: 'completed',
      rawInput: { merge: false, todos: [{ id: '1', content: 'Ship', status: 'pending' }] },
    }, ctx)
    expect(events.at(-1)).toEqual({
      type: 'todos_updated',
      todos: [{ id: '1', subject: 'Ship', description: '', status: 'pending' }],
    })
  })

  it('binds embedded terminal and maps execute to Bash with command', () => {
    const binds: Array<[string, string]> = []
    const update: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_term',
      kind: 'execute',
      status: 'in_progress',
      title: 'Run tests',
      content: [{ type: 'terminal', terminalId: 'term_1' }],
    }
    const delta = toolUseDelta(mapSessionUpdate(update, ctx, {
      resolveTerminalCommand: (id) => id === 'term_1' ? 'npm test' : undefined,
      onTerminalEmbedded: (tid, tuid) => binds.push([tid, tuid]),
    }))
    expect(binds).toEqual([['term_1', 'call_term']])
    expect(delta.toolName).toBe('Bash')
    expect(JSON.parse(delta.input as string)).toEqual({ command: 'npm test' })
  })


  it('maps current_mode_update plan to permissionMode plan', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'plan',
    }, ctx)
    expect(events).toEqual([{ type: 'permission_mode_change', mode: 'plan' }])
  })

  it('restores the yolo baseline when current_mode_update leaves plan', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'default',
    }, ctx, { yoloBaseline: 'auto' })
    expect(events).toEqual([{ type: 'permission_mode_change', mode: 'auto' }])
  })

  it('does not force SuperOne default when leaving plan without a baseline', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'ask',
    }, ctx)
    expect(events).toEqual([{ type: 'permission_mode_change', mode: 'default' }])
  })

  it('preserves auto baseline when current_mode_update reports accept-edits', () => {
    expect(mapSessionUpdate({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'accept-edits',
    }, ctx, { yoloBaseline: 'auto' })).toEqual([{ type: 'permission_mode_change', mode: 'auto' }])
    expect(mapSessionUpdate({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'accept-edits',
    }, ctx, { yoloBaseline: 'acceptEdits' })).toEqual([{ type: 'permission_mode_change', mode: 'acceptEdits' }])
    expect(mapSessionUpdate({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'accept-edits',
    }, ctx)).toEqual([{ type: 'permission_mode_change', mode: 'acceptEdits' }])
  })

  it('stamps prompt _meta.mode plan vs agent', () => {
    expect(grokPromptMetaMode('plan')).toBe('plan')
    expect(grokPromptMetaMode('default')).toBe('agent')
    expect(grokPromptMetaMode('ask')).toBe('agent')
  })

  it('maps available_commands_update to acp_commands', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: 'web', description: 'Search the web', input: { hint: 'query' } },
        { name: '/plan', description: 'Make a plan' },
        { name: '', description: 'skip empty' },
      ],
    }
    const events = mapSessionUpdate(update, ctx)
    expect(events).toEqual([{
      type: 'acp_commands',
      commands: [
        { name: 'web', description: 'Search the web', argumentHint: 'query', isSkill: false },
        { name: 'plan', description: 'Make a plan', argumentHint: '', isSkill: false },
      ],
    }])
  })

  it('marks Grok workflow ads via _meta.workflowSource', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        {
          name: 'review-changes',
          description: 'Workflow: Review the PR',
          input: { hint: '<args>' },
          _meta: { workflowSource: 'project', workflowPath: '.grok/workflows/review-changes.rhai' },
        },
      ],
    } as SessionUpdate
    const events = mapSessionUpdate(update, ctx)
    expect(events).toEqual([{
      type: 'acp_commands',
      commands: [
        {
          name: 'review-changes',
          description: 'Workflow: Review the PR',
          argumentHint: '<args>',
          isSkill: false,
          isWorkflow: true,
          workflowSource: 'project',
          workflowPath: '.grok/workflows/review-changes.rhai',
        },
      ],
    }])
  })

  it('fills argumentHint from skill file when Grok omits input.hint (arguments: key)', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const dir = mkdtempSync(join(tmpdir(), 'acp-arg-hint-'))
    const skillPath = join(dir, 'SKILL.md')
    try {
      writeFileSync(
        skillPath,
        '---\nname: release\ndescription: Ship\narguments: "[alpha|beta] [patch]"\n---\nbody\n',
        'utf8',
      )
      const update: SessionUpdate = {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          {
            name: 'release',
            description: 'Ship',
            input: null,
            _meta: { path: skillPath },
          },
        ],
      } as SessionUpdate
      const events = mapSessionUpdate(update, ctx)
      expect(events).toEqual([{
        type: 'acp_commands',
        commands: [
          {
            name: 'release',
            description: 'Ship',
            argumentHint: '[alpha|beta] [patch]',
            isSkill: true,
          },
        ],
      }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fills argumentHint from argument-hint when only that key is present on skill path', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const dir = mkdtempSync(join(tmpdir(), 'acp-arg-hint2-'))
    const skillPath = join(dir, 'SKILL.md')
    try {
      writeFileSync(
        skillPath,
        '---\nname: review\ndescription: Review\nargument-hint: "[--local | --pr]"\n---\n',
        'utf8',
      )
      const update: SessionUpdate = {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          {
            name: 'review',
            description: 'Review',
            // Grok already sent hint — must not be overwritten by file.
            input: { hint: 'from-input' },
            _meta: { path: skillPath },
          },
        ],
      } as SessionUpdate
      const events = mapSessionUpdate(update, ctx)
      expect(events[0]).toMatchObject({
        type: 'acp_commands',
        commands: [{ name: 'review', argumentHint: 'from-input', isSkill: true }],
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('hides /always-approve from acp slash commands (host permission selector owns it)', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: 'compact', description: 'Compact context' },
        { name: 'always-approve', description: 'Skip permission prompts' },
        { name: '/always-approve', description: 'with slash prefix' },
        { name: 'context', description: 'Show context' },
      ],
    }
    const events = mapSessionUpdate(update, ctx)
    expect(events).toEqual([{
      type: 'acp_commands',
      commands: [
        { name: 'compact', description: 'Compact context', argumentHint: '', isSkill: false },
        { name: 'context', description: 'Show context', argumentHint: '', isSkill: false },
      ],
    }])
  })

  it('ignores unknown update kinds', () => {
    const update = {
      sessionUpdate: 'session_info_update',
      title: 'x',
    } as SessionUpdate
    expect(mapSessionUpdate(update, ctx)).toEqual([])
  })
})

describe('mapStopReason', () => {
  it('marks cancelled as interrupted', () => {
    expect(mapStopReason('cancelled')).toEqual({ complete: false, interrupted: true })
  })

  it('marks end_turn as complete', () => {
    expect(mapStopReason('end_turn')).toEqual({ complete: true, interrupted: false })
  })
})

describe('usage_update and cancel helpers', () => {
  it('maps usage_update to message_usage with context tokens', () => {
    const update = {
      sessionUpdate: 'usage_update',
      used: 53000,
      size: 200000,
      cost: { amount: 0.045, currency: 'USD' },
    } as never
    const events = mapSessionUpdate(update, ctx)
    expect(events).toEqual([{
      type: 'message_usage',
      messageId: 'msg-1',
      inputTokens: 0,
      outputTokens: 0,
      contextTokens: 53000,
      contextWindow: 200000,
      costUsd: 0.045,
    }])
  })

  it('trackOpenTools + cancelOpenToolEvents closes open tools', () => {
    const open = new Set<string>()
    const toolEvents = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      kind: 'read',
      status: 'in_progress',
      rawInput: { path: '/a' },
    } as never, ctx)
    trackOpenAcpTools(open, toolEvents)
    expect(open.has('c1')).toBe(true)
    const cancelled = cancelOpenAcpTools('msg-1', open)
    expect(open.size).toBe(0)
    expect(cancelled.some((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')).toBe(true)
  })


})

describe('tool mapping from real ACP agent traces', () => {
  it('maps list_dir title to LS and does not wipe name on sparse complete', () => {
    const start = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_list',
      title: 'list_dir',
      status: 'pending',
      rawInput: { target_directory: '/proj' },
    } as never, ctx)
    expect(toolUseDelta(start).toolName).toBe('LS')
    expect(JSON.parse(toolUseDelta(start).input as string)).toEqual({ path: '/proj' })

    const mid = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_list',
      title: 'List `/proj`',
      kind: 'other',
      status: 'in_progress',
      rawInput: { variant: 'ListDir', target_directory: '/proj' },
      locations: [{ path: '/proj' }],
    } as never, ctx)
    expect(toolUseDelta(mid).toolName).toBe('LS')

    const done = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_list',
      status: 'completed',
      rawOutput: { type: 'ListDir', Content: { content: '- /proj\\n' } },
    } as never, ctx)
    // Sparse complete: no tool_use overwrite
    expect(done.every((e) => !(e.type === 'content_delta' && e.delta.type === 'tool_use'))).toBe(true)
    const result = done.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toBeTruthy()
  })

  it('keeps Grep when rawInput has pattern + glob filter', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_grep',
      title: 'grep',
      kind: 'search',
      rawInput: { pattern: 'kimi', glob: '*.ts', head_limit: 50 },
    } as never, ctx)
    expect(toolUseDelta(events).toolName).toBe('Grep')
    expect(JSON.parse(toolUseDelta(events).input as string)).toMatchObject({
      pattern: 'kimi',
      glob: '*.ts',
      head_limit: 50,
    })
  })

  it('maps WebSearch variant under search kind to WebSearch not Grep', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_ws',
      title: 'Web search:',
      kind: 'search',
      rawInput: { variant: 'WebSearch', backend: true },
    } as never, ctx)
    expect(toolUseDelta(events).toolName).toBe('WebSearch')
  })

  it('maps read_file / run_terminal_command / search_replace / web_fetch tool ids', () => {
    expect(toolUseDelta(mapSessionUpdate({
      sessionUpdate: 'tool_call', toolCallId: 'a', title: 'read_file',
      rawInput: { target_file: '/a.ts' },
    } as never, ctx)).toolName).toBe('Read')

    expect(toolUseDelta(mapSessionUpdate({
      sessionUpdate: 'tool_call', toolCallId: 'b', title: 'run_terminal_command',
      kind: 'execute', rawInput: { command: 'ls' },
    } as never, ctx)).toolName).toBe('Bash')

    expect(toolUseDelta(mapSessionUpdate({
      sessionUpdate: 'tool_call', toolCallId: 'c', title: 'search_replace',
      kind: 'edit', rawInput: { file_path: '/a.ts', old_string: 'a', new_string: 'b' },
    } as never, ctx)).toolName).toBe('Edit')

    expect(toolUseDelta(mapSessionUpdate({
      sessionUpdate: 'tool_call', toolCallId: 'd', title: 'web_fetch',
      kind: 'fetch', rawInput: { url: 'https://example.com' },
    } as never, ctx)).toolName).toBe('WebFetch')
  })
})

describe('Grok ImageGen tool_result → media gallery summary', () => {
  it('normalizes typed MediaGenOutput raw_output into status+savedPaths JSON', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_img',
      title: 'image_gen',
      status: 'completed',
      rawInput: { variant: 'ImageGen', prompt: 'a test image' },
      rawOutput: {
        type: 'ImageGen',
        path: '/Users/me/.grok/sessions/s/images/1.jpg',
        filename: '1.jpg',
        session_folder: 'images',
      },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toBeTruthy()
    if (!result || result.type !== 'content_delta' || result.delta.type !== 'tool_result') {
      throw new Error('expected tool_result')
    }
    expect(JSON.parse(result.delta.summary)).toEqual({
      status: 'generated',
      savedPaths: ['/Users/me/.grok/sessions/s/images/1.jpg'],
      provider: 'grok',
    })
  })

  it('does not force gallery JSON when path is empty (ZDR / upload-only)', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_vid',
      title: 'image_to_video',
      status: 'completed',
      rawOutput: {
        type: 'ImageToVideo',
        path: '',
        filename: '',
        session_folder: '',
        uploaded_url: 'https://bucket.example/v.mp4',
      },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toBeTruthy()
    if (!result || result.type !== 'content_delta' || result.delta.type !== 'tool_result') {
      throw new Error('expected tool_result')
    }
    // Falls back to stringified raw output / text — must NOT claim savedPaths.
    const summary = result.delta.summary
    expect(() => JSON.parse(summary)).not.toThrow()
    const parsed = JSON.parse(summary) as { savedPaths?: string[] }
    expect(parsed.savedPaths).toBeUndefined()
  })
})

describe('formatAcpRawOutput', () => {
  it('preserves Grok WorkflowToolOutput JSON (run_id + message) for correlation', () => {
    const raw = {
      run_id: 'wf_live',
      task_id: 'wf_live',
      name: 'review-changes',
      message: 'Workflow review-changes started. Progress appears under /workflows.',
    }
    const out = formatAcpRawOutput(raw)
    expect(out).toContain('run_id')
    expect(out).toContain('wf_live')
    const parsed = JSON.parse(out) as typeof raw
    expect(parsed.run_id).toBe('wf_live')
    expect(parsed.message).toContain('started')
  })

  it('unwraps the MCP result envelope to the tool payload', () => {
    // Real grok shape: the variant key (OkayOutput) is a serde tag around the payload.
    expect(formatAcpRawOutput({
      type: 'MCP',
      tool_name: 'read_manual',
      server_name: 'superone',
      output: { OkayOutput: '# Widget — Visual creation suite' },
    })).toBe('# Widget — Visual creation suite')
  })

  it('unwraps an MCP error variant without knowing its tag name', () => {
    expect(formatAcpRawOutput({
      type: 'MCP',
      tool_name: 'widget_show',
      server_name: 'superone',
      output: { ErrorOutput: 'tool execution failed' },
    })).toBe('tool execution failed')
  })

  it('unwraps ListDir Content.content tree', () => {
    const tree = '- /proj/node_modules/@opencode-ai/models/\n  - dist/\n    - client.d.ts\n  - package.json\n'
    expect(formatAcpRawOutput({
      type: 'ListDir',
      Content: {
        content: tree,
        absolute_root_path: '/proj/node_modules/@opencode-ai/models',
      },
    })).toBe(tree)
  })

  it('maps completed ListDir tool_call_update summary to tree not JSON', () => {
    const tree = '- /tmp/a/\n  - b.ts\n'
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_ls',
      status: 'completed',
      rawOutput: {
        type: 'ListDir',
        Content: { content: tree, absolute_root_path: '/tmp/a' },
      },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({
      type: 'content_delta',
      delta: { type: 'tool_result', summary: tree, isError: false },
    })
  })

  it('unwraps standard MCP tool CallToolResult envelopes into clean payload text', () => {
    expect(formatAcpRawOutput({
      content: [{ type: 'text', text: '{"session":{"id":"123"}}' }],
    })).toBe('{"session":{"id":"123"}}')
  })

  it('supersedes preview tool summary in update.content when rawOutput is provided', () => {
    const rawResult = JSON.stringify({ session: { id: 's-123' } })
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_read',
      title: 'Session Meta Read',
      status: 'completed',
      rawInput: {
        ServerName: 'superone',
        ToolName: 'session_read',
        Arguments: { sessionId: 's-123', view: 'meta' },
        toolSummary: 'Read session metadata',
      },
      content: [{ type: 'content', content: { type: 'text', text: 'Read session metadata' } }],
      rawOutput: {
        content: [{ type: 'text', text: rawResult }],
      },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({
      type: 'content_delta',
      delta: { type: 'tool_result', toolUseId: 'call_read', summary: rawResult, isError: false },
    })
  })

  it('unwraps ListDir JSON even when delivered as content text (not only rawOutput)', () => {
    const tree = '- /tmp/a/\n  - b.ts\n'
    const envelope = JSON.stringify({
      type: 'ListDir',
      Content: { content: tree, absolute_root_path: '/tmp/a' },
    })
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_ls2',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: envelope } }],
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({
      type: 'content_delta',
      delta: { type: 'tool_result', summary: tree },
    })
  })

  it('unwraps Todo TodosUpdated.summary_for_prompt', () => {
    expect(formatAcpRawOutput({
      type: 'Todo',
      TodosUpdated: { summary_for_prompt: '- [x] done\n- [ ] next' },
    })).toBe('- [x] done\n- [ ] next')
  })

  it('keeps widget_show MCP payload compact and untruncated past 4k', () => {
    const widgetPayload = JSON.stringify({
      title: 'mortgage_calculator',
      widget_code: `<div class="w">${'x'.repeat(5000)}</div>`,
      width: 720,
      height: 720,
      isSVG: false,
    })
    expect(widgetPayload.length).toBeGreaterThan(4000)
    expect(formatAcpRawOutput({
      type: 'MCP',
      tool_name: 'widget_show',
      server_name: 'superone',
      output: { OkayOutput: widgetPayload },
    })).toBe(widgetPayload)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_widget',
      status: 'completed',
      rawOutput: {
        type: 'MCP',
        tool_name: 'widget_show',
        server_name: 'superone',
        output: { OkayOutput: widgetPayload },
      },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({
      type: 'content_delta',
      delta: { type: 'tool_result', summary: widgetPayload, isError: false },
    })
    expect(JSON.parse((result as { delta: { summary: string } }).delta.summary).widget_code.length).toBeGreaterThan(4000)
  })

  it('keeps a native widget_show payload untruncated past 4k — its JSON is the UI', () => {
    const files = Array.from({ length: 50 }, (_, i) => ({
      path: `src/very/long/path/segment/number/${i}/component-file-name-${i}.tsx`,
      absolutePath: `/Users/someone/projects/repo/src/very/long/path/segment/number/${i}/component-file-name-${i}.tsx`,
      name: `component-file-name-${i}.tsx`,
      kind: 'text',
      size: 1234,
      note: `Explains what changed in file ${i} and why it matters for the review.`,
    }))
    const payload = JSON.stringify({ kind: 'native', nativeType: 'files-previewer', title: 'changed_files', root: '/Users/someone/projects/repo', files })
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_previewer',
      status: 'completed',
      rawOutput: { type: 'MCP', tool_name: 'widget_show', server_name: 'superone', output: { OkayOutput: payload } },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect((result as { delta: { summary: string } }).delta.summary).toBe(payload)
  })

  it('does not pretty-print opaque JSON when re-formatting a string payload', () => {
    const compact = '{"title":"w","widget_code":"<div/>","width":1,"height":1,"isSVG":false}'
    expect(formatAcpRawOutput(compact)).toBe(compact)
  })

  it('keeps a large session_collab_retrieve JSON payload untruncated when the update carries the tool name', () => {
    const payload = JSON.stringify({
      status: 'messages',
      messages: [{
        content: `Codex review findings:\n${'issue detail line. '.repeat(300)}`,
        fromSessionId: 'child-codex',
        from: { name: 'Codex', role: 'Reviewer', title: 'Codex - Reviewer', sessionId: 'child-codex' },
      }],
      peers: [{ name: 'Codex', role: 'Reviewer', title: 'Codex - Reviewer', sessionId: 'child-codex' }],
    })
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-collab-1',
      kind: 'other',
      title: 'superone__session_collab_retrieve',
      rawInput: {
        variant: 'UseTool',
        tool_name: 'superone__session_collab_retrieve',
        tool_input: {},
      },
      status: 'completed',
      rawOutput: {
        type: 'MCP',
        tool_name: 'session_collab_retrieve',
        server_name: 'superone',
        output: { OkayOutput: payload },
      },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({ delta: { summary: payload, isError: false } })
    // A truncated JSON string would fail this parse — that's the bug being guarded against.
    expect(() => JSON.parse((result as { delta: { summary: string } }).delta.summary)).not.toThrow()
  })

  it('keeps a large session_collab_retrieve payload untruncated even on a sparse completion update (no title/rawInput)', () => {
    const payload = JSON.stringify({
      status: 'messages',
      messages: [{ content: 'x'.repeat(4200), fromSessionId: 'child-codex' }],
      peers: [{ name: 'Codex', sessionId: 'child-codex' }],
    })
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-collab-2',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: payload } }],
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({ delta: { summary: payload, isError: false } })
    expect(() => JSON.parse((result as { delta: { summary: string } }).delta.summary)).not.toThrow()
  })

  it('keeps a large computer_snapshot payload untruncated when the update carries the tool name', () => {
    const rows = Array.from({ length: 180 }, (_, i) =>
      `  @e${i + 1},${i % 9},button,label-${i},"",0,0,100,32,press,""`).join('\n')
    const payload = JSON.stringify({
      stateId: 'S1',
      root: { kind: 'window', app: 'Kimi', bundleId: 'com.moonshot.kimichat' },
      outline: `outline[180]{ref,depth,role,name,value,x,y,w,h,can,state}:\n${rows}`,
      truncation: { nodesOmitted: 0, maxDepth: 20 },
    })
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_snapshot',
      status: 'completed',
      rawOutput: {
        type: 'MCP',
        tool_name: 'computer_snapshot',
        server_name: 'superone',
        output: { OkayOutput: payload },
      },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    const summary = (result as { delta: { summary: string } }).delta.summary
    // The chat UI JSON.parse()s this to find stateId / bundleId and to split the
    // outline out into a table — a mid-string slice makes all of that fail.
    expect(() => JSON.parse(summary)).not.toThrow()
    expect(JSON.parse(summary).stateId).toBe('S1')
  })

  it('keeps a computer_snapshot payload untruncated on a sparse completion update (no tool name)', () => {
    const rows = Array.from({ length: 180 }, (_, i) =>
      `  @e${i + 1},${i % 9},button,label-${i},"",0,0,100,32,press,""`).join('\n')
    const payload = JSON.stringify({
      stateId: 'S1',
      outline: `outline[180]{ref,depth,role,name,value,x,y,w,h,can,state}:\n${rows}`,
    })
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_snapshot_sparse',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: payload } }],
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    const summary = (result as { delta: { summary: string } }).delta.summary
    expect(() => JSON.parse(summary)).not.toThrow()
  })

  it('keeps a large browser_run payload untruncated so the block finds its runId', () => {
    // The run envelope embeds the final snapshot's element list, so a real run is
    // past 4k. Cut, the renderer cannot parse out the runId and the block shows
    // raw JSON instead of the actions the loop took.
    const payload = JSON.stringify({
      status: 'done',
      runId: 'rd258ced9',
      since_last: ['Click [2] Search', 'Type presets.Query \u2192 [1] Search Wikipedia'],
      steps: 12,
      elapsed_ms: 48000,
      snapshot: {
        url: 'https://en.wikipedia.org/w/index.php?title=TypeScript&action=history',
        title: 'Revision history',
        text: 'x'.repeat(500),
        elements: Array.from({ length: 200 }, (_, i) => ({ index: String(i), role: 'link', label: `Revision ${i}` })),
      },
    })
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_browser_run',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: payload } }],
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    const summary = (result as { delta: { summary: string } }).delta.summary
    expect(() => JSON.parse(summary)).not.toThrow()
    expect(JSON.parse(summary).runId).toBe('rd258ced9')
  })

  it('still truncates an unrelated large JSON tool result at 4000 chars', () => {
    const payload = JSON.stringify({ status: 'ok', items: Array.from({ length: 400 }, (_, i) => `entry-${i}`) })
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-other-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: payload } }],
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    const summary = (result as { delta: { summary: string } }).delta.summary
    expect(summary.length).toBeLessThanOrEqual(4001)
    expect(() => JSON.parse(summary)).toThrow()
  })

  it('keeps a large session_list TOON payload untruncated when the update carries the tool name', () => {
    // Large session_list TOON (paginated beyond the default 20) can exceed the 4k UI cap.
    // Truncation made SessionArchiveToolBlock decode fail and show "0 sessions"
    // while the model still saw the full MCP result.
    const rows = Array.from({ length: 30 }, (_, i) => {
      const id = `a1b2c3d4-1111-4000-8000-${String(i).padStart(12, 'a')}`
      return `  ${id},Session title ${i} with enough chars to grow,acp,grok-build,"2026-08-10T15:26:00.000Z","2026-08-10T15:26:00.000Z",${i + 1},false,false,null,null,${i === 0}`
    }).join('\n')
    const payload = [
      'projectPath: /Users/me/projects/super-one',
      'order: last_active_desc',
      'offset: 0',
      'limit: 30',
      'count: 30',
      'sessions[30]{id,title,harness,acpAgentId,createdAt,lastActiveAt,messageCount,pinned,hidden,parentId,branch,isSelf}:',
      rows,
    ].join('\n')
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-session-list-1',
      kind: 'other',
      title: 'superone__session_list',
      rawInput: {
        variant: 'UseTool',
        tool_name: 'superone__session_list',
        tool_input: { limit: 30 },
      },
      status: 'completed',
      rawOutput: {
        type: 'MCP',
        tool_name: 'session_list',
        server_name: 'superone',
        output: { OkayOutput: payload },
      },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({ delta: { summary: payload, isError: false } })
    expect((result as { delta: { summary: string } }).delta.summary.length).toBe(payload.length)
    expect((result as { delta: { summary: string } }).delta.summary).toContain('sessions[30]')
  })

  it('keeps a large session_list TOON payload untruncated on sparse completion (shape fallback)', () => {
    const rows = Array.from({ length: 28 }, (_, i) => {
      const id = `b2c3d4e5-2222-4000-8000-${String(i).padStart(12, 'b')}`
      return `  ${id},Title ${i},claude,null,"2026-08-01T00:00:00.000Z","2026-08-01T00:00:00.000Z",${i},false,false,null,null,false`
    }).join('\n')
    const payload = [
      'projectPath: /tmp/proj',
      'count: 28',
      'sessions[28]{id,title,harness,acpAgentId,createdAt,lastActiveAt,messageCount,pinned,hidden,parentId,branch,isSelf}:',
      rows,
    ].join('\n')
    expect(payload.length).toBeGreaterThan(4000)

    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-session-list-2',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: payload } }],
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toMatchObject({ delta: { summary: payload, isError: false } })
    expect((result as { delta: { summary: string } }).delta.summary).toContain('sessions[28]')
  })
})

describe('Grok Build tool meta mapping', () => {
  it('maps search_tool / SearchTool to SearchTools with query summary input', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_st',
      title: 'search_tool',
      rawInput: { query: 'github pull request comment list', limit: 10 },
      _meta: {
        'x.ai/tool': {
          version: 1,
          name: 'search_tool',
          kind: 'search_tool',
          namespace: 'grok_build',
          label: 'Search Tools',
          read_only: true,
        },
      },
    } as never, ctx)
    expect(toolUseDelta(events).toolName).toBe('SearchTools')
    expect(JSON.parse(toolUseDelta(events).input as string)).toMatchObject({
      query: 'github pull request comment list',
      limit: 10,
    })
  })

  it('maps list_dir via _meta even when title is human List path', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_ls_meta',
      kind: 'other',
      title: 'List `/proj`',
      rawInput: { variant: 'ListDir', target_directory: '/proj' },
      _meta: {
        'x.ai/tool': { name: 'list_dir', kind: 'list', namespace: 'grok_build', label: 'List Files' },
      },
    } as never, ctx)
    expect(toolUseDelta(events).toolName).toBe('LS')
  })
})

// Grok routes every MCP call through a generic `use_tool` envelope; payloads below are
// verbatim from an event-trace recording of a real grok-build session.
describe('Grok use_tool MCP envelope', () => {
  const useToolMeta = {
    'x.ai/tool': {
      version: 1,
      name: 'use_tool',
      kind: 'use_tool',
      namespace: 'grok_build',
      label: 'Use Tool',
      read_only: false,
    },
  }

  it('unwraps tool_call to the canonical mcp__server__tool name the UI parses', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-x-2',
      title: 'use_tool',
      rawInput: {
        tool_name: 'superone__session_rename',
        tool_input: { title: '测试房贷计算器 Widget' },
      },
      _meta: useToolMeta,
    } as never, ctx)
    const delta = toolUseDelta(events)
    expect(delta.toolName).toBe('mcp__superone__session_rename')
    // The envelope must be peeled off the input too — not surfaced as tool_name/tool_input.
    expect(JSON.parse(delta.input as string)).toEqual({ title: '测试房贷计算器 Widget' })
  })

  it('unwraps tool_call_update, where title already carries the combined tool id', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-x-4',
      kind: 'other',
      title: 'superone__widget_show',
      rawInput: {
        variant: 'UseTool',
        tool_name: 'superone__widget_show',
        tool_input: { title: 'mortgage_calculator', widget_code: '<div/>' },
      },
      _meta: useToolMeta,
    } as never, ctx)
    const delta = toolUseDelta(events)
    expect(delta.toolName).toBe('mcp__superone__widget_show')
    expect(JSON.parse(delta.input as string)).toMatchObject({ title: 'mortgage_calculator' })
  })

  it('keeps grok native tools out of the envelope path', () => {
    expect(normalizeAcpTool({
      toolCallId: 'call-native',
      title: 'run_terminal_command',
      rawInput: { command: 'echo hi', description: 'probe' },
      _meta: {
        'x.ai/tool': { name: 'run_terminal_command', kind: 'execute', namespace: 'grok_build' },
      },
    } as never)?.toolName).toBe('Bash')
  })

  it('leaves a use_tool envelope alone when the tool id carries no server prefix', () => {
    // Nothing to build `mcp__<server>__<tool>` from — must not fabricate a name.
    expect(normalizeAcpTool({
      toolCallId: 'call-bare',
      title: 'use_tool',
      rawInput: { tool_name: 'localthing', tool_input: {} },
      _meta: useToolMeta,
    } as never)?.toolName).toBe('UseTool')
  })

  it('skips a sparse use_tool until tool_name arrives', () => {
    expect(normalizeAcpTool({
      toolCallId: 'call-pending',
      title: 'use_tool',
      status: 'pending',
      kind: 'other',
      _meta: useToolMeta,
    } as never)).toBeNull()
  })
})

describe('Grok full tool set mapping', () => {
  const grokMeta = (name: string, kind: string, label: string) => ({
    'x.ai/tool': { version: 1, name, kind, namespace: 'grok_build', label, read_only: true },
  })

  it.each([
    ['read_file', 'read', 'Read', { target_file: '/a.ts' }, 'Read'],
    ['search_replace', 'edit', 'Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }, 'Edit'],
    ['hashline_edit', 'edit', 'Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }, 'Edit'],
    ['grep', 'search', 'Search', { pattern: 'foo', path: '/proj' }, 'Grep'],
    ['list_dir', 'list', 'List Files', { target_directory: '/proj' }, 'LS'],
    ['run_terminal_command', 'execute', 'Run Command', { command: 'pwd' }, 'Bash'],
    ['web_search', 'fetch', 'Web Search', { query: 'xai' }, 'WebSearch'],
    ['web_fetch', 'fetch', 'Web Fetch', { url: 'https://x.ai' }, 'WebFetch'],
    ['todo_write', 'other', 'Todo', { todos: [] }, 'TodoWrite'],
    ['search_tool', 'search_tool', 'Search Tools', { query: 'github issue' }, 'SearchTools'],
    ['use_tool', 'other', 'Use Tool', { tool_name: 'GitHub__list_issues' }, 'mcp__GitHub__list_issues'],
    ['spawn_subagent', 'other', 'Spawn', { description: 'explore' }, 'Agent'],
    ['memory_search', 'search', 'Memory', { query: 'prior decision' }, 'MemorySearch'],
    ['memory_get', 'read', 'Memory Read', { path: 'MEMORY.md' }, 'MemoryGet'],
    ['deploy_app', 'other', 'Deploy App', { name: 'app' }, 'DeployApp'],
    ['lsp', 'other', 'Code Intelligence', { operation: 'hover' }, 'Lsp'],
    ['x_search', 'search', 'X Search', { query: 'grok' }, 'XSearch'],
    ['ask_user_question', 'ask_user', 'Ask User', { questions: [{ question: 'Pick?', options: [{ label: 'A' }] }] }, 'AskUserQuestion'],
    ['get_command_or_subagent_output', 'other', 'Task Output', { task_ids: ['t1'], timeout_ms: 60000 }, 'TaskOutput'],
    ['get_task_output', 'other', 'Task Output', { task_id: 't2' }, 'TaskOutput'],
    ['kill_task', 'other', 'Kill', { task_id: 't3' }, 'KillTask'],
    ['enter_plan_mode', 'other', 'Plan', {}, 'EnterPlanMode'],
    ['exit_plan_mode', 'other', 'Exit Plan', {}, 'ExitPlanMode'],
    ['open_page', 'fetch', 'Open Page', { url: 'https://x.ai' }, 'WebFetch'],
    ['skill', 'other', 'Skill', { skill: 'help' }, 'Skill'],
    ['image_gen', 'other', 'Image', { prompt: 'cat' }, 'ImageGen'],
    ['monitor', 'other', 'Monitor', { description: 'watch logs' }, 'Monitor'],
    ['update_goal', 'other', 'Goal', { message: 'done' }, 'UpdateGoal'],
  ] as const)('maps grok %s → %s', (name, kind, label, rawInput, expected) => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: `c_${name}`,
      title: name,
      kind,
      rawInput,
      _meta: grokMeta(name, kind, label),
    } as never, ctx)
    expect(toolUseDelta(events).toolName).toBe(expected)
  })

  it('normalizes TaskOutput task_ids into task_id summary field', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'c_to',
      title: 'get_command_or_subagent_output',
      kind: 'other',
      rawInput: { variant: 'TaskOutput', task_ids: ['abc-1', 'abc-2'], timeout_ms: 120000 },
      _meta: grokMeta('get_command_or_subagent_output', 'other', 'Task Output'),
    } as never, ctx)
    const delta = toolUseDelta(events)
    expect(delta.toolName).toBe('TaskOutput')
    expect(JSON.parse(delta.input as string)).toMatchObject({
      task_id: 'abc-1',
      task_ids: ['abc-1', 'abc-2'],
      timeout_ms: 120000,
    })
  })

  it('promotes Grok [reviewer] description prefix to subagent_type', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c_rev',
      title: 'spawn_subagent',
      kind: 'other',
      rawInput: {
        type: 'general-purpose',
        description: '[reviewer] local changes',
        prompt: 'review the diff',
      },
      _meta: grokMeta('spawn_subagent', 'other', 'Spawn'),
    } as never)).toMatchObject({
      toolName: 'Agent',
      input: {
        subagent_type: 'reviewer',
        description: 'local changes',
        prompt: 'review the diff',
      },
    })
  })

  it('leaves a same-named Grok subagent unflagged as the Antigravity image generator', () => {
    const normalized = normalizeAcpTool({
      toolCallId: 'c_img',
      title: 'spawn_subagent',
      kind: 'other',
      rawInput: { type: 'image-generator', description: 'draw an icon', prompt: 'draw' },
      _meta: grokMeta('spawn_subagent', 'other', 'Spawn'),
    } as never)
    expect(normalized).toMatchObject({ toolName: 'Agent', input: { subagent_type: 'image-generator' } })
    expect(normalized?.input).not.toHaveProperty('isImageGenerator')
  })

  it('maps ask_user_question with questions payload', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'c_ask',
      title: 'ask_user_question',
      kind: 'ask_user',
      rawInput: {
        questions: [{
          question: 'Which approach?',
          options: [
            { label: 'A', description: 'first' },
            { label: 'B', description: 'second' },
          ],
        }],
      },
      _meta: grokMeta('ask_user_question', 'ask_user', 'Ask User'),
    } as never, ctx)
    const delta = toolUseDelta(events)
    expect(delta.toolName).toBe('AskUserQuestion')
    const input = JSON.parse(delta.input as string)
    expect(input.questions).toHaveLength(1)
    expect(input.questions[0].question).toBe('Which approach?')
  })

  it('formats SearchTool result as readable tool catalog', () => {
    const payload = {
      results: [
        {
          server: 'GitHub',
          tools: [
            { tool_name: 'GitHub__get_pull_request_comments', description: 'Get PR comments', score: 7.3 },
          ],
        },
      ],
      note: 'more tools hidden',
    }
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c_st',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: JSON.stringify(payload) } }],
      rawOutput: { type: 'SearchTool', result_count: 1, content: JSON.stringify(payload) },
    } as never, ctx)
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result?.type).toBe('content_delta')
    if (result?.type === 'content_delta' && result.delta.type === 'tool_result') {
      expect(result.delta.summary).toContain('Found 1 tool')
      expect(result.delta.summary).toContain('[GitHub]')
      expect(result.delta.summary).toContain('GitHub__get_pull_request_comments')
      expect(result.delta.summary).not.toContain('input_schema')
    }
  })
})

describe('Grok Grep / WebSearch summary wiring', () => {
  it('extracts Grep pattern from refine title when raw_input is sparse', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_grep',
      title: 'getToolDisplay',
      kind: 'search',
      rawInput: { variant: 'Grep' },
      _meta: {
        'x.ai/tool': {
          version: 1,
          name: 'grep',
          kind: 'search',
          namespace: 'grok_build',
          label: 'Grep',
          read_only: true,
          input: { pattern: 'getToolDisplay' },
        },
      },
    } as never, ctx)
    const delta = toolUseDelta(events)
    expect(delta.toolName).toBe('Grep')
    expect(JSON.parse(delta.input as string)).toMatchObject({ pattern: 'getToolDisplay' })
    expect(delta.toolSummary).toBe('getToolDisplay')
  })

  it('extracts WebSearch query from refine title Web search: "…"', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_ws',
      title: 'Web search: "superone electron mcp"',
      kind: 'search',
      rawInput: { variant: 'WebSearch', query: 'superone electron mcp' },
      _meta: {
        'x.ai/tool': {
          version: 1, name: 'web_search', kind: 'fetch', namespace: 'grok_build',
          label: 'Web Search', read_only: true,
        },
      },
    } as never, ctx)
    const delta = toolUseDelta(events)
    expect(delta.toolName).toBe('WebSearch')
    expect(JSON.parse(delta.input as string)).toMatchObject({ query: 'superone electron mcp' })
    expect(delta.toolSummary).toBe('superone electron mcp')
  })

  it('fills WebSearch query from title when raw_input has only backend flags', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_ws_title',
      title: 'Web search: "from title only"',
      kind: 'search',
      rawInput: { variant: 'WebSearch', backend: true },
    } as never, ctx)
    const delta = toolUseDelta(events)
    expect(delta.toolName).toBe('WebSearch')
    expect(JSON.parse(delta.input as string)).toMatchObject({ query: 'from title only' })
    expect(delta.toolSummary).toBe('from title only')
  })

  it('backfills WebSearch query from backend raw_output on complete', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_ws_be',
      title: 'Web search:',
      status: 'completed',
      rawOutput: {
        action: { type: 'search', query: 'agent client protocol', sources: [{ url: 'https://example.com' }] },
      },
    } as never, ctx)
    const use = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_use')
    expect(use?.type).toBe('content_delta')
    if (use?.type === 'content_delta' && use.delta.type === 'tool_use') {
      expect(use.delta.toolName).toBe('WebSearch')
      expect(JSON.parse(use.delta.input as string)).toEqual({ query: 'agent client protocol' })
      expect(use.delta.toolSummary).toBe('agent client protocol')
    }
    const result = events.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(result).toBeTruthy()
  })

  it('uses meta x.ai/tool.input.pattern for Grep when raw_input empty', () => {
    const events = mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_grep_meta',
      title: 'grep',
      kind: 'search',
      rawInput: {},
      _meta: {
        'x.ai/tool': {
          version: 1,
          name: 'grep',
          kind: 'search',
          namespace: 'grok_build',
          label: 'Grep',
          read_only: true,
          input: { pattern: 'from-meta', path: '/proj' },
        },
      },
    } as never, ctx)
    const delta = toolUseDelta(events)
    expect(delta.toolName).toBe('Grep')
    expect(JSON.parse(delta.input as string)).toMatchObject({ pattern: 'from-meta', path: '/proj' })
    expect(delta.toolSummary).toMatch(/from-meta/)
  })

  it('replaces preview summary in sparse tool_call_update with rawOutput when tool was previously opened', () => {
    const ctx = { messageId: 'm1' }
    const knownToolCalls = new AcpKnownToolCalls()
    mapSessionUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_sparse_1',
      title: 'mcp__superone__session_list',
      status: 'in_progress',
      rawInput: { limit: 10 },
      _meta: { prompt: 'List recent sessions' },
    } as never, ctx, { knownToolCalls })

    const realToon = 'sessions[1]:\n  - id: s1\n    title: Test\n'
    const doneEvents = mapSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_sparse_1',
      status: 'completed',
      rawOutput: realToon,
      content: [{ type: 'content', content: { type: 'text', text: 'List recent sessions' } }],
    } as never, ctx, { knownToolCalls })

    const res = doneEvents.find((e) => e.type === 'content_delta' && e.delta.type === 'tool_result')
    expect(res).toBeDefined()
    if (res?.type === 'content_delta' && res.delta.type === 'tool_result') {
      expect(res.delta.summary).toBe(realToon)
      expect(res.delta.summary).not.toContain('List recent sessions')
    }
  })
})
