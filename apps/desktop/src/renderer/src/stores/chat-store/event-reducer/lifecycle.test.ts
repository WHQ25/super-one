/** @vitest-environment jsdom */

import { describe, it, expect, vi } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'

vi.mock('@/stores/app', () => ({ useAppStore: { getState: () => ({ sandboxCapability: null }) } }))
vi.mock('@/stores/activity-view-state', () => ({ useActivityViewStateStore: { getState: () => ({}) } }))
vi.stubGlobal('window', {
  agent: new Proxy({}, { get: () => () => Promise.resolve(undefined) }),
  app: { trace: vi.fn(), getAppSettings: vi.fn().mockResolvedValue({ agentPreference: {} }) },
})

await import('../index')
const { createDefaultPerSessionState } = await import('../defaults')
const { applyEventToSession, reduceLifecycle } = await import('@superone/chat-core')

function msg(id: string, role: 'user' | 'assistant', status: ChatMessage['status'] = 'complete'): ChatMessage {
  return { id, role, status, content: [], createdAt: '', providerId: 'acp-grok' }
}

describe('reduceLifecycle: status_change with leftover queued messages', () => {
  it('does not splice queued messages before the last assistant on idle', () => {
    const session = createDefaultPerSessionState()
    session.status = 'streaming'
    session.messages = [msg('user-1', 'user'), msg('asst-1', 'assistant')]
    session.queuedMessages = [msg('user-2', 'user')]

    const patch = reduceLifecycle(session, { type: 'status_change', status: 'idle' } as never)

    expect(patch.status).toBe('idle')
    expect(patch.queuedMessages).toBeUndefined()
    expect(patch.messages).toBeUndefined()
  })

  it('does not splice queued messages before the last assistant on error', () => {
    const session = createDefaultPerSessionState()
    session.status = 'streaming'
    session.messages = [msg('user-1', 'user'), msg('asst-1', 'assistant')]
    session.queuedMessages = [msg('user-2', 'user')]

    const patch = reduceLifecycle(session, { type: 'status_change', status: 'error' } as never)

    expect(patch.status).toBe('error')
    expect(patch.queuedMessages).toBeUndefined()
    expect(patch.messages).toBeUndefined()
  })
})

describe('reduceLifecycle: Grok queued-turn handoff', () => {
  it('keeps the queued user after the completed assistant once consume lands', () => {
    const session = createDefaultPerSessionState()
    session.status = 'streaming'
    session.messages = [msg('user-1', 'user'), msg('asst-1', 'assistant')]
    session.queuedMessages = [msg('user-2', 'user')]

    const afterIdle = { ...session, ...reduceLifecycle(session, { type: 'status_change', status: 'idle' } as never) }
    const afterConsume = {
      ...afterIdle,
      ...reduceLifecycle(afterIdle, { type: 'queued_message_consumed', clientMessageId: 'user-2' } as never),
    }
    const afterStart = {
      ...afterConsume,
      ...reduceLifecycle(afterConsume, {
        type: 'message_start',
        message: msg('asst-2', 'assistant', 'streaming'),
      } as never),
    }

    expect(afterStart.messages.map((m) => m.id)).toEqual(['user-1', 'asst-1', 'user-2', 'asst-2'])
    expect(afterStart.queuedMessages).toEqual([])
  })
})

/**
 * `command_lifecycle` is an undeclared SDK wire message, so its terminal state may
 * silently stop arriving. Clearing on the turn ending too means a dropped
 * completed/cancelled can never strand a permanent "running /x" indicator.
 */
describe('reduceLifecycle: running slash command is cleared when the turn ends', () => {
  it('clears the running marker once the turn goes idle', () => {
    const session = createDefaultPerSessionState()
    session.runningSlashCommand = { command: 'code-review', startedAt: 1 }

    expect(reduceLifecycle(session, { type: 'status_change', status: 'idle' } as never)
      .runningSlashCommand).toBeNull()
  })

  it('clears the running marker when the turn errors out', () => {
    const session = createDefaultPerSessionState()
    session.runningSlashCommand = { command: 'code-review', startedAt: 1 }

    expect(reduceLifecycle(session, { type: 'status_change', status: 'error' } as never)
      .runningSlashCommand).toBeNull()
  })

  it('leaves the marker alone while the turn is still streaming', () => {
    const session = createDefaultPerSessionState()
    session.runningSlashCommand = { command: 'code-review', startedAt: 1 }

    expect(reduceLifecycle(session, { type: 'status_change', status: 'streaming' } as never)
      .runningSlashCommand).toBeUndefined()
  })
})

describe('reduceLifecycle: message_interrupted seals in-flight tools', () => {
  it('completes a streaming wait_for so the row cannot keep shimmering', () => {
    const session = createDefaultPerSessionState()
    session.messages = [{
      ...msg('a1', 'assistant', 'streaming'),
      content: [
        {
          type: 'tool_use',
          toolUseId: 'wait-1',
          toolName: 'mcp__superone__computer_wait_for',
          input: JSON.stringify({ description: '等待 Grok 生成 Android 测试汇总' }),
          status: 'streaming',
        },
        {
          type: 'tool_use',
          toolUseId: 'read-1',
          toolName: 'Read',
          input: JSON.stringify({ file_path: '/tmp/a.ts' }),
          status: 'complete',
        },
      ],
    }]

    const patch = reduceLifecycle(session, {
      type: 'message_interrupted',
      messageId: 'a1',
    } as never)

    const assistant = patch.messages?.[0]
    expect(assistant?.status).toBe('interrupted')
    const wait = assistant?.content.find((b) => b.type === 'tool_use' && b.toolUseId === 'wait-1')
    const read = assistant?.content.find((b) => b.type === 'tool_use' && b.toolUseId === 'read-1')
    expect(wait).toMatchObject({ type: 'tool_use', status: 'complete' })
    expect(read).toMatchObject({ type: 'tool_use', status: 'complete' })
    expect(read).toBe(session.messages[0].content[1])
  })
})

describe('reduceLifecycle: content_retracted', () => {
  it('evicts only the refused partial, keeping the turn\'s earlier work', () => {
    const session = createDefaultPerSessionState()
    const turn = msg('a1', 'assistant')
    turn.content = [
      { type: 'tool_use', toolName: 'Bash', toolUseId: 'tu_1', input: '{}', status: 'complete' },
      { type: 'tool_result', toolUseId: 'tu_1', summary: 'ok' },
      { type: 'text', text: 'I can help with' },
    ]
    session.messages = [msg('u1', 'user'), turn]

    const patch = reduceLifecycle(session, {
      type: 'content_retracted',
      messageId: 'a1',
      blocks: [{ type: 'text', text: 'I can help with' }],
    } as never)

    expect(patch.messages?.map((m) => m.id)).toEqual(['u1', 'a1'])
    expect(patch.messages?.[1].content).toEqual(turn.content.slice(0, 2))
  })

  it('is a no-op for blocks already gone, so a replayed eviction cannot churn state', () => {
    const session = createDefaultPerSessionState()
    session.messages = [msg('a1', 'assistant')]

    expect(reduceLifecycle(session, {
      type: 'content_retracted',
      messageId: 'a1',
      blocks: [{ type: 'tool_use', toolUseId: 'gone' }],
    } as never)).toEqual({})
  })
})

describe('composerBorderTurn lifecycle', () => {
  it.each(['ultracode', 'codex-ultra', 'codex-persistent'] as const)('keeps %s while streaming and clears when idle', (mode) => {
    const session = createDefaultPerSessionState()
    session.status = 'streaming'
    session.composerBorderTurn = mode

    expect(reduceLifecycle(session, { type: 'status_change', status: 'streaming' }).composerBorderTurn).toBeUndefined()
    expect(reduceLifecycle(session, { type: 'status_change', status: 'idle' })).toMatchObject({
      status: 'idle',
      composerBorderTurn: null,
    })
  })

  it('preserves a newly armed border reminder for the next turn when the running turn ends', () => {
    const session = createDefaultPerSessionState()
    session.status = 'streaming'
    session.composerBorderTurn = 'codex-ultra'
    session.composerBorderArmed = 'codex-persistent'

    const ended = reduceLifecycle(session, { type: 'status_change', status: 'idle' })
    expect(ended).toMatchObject({ status: 'idle', composerBorderTurn: null })
    expect(ended.composerBorderArmed).toBeUndefined()
  })

  it('clears an optimistic composerBorderTurn when a non-streaming error or interrupt lands', () => {
    const session = createDefaultPerSessionState()
    session.composerBorderTurn = 'codex-persistent'
    session.messages = [msg('a1', 'assistant')]

    expect(reduceLifecycle(session, { type: 'message_error', messageId: 'a1', error: 'boom' })).toMatchObject({
      awaitingAssistantReply: false,
      composerBorderTurn: null,
    })
    expect(reduceLifecycle(session, { type: 'message_interrupted', messageId: 'a1' })).toMatchObject({
      awaitingAssistantReply: false,
      composerBorderTurn: null,
    })
  })
})

describe('agent_sleep reducer', () => {
  it('tracks agent_sleep and clears it on idle or compact_boundary', () => {
    const base = createDefaultPerSessionState()
    const sleeping = { ...base, ...applyEventToSession(base, { type: 'agent_sleep', sleeping: true }) }
    expect(sleeping.isSleeping).toBe(true)

    expect(applyEventToSession(sleeping, { type: 'status_change', status: 'idle' }).isSleeping).toBe(false)
    expect(applyEventToSession(sleeping, { type: 'compact_boundary', messageId: 'c1', trigger: 'auto', preTokens: 100 }).isSleeping).toBe(false)
  })
})
