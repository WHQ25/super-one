import { describe, expect, it } from 'vitest'
import type { AgentEvent, ContentBlock } from '@superone/shared/agent-types'
import { ADVISOR_REDACTED_RESULT } from '@superone/shared/claude-advisor'
import { applyContentDelta } from '@superone/shared/content-delta'
import { createClaudeAgentEventMapper } from './agent-event-mapper'
import { createAdvisorTracker, normalizeAdvisorFrame } from './advisor'
import {
  ADVISOR_CALL_ID as CALL_ID,
  advisorCapturedTurn as capturedTurn,
  advisorResult,
  advisorUse,
  assistant,
  streamEvent,
  usageWithAdvisor,
} from './advisor-fixtures'

function runTurn(frames: unknown[]) {
  const events: AgentEvent[] = []
  const mapper = createClaudeAgentEventMapper({ messageId: 'm1', emit: (event) => events.push(event) })
  for (const frame of frames) mapper.apply(frame as never)
  let content: ContentBlock[] = []
  for (const event of events) {
    if (event.type === 'content_delta') content = applyContentDelta(content, event.delta, () => 1_000)
  }
  return { events, content }
}

describe('Claude advisor runs', () => {
  it('opens a running advisor call as soon as the stream announces it', () => {
    const { content } = runTurn(capturedTurn({ type: 'advisor_redacted_result', encrypted_content: 'EoUHCjYI…' }).slice(0, 4))
    expect(content).toEqual([expect.objectContaining({ type: 'tool_use', toolName: 'advisor', toolUseId: CALL_ID, status: 'streaming' })])
  })

  it('completes a redacted run with its duration, model and tokens', () => {
    const { content, events } = runTurn(capturedTurn({ type: 'advisor_redacted_result', encrypted_content: 'EoUHCjYI…' }))
    const call = content.find((block) => block.type === 'tool_use')
    expect(call).toMatchObject({ toolName: 'advisor', status: 'complete', elapsedSeconds: 8 })
    expect(JSON.parse((call as { input: string }).input)).toEqual({ model: 'claude-fable-5-2', inputTokens: 25078, outputTokens: 416 })
    expect(content).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: CALL_ID, summary: ADVISOR_REDACTED_RESULT }))
    expect(content.filter((block) => block.type === 'text')).toEqual([expect.objectContaining({ text: 'OK' })])
    expect(events.some((event) => event.type === 'content_retracted')).toBe(false)
  })

  it('keeps a plaintext result and flags an advisor error with its code', () => {
    const plain = runTurn(capturedTurn({ type: 'advisor_result', text: 'Check the ledger.', stop_reason: 'end_turn' })).content
    expect(plain).toContainEqual(expect.objectContaining({ type: 'tool_result', summary: 'Check the ledger.' }))
    const failed = runTurn(capturedTurn({ type: 'advisor_tool_result_error', error_code: 'overloaded' })).content
    expect(failed).toContainEqual(expect.objectContaining({ type: 'tool_result', summary: 'overloaded', isError: true }))
  })

  it('pairs usage from a transcript frame with the calls of that message, once', () => {
    const tracker = createAdvisorTracker()
    tracker.observe(assistant([advisorUse], '2026-11-30T00:40:48.740Z'))
    const frame = assistant([advisorResult({ type: 'advisor_redacted_result', encrypted_content: 'x' })], '2026-11-30T00:43:09.696Z', {})
    ;(frame.message as Record<string, unknown>).usage = usageWithAdvisor
    const updates = tracker.observe(frame)
    expect(updates.at(-1)).toEqual({
      toolUseId: CALL_ID,
      parentToolUseId: null,
      elapsedSeconds: 141,
      input: { model: 'claude-fable-5-2', inputTokens: 25078, outputTokens: 416 },
    })
    expect(tracker.observe(streamEvent({ type: 'message_delta', usage: usageWithAdvisor }))).toEqual([])
  })

  it('opens a subagent\'s advisor call as running from its assistant frame alone', () => {
    const inSubagent = (frame: ReturnType<typeof assistant>) => ({ ...frame, parent_tool_use_id: 'agent_1' })
    const opened = runTurn([inSubagent(assistant([advisorUse], '2026-12-01T00:00:00.000Z'))]).content
    expect(opened).toEqual([expect.objectContaining({ toolName: 'advisor', status: 'streaming', parentToolUseId: 'agent_1' })])
    const done = runTurn([
      inSubagent(assistant([advisorUse], '2026-12-01T00:00:00.000Z')),
      inSubagent(assistant([advisorResult({ type: 'advisor_redacted_result', encrypted_content: 'x' })], '2026-12-01T00:00:30.000Z')),
    ]).content
    expect(done.find((block) => block.type === 'tool_use')).toMatchObject({ status: 'complete', elapsedSeconds: 30 })
  })

  it('pairs advisor usage only with the calls that did not fail', () => {
    const tracker = createAdvisorTracker()
    const failedUse = { ...advisorUse, id: 'srvtoolu_failed' }
    tracker.observe(assistant([failedUse], '2026-12-01T00:00:00.000Z'))
    tracker.observe(assistant([{ type: 'advisor_tool_result', tool_use_id: 'srvtoolu_failed', content: { type: 'advisor_tool_result_error', error_code: 'max_uses_exceeded' } }], '2026-12-01T00:00:01.000Z'))
    tracker.observe(assistant([advisorUse], '2026-12-01T00:00:02.000Z'))
    const updates = tracker.observe(streamEvent({ type: 'message_delta', usage: usageWithAdvisor }))
    expect(updates).toEqual([expect.objectContaining({ toolUseId: CALL_ID, input: { model: 'claude-fable-5-2', inputTokens: 25078, outputTokens: 416 } })])
  })

  it('leaves frames without advisor blocks untouched', () => {
    const frame = assistant([{ type: 'text', text: 'hi' }], '2026-12-01T00:00:00.000Z')
    expect(normalizeAdvisorFrame(frame)).toBe(frame)
  })
})
