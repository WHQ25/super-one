import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMessageEventToRuntime, createMessageRuntime, extractResultText, extractToolEntries, buildUserMessage, extractFirstUserTitle } from './message-session-runtime'
import type { AgentEvent, ChatMessage, SendMessageRequest } from '@superone/shared/agent-types'
import { SESSION_TITLE_MAX_CHARS } from '@superone/shared/session-title'

function makeRuntime(messages: ChatMessage[]) {
  return createMessageRuntime('/test', 'sess-1', { messages })
}

function agentMessage(toolUseId: string): ChatMessage {
  return {
    id: 'msg-1',
    role: 'assistant',
    status: 'streaming',
    content: [
      { type: 'tool_use', toolName: 'Agent', toolUseId, input: '{"run_in_background":true}' },
    ],
    createdAt: '',
    providerId: 'claude',
  }
}

function getAgentBlock(runtime: ReturnType<typeof createMessageRuntime>, toolUseId: string) {
  for (const msg of runtime.messages) {
    for (const block of msg.content) {
      if (block.type === 'tool_use' && block.toolUseId === toolUseId) return block
    }
  }
  return null
}

describe('applyMessageEventToRuntime task events', () => {
  const TID = 'toolu_0167ioZRcAwRefQPx1BR68Cj'

  it('task_started initializes taskProgress entry', () => {
    let rt = makeRuntime([agentMessage(TID)])
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_started',
      taskId: 'a1aadbabbdc64b4a3',
      toolUseId: TID,
      description: 'Explore exit plan mode UI',
    } as AgentEvent)

    expect(rt.taskProgress[TID]).toEqual({
      description: 'Explore exit plan mode UI',
      taskId: 'a1aadbabbdc64b4a3',
      lastToolName: undefined,
      summary: undefined,
      totalTokens: 0,
      toolUses: 0,
      durationMs: 0,
      toolHistory: [],
    })
  })

  it('task_progress patches Agent block with taskUsage and taskToolHistory', () => {
    let rt = makeRuntime([agentMessage(TID)])
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_started',
      taskId: 'a1aadbabbdc64b4a3',
      toolUseId: TID,
      description: 'Explore exit plan mode UI',
    } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_progress',
      taskId: 'a1aadbabbdc64b4a3',
      toolUseId: TID,
      description: 'Searching for PlanApproval',
      lastToolName: 'Grep',
      usage: { totalTokens: 14450, toolUses: 1, durationMs: 6722 },
    } as AgentEvent)

    const block = getAgentBlock(rt, TID)
    expect(block).not.toBeNull()
    expect(block!.taskUsage).toEqual({ totalTokens: 14450, toolUses: 1, durationMs: 6722 })
    expect(block!.taskToolHistory).toEqual([
      { toolName: '', description: 'Explore exit plan mode UI' },
    ])
  })

  it('task_progress accumulates toolHistory across multiple events', () => {
    let rt = makeRuntime([agentMessage(TID)])
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_started', taskId: 't1', toolUseId: TID, description: 'step 1',
    } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_progress', taskId: 't1', toolUseId: TID,
      description: 'step 2', lastToolName: 'Grep',
      usage: { totalTokens: 100, toolUses: 1, durationMs: 500 },
    } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_progress', taskId: 't1', toolUseId: TID,
      description: 'step 3', lastToolName: 'Read',
      usage: { totalTokens: 200, toolUses: 2, durationMs: 1000 },
    } as AgentEvent)

    const block = getAgentBlock(rt, TID)
    expect(block!.taskToolHistory).toEqual([
      { toolName: '', description: 'step 1' },
      { toolName: 'Grep', description: 'step 2' },
    ])
    expect(block!.taskUsage).toEqual({ totalTokens: 200, toolUses: 2, durationMs: 1000 })
  })

  it('task_notification writes final state to Agent block', () => {
    let rt = makeRuntime([agentMessage(TID)])
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_started', taskId: 't1', toolUseId: TID, description: 'starting',
    } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_progress', taskId: 't1', toolUseId: TID,
      description: 'reading files', lastToolName: 'Read',
      usage: { totalTokens: 14450, toolUses: 1, durationMs: 6722 },
    } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_notification', taskId: 't1', toolUseId: TID,
      taskStatus: 'completed',
      summary: 'Agent "Explore exit plan mode UI" completed',
      usage: { totalTokens: 42601, toolUses: 17, durationMs: 133971 },
    } as AgentEvent)

    const block = getAgentBlock(rt, TID)
    expect(block!.taskUsage).toEqual({ totalTokens: 42601, toolUses: 17, durationMs: 133971 })
    expect(block!.taskSummary).toBe('Agent "Explore exit plan mode UI" completed')
    expect(block!.taskToolHistory).toEqual([
      { toolName: '', description: 'starting' },
    ])
  })

  it('task data persists in block even without task_notification (interrupt case)', () => {
    let rt = makeRuntime([agentMessage(TID)])
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_started', taskId: 't1', toolUseId: TID, description: 'step 1',
    } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_progress', taskId: 't1', toolUseId: TID,
      description: 'step 2', lastToolName: 'Bash',
      summary: 'partial work',
      usage: { totalTokens: 100, toolUses: 2, durationMs: 500 },
    } as AgentEvent)

    const block = getAgentBlock(rt, TID)
    expect(block!.taskUsage).toEqual({ totalTokens: 100, toolUses: 2, durationMs: 500 })
    expect(block!.taskToolHistory).toEqual([{ toolName: '', description: 'step 1' }])
    expect(block!.taskSummary).toBe('partial work')
  })

  it('task_notification sets outputPath on tool_result block', () => {
    const msg: ChatMessage = {
      id: 'msg-1', role: 'assistant', status: 'streaming',
      content: [
        { type: 'tool_use', toolName: 'Agent', toolUseId: TID, input: '' },
        { type: 'tool_result', toolUseId: TID, summary: 'done' },
      ],
      createdAt: '', providerId: 'claude',
    }
    let rt = makeRuntime([msg])
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_notification', taskId: 't1', toolUseId: TID,
      taskStatus: 'completed', summary: 'done',
      outputFile: '/tmp/output.md',
      usage: { totalTokens: 100, toolUses: 1, durationMs: 500 },
    } as AgentEvent)

    const resultBlock = rt.messages[0].content.find(
      (b) => b.type === 'tool_result' && b.toolUseId === TID,
    )
    expect(resultBlock).toBeDefined()
    if (resultBlock?.type === 'tool_result') {
      expect(resultBlock.outputPath).toBe('/tmp/output.md')
    }
  })

  it('task_notification with outputFile preserves identity of unrelated messages', () => {
    const other: ChatMessage = {
      id: 'msg-other',
      role: 'user',
      status: 'complete',
      content: [{ type: 'text', text: 'hello' }],
      createdAt: '',
      providerId: 'local',
    }
    const owner: ChatMessage = {
      id: 'msg-agent',
      role: 'assistant',
      status: 'streaming',
      content: [
        { type: 'tool_use', toolName: 'Agent', toolUseId: TID, input: '' },
        { type: 'tool_result', toolUseId: TID, summary: 'done' },
      ],
      createdAt: '',
      providerId: 'claude',
    }
    let rt = makeRuntime([other, owner])
    const otherRef = rt.messages[0]
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_notification', taskId: 't1', toolUseId: TID,
      taskStatus: 'completed', summary: 'done',
      outputFile: '/tmp/output.md',
      usage: { totalTokens: 100, toolUses: 1, durationMs: 500 },
    } as AgentEvent)

    expect(rt.messages[0]).toBe(otherRef)
    expect(rt.messages[1]).not.toBe(owner)
    const resultBlock = rt.messages[1].content.find(
      (b) => b.type === 'tool_result' && b.toolUseId === TID,
    )
    expect(resultBlock && resultBlock.type === 'tool_result' && resultBlock.outputPath).toBe('/tmp/output.md')
  })

  it('task_notification reads outputFile and persists taskResultText', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-test-'))
    const file = join(dir, 'output.jsonl')
    const jsonl = [
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Grep","input":{"pattern":"foo"}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Here is the final result."}]}}',
    ].join('\n')
    writeFileSync(file, jsonl)

    try {
      let rt = makeRuntime([agentMessage(TID)])
      rt = applyMessageEventToRuntime(rt, {
        type: 'task_started', taskId: 't1', toolUseId: TID, description: 'exploring',
      } as AgentEvent)
      rt = applyMessageEventToRuntime(rt, {
        type: 'task_notification', taskId: 't1', toolUseId: TID,
        taskStatus: 'completed', summary: 'done',
        outputFile: file,
        usage: { totalTokens: 500, toolUses: 5, durationMs: 3000 },
      } as AgentEvent)

      const block = getAgentBlock(rt, TID)
      expect(block!.taskResultText).toBe('Here is the final result.')
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('task_notification without outputFile has no taskResultText', () => {
    let rt = makeRuntime([agentMessage(TID)])
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_notification', taskId: 't1', toolUseId: TID,
      taskStatus: 'completed', summary: 'done',
      usage: { totalTokens: 100, toolUses: 1, durationMs: 500 },
    } as AgentEvent)

    const block = getAgentBlock(rt, TID)
    expect(block!.taskResultText).toBeUndefined()
  })

  it('persists a Grok workflow lifecycle onto the Workflow block', () => {
    const WF = 'call-wf-1'
    const message: ChatMessage = {
      ...agentMessage(WF),
      content: [{ type: 'tool_use', toolName: 'Workflow', toolUseId: WF, input: '{"source":{"type":"name","name":"parity"}}' }],
    }
    let rt = makeRuntime([message])
    rt = applyMessageEventToRuntime(rt, {
      type: 'task_progress', taskId: 'wf_1', toolUseId: WF,
      description: 'parity: gap SuperOne coverage',
      usage: { totalTokens: 10, toolUses: 2, durationMs: 1000 },
      workflowPhases: [{ title: 'Source', state: 'done' }, { title: 'Catalog', state: 'active' }],
      currentPhase: 'Catalog',
      workflowAgents: [{ label: 'cataloger', toolCount: 3, tokens: 10, state: 'running' }],
    } as AgentEvent)
    let block = getAgentBlock(rt, WF)
    expect(block!.taskDescription).toBe('parity: gap SuperOne coverage')
    expect(block!.workflowCurrentPhase).toBe('Catalog')
    expect(block!.workflowPhases).toHaveLength(2)
    expect(block!.workflowAgents).toEqual([{ label: 'cataloger', toolCount: 3, tokens: 10, state: 'running' }])
    expect(block!.taskStatus).toBeUndefined()

    rt = applyMessageEventToRuntime(rt, {
      type: 'task_notification', taskId: 'wf_1', toolUseId: WF,
      taskStatus: 'completed', outputFile: '', summary: 'Wrote the plan',
      resultText: 'Plan written to docs/plan.md',
      usage: { totalTokens: 900, toolUses: 12, durationMs: 60000 },
    } as AgentEvent)
    block = getAgentBlock(rt, WF)
    expect(block!.taskStatus).toBe('completed')
    // Event-carried result text persists even with no output file to read.
    expect(block!.taskResultText).toBe('Plan written to docs/plan.md')
    expect(block!.taskUsage).toEqual({ totalTokens: 900, toolUses: 12, durationMs: 60000 })
  })
})

describe('message_start is an idempotent upsert', () => {
  it('keeps the existing message intact when a duplicate-id message_start arrives (stub must not overwrite accumulated content)', () => {
    const completed: ChatMessage = {
      id: 'msg-1',
      role: 'assistant',
      status: 'complete',
      content: [
        { type: 'text', text: 'finished reply' },
        { type: 'tool_use', toolName: 'Read', toolUseId: 'tu-1', input: '{}' },
      ],
      createdAt: '2024-01-01T00:00:00.000Z',
      providerId: 'claude',
      metadata: { durationMs: 57000, costUsd: 0.01 },
    }
    let rt = createMessageRuntime('/test', 'sess-1', { messages: [completed] })

    rt = applyMessageEventToRuntime(rt, {
      type: 'message_start',
      message: {
        id: 'msg-1',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: '2024-01-01T00:01:00.000Z',
        providerId: 'claude',
      },
    } as AgentEvent)

    const after = rt.messages.find((m) => m.id === 'msg-1')!
    expect(after.content).toEqual(completed.content)
    expect(after.status).toBe('complete')
    expect(after.metadata).toEqual({ durationMs: 57000, costUsd: 0.01 })
  })
})

describe('message_usage persistence', () => {
  it('stores per-turn Grok usage and model metadata for history backfill', () => {
    let rt = createMessageRuntime('/tmp/project', 'session-grok')
    rt = applyMessageEventToRuntime(rt, {
      type: 'message_start',
      message: {
        id: 'msg-grok',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'acp',
      },
    })
    rt = applyMessageEventToRuntime(rt, {
      type: 'message_usage',
      messageId: 'msg-grok',
      inputTokens: 800,
      outputTokens: 300,
      cacheReadTokens: 400,
      model: 'grok-4.5',
    })

    expect(rt.messages[0]?.metadata).toMatchObject({
      model: 'grok-4.5',
      usage: {
        inputTokens: 800,
        outputTokens: 300,
        cacheReadInputTokens: 400,
        cacheCreationInputTokens: 0,
      },
      // Footer history path reads consumedTokens, not streamingTokens.
      consumedTokens: { input: 800, output: 300 },
    })
  })

  it('freezes metadata.usage into consumedTokens on message_complete when missing', () => {
    let rt = createMessageRuntime('/tmp/project', 'session-grok', {
      messages: [{
        id: 'msg-1',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: new Date().toISOString(),
        providerId: 'acp',
        metadata: {
          usage: {
            inputTokens: 100,
            outputTokens: 40,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
        },
      }],
    })
    rt = applyMessageEventToRuntime(rt, {
      type: 'message_complete',
      messageId: 'msg-1',
      metadata: { durationMs: 1200 },
    })
    expect(rt.messages[0]?.metadata).toMatchObject({
      durationMs: 1200,
      usage: { inputTokens: 100, outputTokens: 40 },
      consumedTokens: { input: 100, output: 40 },
    })
  })
})

describe('turn_summary persistence', () => {
  it('attaches turn_summary onto the matching assistant message', () => {
    let rt = createMessageRuntime('/tmp/project', 'session-grok', {
      messages: [{
        id: 'msg-a',
        role: 'assistant',
        status: 'complete',
        content: [{ type: 'text', text: 'done' }],
        createdAt: new Date().toISOString(),
        providerId: 'acp',
      }],
    })
    rt = applyMessageEventToRuntime(rt, {
      type: 'turn_summary',
      summary: '  fixed the race  ',
      messageId: 'msg-a',
    })
    expect(rt.messages[0]?.metadata?.turnSummary).toBe('fixed the race')
    expect(rt.messages).toHaveLength(1)
  })

  it('falls back to last assistant when messageId is missing', () => {
    let rt = createMessageRuntime('/tmp/project', 'session-grok', {
      messages: [
        {
          id: 'msg-old',
          role: 'assistant',
          status: 'complete',
          content: [],
          createdAt: new Date().toISOString(),
          providerId: 'acp',
        },
        {
          id: 'msg-new',
          role: 'assistant',
          status: 'complete',
          content: [],
          createdAt: new Date().toISOString(),
          providerId: 'acp',
        },
      ],
    })
    rt = applyMessageEventToRuntime(rt, {
      type: 'turn_summary',
      summary: 'latest turn only',
    })
    expect(rt.messages[0]?.metadata?.turnSummary).toBeUndefined()
    expect(rt.messages[1]?.metadata?.turnSummary).toBe('latest turn only')
  })

  it('does not mint a system marker when no assistant exists', () => {
    let rt = createMessageRuntime('/tmp/project', 'session-empty')
    rt = applyMessageEventToRuntime(rt, {
      type: 'turn_summary',
      summary: 'orphan',
    })
    expect(rt.messages).toEqual([])
  })
})

describe('session_recap persistence', () => {
  it('appends a recap system marker so history restore keeps the row', () => {
    let rt = createMessageRuntime('/tmp/project', 'session-grok', {
      messages: [{
        id: 'msg-a',
        role: 'assistant',
        status: 'complete',
        content: [{ type: 'text', text: 'done' }],
        createdAt: new Date().toISOString(),
        providerId: 'acp',
      }],
    })
    rt = applyMessageEventToRuntime(rt, {
      type: 'session_recap',
      summary: '  Wired recap onto mobile restore.  ',
      auto: true,
    })
    expect(rt.messages).toHaveLength(2)
    const recap = rt.messages[1]
    expect(recap.providerId).toBe('system')
    expect(recap.id).toMatch(/^session_recap_/)
    const text = (recap.content[0] as { type: 'text'; text: string }).text
    expect(JSON.parse(text.slice('__turn_meta__:'.length))).toEqual({
      kind: 'recap',
      text: 'Wired recap onto mobile restore.',
      auto: true,
    })
  })

  it('does not mint an empty recap', () => {
    let rt = createMessageRuntime('/tmp/project', 'session-grok')
    rt = applyMessageEventToRuntime(rt, { type: 'session_recap', summary: '  ' })
    expect(rt.messages).toEqual([])
  })

  it('does not duplicate the same recap on replay', () => {
    let rt = createMessageRuntime('/tmp/project', 'session-grok')
    const event = { type: 'session_recap' as const, summary: 'Same recap', auto: true }
    rt = applyMessageEventToRuntime(rt, event)
    const first = rt.messages
    rt = applyMessageEventToRuntime(rt, event)
    expect(rt.messages).toBe(first)
    expect(rt.messages).toHaveLength(1)
  })
})

describe('message_timestamp', () => {
  it('patches createdAt when the SDK origin timestamp arrives', () => {
    let rt = createMessageRuntime('/test', 'sess-1', {
      messages: [{
        id: 'msg-1',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: '2024-01-01T00:00:00.000Z',
        providerId: 'claude',
      }],
    })
    rt = applyMessageEventToRuntime(rt, {
      type: 'message_timestamp',
      messageId: 'msg-1',
      timestamp: '2024-01-01T00:00:01.500Z',
    } as AgentEvent)
    expect(rt.messages.find((m) => m.id === 'msg-1')!.createdAt).toBe('2024-01-01T00:00:01.500Z')
  })

  it('ignores timestamps for unknown message ids', () => {
    let rt = createMessageRuntime('/test', 'sess-1', {
      messages: [{
        id: 'msg-1',
        role: 'assistant',
        status: 'streaming',
        content: [],
        createdAt: '2024-01-01T00:00:00.000Z',
        providerId: 'claude',
      }],
    })
    rt = applyMessageEventToRuntime(rt, {
      type: 'message_timestamp',
      messageId: 'msg-missing',
      timestamp: '2024-01-01T00:00:01.500Z',
    } as AgentEvent)
    expect(rt.messages.find((m) => m.id === 'msg-1')!.createdAt).toBe('2024-01-01T00:00:00.000Z')
  })
})

describe('content_delta never leaks subagent text/thinking into the main agent', () => {
  function emptyAssistant(): ChatMessage {
    return { id: 'msg-1', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' }
  }
  function delta(rt: ReturnType<typeof createMessageRuntime>, d: Record<string, unknown>) {
    return applyMessageEventToRuntime(rt, { type: 'content_delta', messageId: 'msg-1', delta: d } as AgentEvent)
  }

  it('keeps a subagent text stream attributed and out of the top-level text block when streams interleave', () => {
    let rt = createMessageRuntime('/test', 'sess-1', { messages: [emptyAssistant()] })
    // Top-level agent and a running sub-agent stream concurrently into one message.
    rt = delta(rt, { type: 'text', text: 'Top ', parentToolUseId: null })
    rt = delta(rt, { type: 'text', text: 'subagent reply', parentToolUseId: 'toolu_sub' })
    rt = delta(rt, { type: 'text', text: 'level done', parentToolUseId: null })

    const content = rt.messages.find((m) => m.id === 'msg-1')!.content
    const top = content.filter((b) => b.type === 'text' && (b as { parentToolUseId?: string | null }).parentToolUseId === null)
    const sub = content.filter((b) => b.type === 'text' && (b as { parentToolUseId?: string }).parentToolUseId === 'toolu_sub')
    expect(top).toHaveLength(1)
    expect((top[0] as { text: string }).text).toBe('Top level done')
    expect(sub).toHaveLength(1)
    expect((sub[0] as { text: string }).text).toBe('subagent reply')
  })

  it('does not fold a subagent thinking delta into the top-level agent thinking block', () => {
    let rt = createMessageRuntime('/test', 'sess-1', { messages: [emptyAssistant()] })
    rt = delta(rt, { type: 'thinking', thinking: 'Top-level reasoning', parentToolUseId: null, startedAt: 1000, endedAt: 1000 })
    rt = delta(rt, { type: 'thinking', thinking: 'Subagent reasoning', parentToolUseId: 'toolu_sub', startedAt: 1500, endedAt: 1500 })

    const content = rt.messages.find((m) => m.id === 'msg-1')!.content
    const top = content.filter((b) => b.type === 'thinking' && (b as { parentToolUseId?: string | null }).parentToolUseId === null)
    const sub = content.filter((b) => b.type === 'thinking' && (b as { parentToolUseId?: string }).parentToolUseId === 'toolu_sub')
    expect(top).toHaveLength(1)
    expect((top[0] as { thinking: string }).thinking).toBe('Top-level reasoning')
    expect(sub).toHaveLength(1)
    expect((sub[0] as { thinking: string }).thinking).toBe('Subagent reasoning')
  })
})

describe('extractResultText', () => {
  it('extracts last assistant text from JSONL', () => {
    const jsonl = [
      '{"type":"assistant","message":{"content":[{"type":"text","text":"first"}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"final answer"}]}}',
    ].join('\n')
    expect(extractResultText(jsonl)).toBe('final answer')
  })

  it('returns undefined for empty input', () => {
    expect(extractResultText('')).toBeUndefined()
  })

  it('skips non-assistant lines', () => {
    const jsonl = '{"type":"system","message":{"content":[{"type":"text","text":"ignored"}]}}'
    expect(extractResultText(jsonl)).toBeUndefined()
  })

  it('handles malformed lines gracefully', () => {
    const jsonl = 'not json\n{"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}'
    expect(extractResultText(jsonl)).toBe('ok')
  })

  it('reads Grok child chat_history tool calls and the last assistant text', () => {
    const jsonl = [
      JSON.stringify({
        type: 'assistant',
        content: 'Scanning session ops',
        tool_calls: [
          { id: 'c1', name: 'grep', arguments: JSON.stringify({ pattern: 'session', path: '/proj' }) },
          { id: 'c2', name: 'read_file', arguments: JSON.stringify({ target_file: '/proj/a.ts' }) },
          { id: 'c3', name: 'search_tool', arguments: JSON.stringify({ query: 'session' }) },
        ],
      }),
      JSON.stringify({ type: 'tool_result', tool_call_id: 'c1', content: 'hits' }),
      JSON.stringify({ type: 'assistant', content: 'Found 3 local-only gaps.' }),
    ].join('\n')
    expect(extractResultText(jsonl)).toBe('Found 3 local-only gaps.')
    expect(extractToolEntries(jsonl, '/proj')).toEqual([
      { toolName: 'Grep', description: 'session in /proj' },
      { toolName: 'Read', description: 'a.ts' },
      { toolName: 'SearchTools', description: 'session' },
    ])
  })
})

function userMsg(id: string, extra?: Partial<ChatMessage>): ChatMessage {
  return { id, role: 'user', content: [], status: 'complete', createdAt: '', providerId: 'claude', ...extra }
}
function assistantMsg(id: string): ChatMessage {
  return { id, role: 'assistant', content: [], status: 'complete', createdAt: '', providerId: 'claude' }
}

describe('checkpoint_captured', () => {
  it('anchors a steered input to its explicit user id within the original assistant turn', () => {
    const rt = makeRuntime([userMsg('u1', { checkpointId: 'original' }), assistantMsg('a1'), userMsg('u2')])
    const updated = applyMessageEventToRuntime(rt, {
      type: 'checkpoint_captured', messageId: 'a1', userMessageId: 'u2', checkpointId: 'steered', resumePointId: 'steered',
    })
    expect(updated.messages[0].checkpointId).toBe('original')
    expect(updated.messages[2].checkpointId).toBe('steered')
  })
  it('assigns checkpointId to the user message before the assistant message', () => {
    const rt = makeRuntime([userMsg('u1'), assistantMsg('a1')])
    const updated = applyMessageEventToRuntime(rt, {
      type: 'checkpoint_captured', messageId: 'a1', checkpointId: 'cp1', resumePointId: 'rp1',
    } as AgentEvent)
    expect(updated.messages[0].checkpointId).toBe('cp1')
    expect(updated.messages[0].resumePointId).toBe('rp1')
  })

  it('overwrites existing checkpointId (replay then new message)', () => {
    const rt = makeRuntime([userMsg('u1', { checkpointId: 'old' }), assistantMsg('a1')])
    const updated = applyMessageEventToRuntime(rt, {
      type: 'checkpoint_captured', messageId: 'a1', checkpointId: 'new', resumePointId: 'rp2',
    } as AgentEvent)
    expect(updated.messages[0].checkpointId).toBe('new')
    expect(updated.messages[0].resumePointId).toBe('rp2')
  })

  it('falls back to last user message when assistant message is not found', () => {
    const rt = makeRuntime([userMsg('u1'), assistantMsg('a1')])
    const updated = applyMessageEventToRuntime(rt, {
      type: 'checkpoint_captured', messageId: 'unknown', checkpointId: 'cp1', resumePointId: 'rp1',
    } as AgentEvent)
    expect(updated.messages[0].checkpointId).toBe('cp1')
  })

  it('returns runtime unchanged when there are no user messages', () => {
    const rt = makeRuntime([assistantMsg('a1')])
    const updated = applyMessageEventToRuntime(rt, {
      type: 'checkpoint_captured', messageId: 'a1', checkpointId: 'cp1', resumePointId: 'rp1',
    } as AgentEvent)
    expect(updated).toBe(rt)
  })

  it('handles multiple turns with independent checkpoints', () => {
    const rt = makeRuntime([
      userMsg('u1'), assistantMsg('a1'),
      userMsg('u2'), assistantMsg('a2'),
    ])
    let updated = applyMessageEventToRuntime(rt, {
      type: 'checkpoint_captured', messageId: 'a1', checkpointId: 'cp1', resumePointId: 'rp1',
    } as AgentEvent)
    updated = applyMessageEventToRuntime(updated, {
      type: 'checkpoint_captured', messageId: 'a2', checkpointId: 'cp2', resumePointId: 'rp2',
    } as AgentEvent)
    expect(updated.messages[0].checkpointId).toBe('cp1')
    expect(updated.messages[2].checkpointId).toBe('cp2')
  })
})

describe('buildUserMessage (agent-agnostic constructor)', () => {
  function req(overrides?: Partial<SendMessageRequest>): SendMessageRequest {
    return { content: 'hello', clientMessageId: 'u-1', ...overrides }
  }

  it('builds a single text-block content from request.content when userMessageContent is omitted', () => {
    const msg = buildUserMessage(req(), 'local')
    expect(msg.content).toEqual([{ type: 'text', text: 'hello' }])
    expect(msg.role).toBe('user')
    expect(msg.id).toBe('u-1')
  })

  it('uses request.userMessageContent verbatim when provided (preserves segments + isPaste)', () => {
    const msg = buildUserMessage(req({
      userMessageContent: [
        { type: 'text', text: 'before paste' },
        { type: 'text', text: 'pasted block', isPaste: true },
        { type: 'text', text: 'after paste' },
      ],
    }), 'local')
    expect(msg.content).toEqual([
      { type: 'text', text: 'before paste' },
      { type: 'text', text: 'pasted block', isPaste: true },
      { type: 'text', text: 'after paste' },
    ])
  })

  it('attaches contexts to the message when present and non-empty', () => {
    const msg = buildUserMessage(req({
      contexts: [{ appId: 'hello', appName: 'Hello', summary: '3 files', content: 'src/a.ts' }],
    }), 'local')
    expect(msg.contexts).toEqual([
      { appId: 'hello', appName: 'Hello', summary: '3 files', content: 'src/a.ts' },
    ])
  })

  it('attaches userSelections to the message when present and non-empty', () => {
    const msg = buildUserMessage(req({ userSelections: ['quote A', 'quote B'] }), 'local')
    expect(msg.userSelections).toEqual(['quote A', 'quote B'])
  })

  it('omits contexts / userSelections when empty arrays', () => {
    const msg = buildUserMessage(req({ contexts: [], userSelections: [] }), 'local')
    expect(msg.contexts).toBeUndefined()
    expect(msg.userSelections).toBeUndefined()
  })

  it('builds image / document blocks from request.images when userMessageContent is omitted', () => {
    const msg = buildUserMessage(req({
      images: [
        { name: 'pic.png', base64: 'data', mimeType: 'image/png' },
        { name: 'spec.pdf', base64: 'data', mimeType: 'application/pdf' },
      ],
    }), 'local')
    expect(msg.content).toEqual([
      { type: 'image', name: 'pic.png' },
      { type: 'document', name: 'spec.pdf' },
      { type: 'text', text: 'hello' },
    ])
    expect(msg.attachments).toEqual([
      { name: 'pic.png', base64: 'data', mimeType: 'image/png' },
      { name: 'spec.pdf', base64: 'data', mimeType: 'application/pdf' },
    ])
  })

  it('copies a voice-delegation stamp onto the user bubble', () => {
    const msg = buildUserMessage(req({
      content: '<realtime_delegation>\n  <input>看一下</input>\n</realtime_delegation>',
      source: 'doubao-voice',
      codexTimeline: { provenance: 'realtime-delegated', turnId: 'u-1' },
    }), 'local')
    expect(msg.metadata).toMatchObject({
      source: 'doubao-voice',
      codexTimeline: { provenance: 'realtime-delegated', turnId: 'u-1' },
    })
  })
})

describe('voice delegation stamp', () => {
  function user(id: string, timeline?: ChatMessage['metadata']): ChatMessage {
    return {
      id,
      role: 'user',
      status: 'complete',
      content: [{ type: 'text', text: id }],
      createdAt: '',
      providerId: 'local',
      ...(timeline ? { metadata: timeline } : {}),
    }
  }

  function assistant(id: string): ChatMessage {
    return {
      id,
      role: 'assistant',
      status: 'streaming',
      content: [],
      createdAt: '',
      providerId: 'acp',
    }
  }

  it('stamps the delegated user row and the assistant that follows it', () => {
    const delegated = user('voice-user', { codexTimeline: { provenance: 'realtime-delegated', turnId: 'voice-user' } })
    const appended = { type: 'user_message_appended', message: delegated, seq: 11 } as AgentEvent
    let runtime = applyMessageEventToRuntime(makeRuntime([delegated]), appended)
    expect(runtime.messages[0]?.metadata?.codexTimeline).toMatchObject({
      provenance: 'realtime-delegated',
      turnId: 'voice-user',
      localOrder: 11,
    })

    const started = { type: 'message_start', message: assistant('agent-1'), seq: 12 } as AgentEvent
    runtime = applyMessageEventToRuntime(runtime, started)
    expect(runtime.messages[1]?.metadata?.codexTimeline).toMatchObject({
      provenance: 'realtime-delegated',
      turnId: 'voice-user',
      localOrder: 12,
    })
    expect(started.type === 'message_start' ? started.message.metadata?.codexTimeline?.localOrder : null).toBe(12)
  })

  it('does not stamp an assistant that follows an ordinary typed user', () => {
    const runtime = applyMessageEventToRuntime(
      makeRuntime([user('typed')]),
      { type: 'message_start', message: assistant('agent-2'), seq: 20 } as AgentEvent,
    )
    expect(runtime.messages[1]?.metadata?.codexTimeline).toBeUndefined()
  })
})

describe('extractFirstUserTitle', () => {
  function userMessage(text: string): ChatMessage {
    return {
      id: 'u1',
      role: 'user',
      status: 'complete',
      content: [{ type: 'text', text }],
      createdAt: '',
      providerId: 'local',
    }
  }

  it('returns plain user text', () => {
    expect(extractFirstUserTitle([userMessage('write me a haiku')])).toBe('write me a haiku')
  })

  it('returns undefined when no user message', () => {
    expect(extractFirstUserTitle([])).toBeUndefined()
  })

  it('truncates long text at the shared session-title cap', () => {
    const long = 'x'.repeat(SESSION_TITLE_MAX_CHARS + 50)
    expect(extractFirstUserTitle([userMessage(long)])).toBe('x'.repeat(SESSION_TITLE_MAX_CHARS))
  })

  it('replaces miniapp tag with @AppName so title shows app name only', () => {
    const input = '<superone-miniapp><appname>Standalone Demo</appname><appid>standalone-demo</appid></superone-miniapp> increment please'
    expect(extractFirstUserTitle([userMessage(input)])).toBe('@Standalone Demo increment please')
  })

  it('strips miniapp reminder block from title', () => {
    const input = 'do the thing\n\n<superone-miniapp-reminder>\ntools available\n</superone-miniapp-reminder>'
    expect(extractFirstUserTitle([userMessage(input)])).toBe('do the thing')
  })

  it('handles miniapp tag plus reminder block together', () => {
    const input = '<superone-miniapp><appname>Notes</appname><appid>notes</appid></superone-miniapp> jot this down\n\n<superone-miniapp-reminder>\ntool info\n</superone-miniapp-reminder>'
    expect(extractFirstUserTitle([userMessage(input)])).toBe('@Notes jot this down')
  })

  it('returns undefined for message that is only tags', () => {
    const input = '<superone-miniapp-reminder>only reminder</superone-miniapp-reminder>'
    expect(extractFirstUserTitle([userMessage(input)])).toBeUndefined()
  })

  it('uses only the first user message', () => {
    const messages: ChatMessage[] = [
      userMessage('first one'),
      userMessage('second one'),
    ]
    expect(extractFirstUserTitle(messages)).toBe('first one')
  })
})

describe('resuming a completed sub-agent via SendMessage (runtime)', () => {
  const ORIG = 'tu-orig-agent'
  const SENDMSG = 'tu-sendmessage'
  const TASK = 'task-1'

  function firstRun() {
    let rt = makeRuntime([agentMessage(ORIG)])
    rt = applyMessageEventToRuntime(rt, { type: 'task_started', taskId: TASK, toolUseId: ORIG, description: 'analyze' } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, { type: 'content_delta', messageId: 'msg-1', delta: { type: 'text', text: 'first run', parentToolUseId: ORIG } } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, { type: 'task_notification', taskId: TASK, toolUseId: ORIG, taskStatus: 'completed', outputFile: '' } as AgentEvent)
    return rt
  }

  it('stores taskId on the task entry for later resume correlation', () => {
    const rt = firstRun()
    expect(rt.taskProgress[ORIG].taskId).toBe(TASK)
  })

  it('re-homes resumed sub-agent content under the Agent block, not the new message', () => {
    let rt = firstRun()
    rt = applyMessageEventToRuntime(rt, { type: 'message_start', message: { id: 'msg-2', role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' } } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, { type: 'content_delta', messageId: 'msg-2', delta: { type: 'text', text: 'main summary', parentToolUseId: null } } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, { type: 'content_delta', messageId: 'msg-2', delta: { type: 'text', text: 'RESUMED-OUTPUT', parentToolUseId: ORIG } } as AgentEvent)

    const msg1 = rt.messages.find((m) => m.id === 'msg-1')!
    const msg2 = rt.messages.find((m) => m.id === 'msg-2')!
    expect(msg1.content.some((b) => b.type === 'text' && b.text.includes('RESUMED-OUTPUT'))).toBe(true)
    expect(msg2.content.some((b) => b.type === 'text' && b.text.includes('RESUMED-OUTPUT'))).toBe(false)
  })

  it('routes the resume notification (SendMessage toolUseId) back to the original Agent block', () => {
    let rt = firstRun()
    rt = applyMessageEventToRuntime(rt, { type: 'task_progress', taskId: TASK, toolUseId: ORIG, description: 'resumed work', usage: { totalTokens: 50, toolUses: 2, durationMs: 10 } } as AgentEvent)
    rt = applyMessageEventToRuntime(rt, { type: 'task_notification', taskId: TASK, toolUseId: SENDMSG, taskStatus: 'completed', outputFile: '', usage: { totalTokens: 99, toolUses: 3, durationMs: 20 } } as AgentEvent)

    expect(rt.taskProgress[SENDMSG]).toBeUndefined()
    expect(rt.taskProgress[ORIG].totalTokens).toBe(99)
    const block = getAgentBlock(rt, ORIG)
    expect((block as { taskUsage?: { totalTokens: number } }).taskUsage?.totalTokens).toBe(99)
  })
})

describe('applyMessageEventToRuntime: content_retracted', () => {
  function plain(id: string, content: ChatMessage['content'] = []): ChatMessage {
    return { id, role: 'assistant', status: 'complete', content, createdAt: '', providerId: 'claude' }
  }

  it('evicts only the refused partial the harness retracted, keeping the turn', () => {
    const work: ChatMessage['content'] = [
      { type: 'tool_use', toolName: 'Bash', toolUseId: 'tu_1', input: '{}', status: 'complete' },
      { type: 'tool_result', toolUseId: 'tu_1', summary: 'ok' },
    ]
    const runtime = makeRuntime([plain('a1'), plain('a2', [...work, { type: 'text', text: 'I can help with' }])])
    const next = applyMessageEventToRuntime(runtime, {
      type: 'content_retracted',
      messageId: 'a2',
      blocks: [{ type: 'text', text: 'I can help with' }],
    } as AgentEvent)

    expect(next.messages.map((m) => m.id)).toEqual(['a1', 'a2'])
    expect(next.messages[1].content).toEqual(work)
  })

  it('is a no-op for blocks already gone, so a replayed eviction cannot churn state', () => {
    const runtime = makeRuntime([plain('a1')])
    const next = applyMessageEventToRuntime(runtime, {
      type: 'content_retracted',
      messageId: 'a1',
      blocks: [{ type: 'tool_use', toolUseId: 'gone' }],
    } as AgentEvent)

    expect(next).toBe(runtime)
  })
})

describe('terminal events seal in-flight tool rows before persistence', () => {
  function streamingToolMessage(): ChatMessage {
    return {
      id: 'msg-1',
      role: 'assistant',
      status: 'streaming',
      content: [
        {
          type: 'tool_use',
          toolName: 'mcp__superone__computer_snapshot',
          toolUseId: 'toolu_snap',
          input: '{}',
          status: 'streaming',
        },
      ],
      createdAt: '',
      providerId: 'claude',
    }
  }

  function sealedStatus(rt: ReturnType<typeof createMessageRuntime>): unknown {
    const block = rt.messages[0].content[0]
    return block.type === 'tool_use' ? block.status : null
  }

  // The renderer store seals on these events; the persisted copy is written from
  // this runtime, so a divergence means the row comes back shimmering on reload.
  it.each([
    ['message_interrupted', { type: 'message_interrupted', messageId: 'msg-1' }, 'interrupted'],
    ['message_error', { type: 'message_error', messageId: 'msg-1', error: 'boom' }, 'error'],
    ['message_complete', { type: 'message_complete', messageId: 'msg-1' }, 'complete'],
  ] as const)('%s seals the tool_use the SDK never resolved', (_name, event, expectedStatus) => {
    let rt = makeRuntime([streamingToolMessage()])
    rt = applyMessageEventToRuntime(rt, event as AgentEvent)
    expect(rt.messages[0].status).toBe(expectedStatus)
    expect(sealedStatus(rt)).toBe('complete')
  })
})
