/**
 * Claude's server-side advisor runs inside the model's response and streams
 * nothing for minutes; the desktop mapper must turn it into a tool call the
 * chat shows as running, then complete it with duration, model and tokens.
 *
 * Drives the real SDK-frame mapper into the real persistence reducer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { ADVISOR_REDACTED_RESULT } from '@superone/shared/claude-advisor'
import { ADVISOR_CALL_ID, DROPPED_ADVISOR_CALL_ID, advisorBesideClientCall, advisorCapturedTurn } from '@superone/claude/advisor-fixtures'
import type { MessageBridge } from '../agent/message-bridge'

const state = vi.hoisted(() => ({
  messages: [] as Array<Record<string, unknown>>,
  queryMock: vi.fn(),
}))

state.queryMock.mockImplementation(() => {
  const messages = [...state.messages]
  return {
    async *[Symbol.asyncIterator]() {
      for (const msg of messages) yield msg
    },
  }
})

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: state.queryMock,
  createSdkMcpServer: vi.fn(() => ({ type: 'sdk', name: 'superone', instance: {} })),
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('./claude-binary', () => ({ resolveSdkClaudeBinary: () => '/mock/claude' }))
vi.mock('../harness/resolve-runtime', () => ({
  resolveHarnessRuntime: () => '/mock/claude',
  tryResolveHarnessRuntime: () => '/mock/claude',
  HarnessNotReadyError: class HarnessNotReadyError extends Error { code = 'HARNESS_NOT_READY' as const },
  isHarnessNotReadyError: () => false,
}))
vi.mock('../agent/event-trace', () => ({ trace: vi.fn() }))
vi.mock('../mcp/superone-mcp-server', () => ({
  createSuperoneMcpServer: vi.fn(() => ({ type: 'sdk', name: 'superone', instance: {} })),
}))

import { createSessionQuery } from './claude-query'
import { applyMessageEventToRuntime, createMessageRuntime } from '../agent/message-session-runtime'

import { createSessionQuery } from './claude-query'
import { applyMessageEventToRuntime, createMessageRuntime } from '../agent/message-session-runtime'

const TURN_ID = 'msg-turn'

async function runTurnThroughRuntime(frames: Array<Record<string, unknown>>): Promise<ChatMessage> {
  state.messages = frames
  const events: AgentEvent[] = []
  const handle = createSessionQuery(
    { consumedTags: [], drainConsumedTag: () => undefined } as unknown as MessageBridge,
    { cwd: '/repo', permissionMode: 'default', canUseTool: vi.fn() },
    (event) => events.push(event),
    () => TURN_ID,
    () => Date.now() - 50,
    () => false,
  )
  await handle.iterationDone

  const turn: ChatMessage = { id: TURN_ID, role: 'assistant', status: 'streaming', content: [], createdAt: '', providerId: 'claude' }
  let runtime = createMessageRuntime('/repo', 'sess-1', { messages: [turn] })
  for (const event of events) runtime = applyMessageEventToRuntime(runtime, event)
  const persisted = runtime.messages.find((m) => m.id === TURN_ID)
  if (!persisted) throw new Error('the turn message was evicted from the transcript')
  return persisted
}

beforeEach(() => {
  state.messages = []
  state.queryMock.mockClear()
})

describe('Claude advisor run', () => {
  it('persists the advisor as a completed tool call with its duration, model and tokens', async () => {
    const frames = advisorCapturedTurn({ type: 'advisor_redacted_result', encrypted_content: 'EoUHCjYI…' })
    const turn = await runTurnThroughRuntime([...frames, { type: 'result', subtype: 'success', usage: {} }])

    const call = turn.content.find((b) => b.type === 'tool_use')
    expect(call).toMatchObject({ toolName: 'advisor', toolUseId: ADVISOR_CALL_ID, status: 'complete', elapsedSeconds: 8 })
    expect(JSON.parse((call as { input: string }).input)).toEqual({ model: 'claude-fable-5-2', inputTokens: 25078, outputTokens: 416 })
    expect(turn.content).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: ADVISOR_CALL_ID, summary: ADVISOR_REDACTED_RESULT }))
    expect(turn.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text)).toEqual(['OK'])
  })

  it('drops an advisor call the API ended its message without running', async () => {
    const retry = advisorCapturedTurn({ type: 'advisor_redacted_result', encrypted_content: 'x' })
    const turn = await runTurnThroughRuntime([...advisorBesideClientCall(), ...retry, { type: 'result', subtype: 'success', usage: {} }])

    const advisorIds = turn.content.filter((b) => b.type === 'tool_use' && b.toolName === 'advisor').map((b) => (b as { toolUseId: string }).toolUseId)
    expect(advisorIds).toEqual([ADVISOR_CALL_ID])
    expect(advisorIds).not.toContain(DROPPED_ADVISOR_CALL_ID)
  })
})
