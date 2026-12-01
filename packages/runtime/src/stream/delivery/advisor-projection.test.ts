import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { ADVISOR_REDACTED_RESULT } from '@superone/shared/claude-advisor'
import { projectProgressiveEvent, projectProgressiveMessage } from './projection'
import { stripMessagesForRemote } from './remote-content'

const input = JSON.stringify({ model: 'claude-fable-5-2', inputTokens: 99590, outputTokens: 13113 })
const message: ChatMessage = { id: 'm', role: 'assistant', status: 'complete', createdAt: '', providerId: 'claude', content: [
  { type: 'tool_use', toolName: 'advisor', toolUseId: 'srvtoolu_1', input, status: 'complete', startedAt: 1_000, elapsedSeconds: 141, parentToolUseId: null },
  { type: 'tool_result', toolUseId: 'srvtoolu_1', summary: ADVISOR_REDACTED_RESULT, parentToolUseId: null },
] }

describe('a Claude advisor run sent to a remote client', () => {
  it.each([
    ['summary', (messages: ChatMessage[]) => messages.map(projectProgressiveMessage)],
    ['full', stripMessagesForRemote],
  ])('keeps what the card draws in the %s projection', (_, project) => {
    const [call, result] = project([message])[0]!.content
    expect(call).toMatchObject({ toolName: 'advisor', input, status: 'complete', startedAt: 1_000, elapsedSeconds: 141 })
    expect(call && 'remoteDetail' in call && call.remoteDetail).toBeFalsy()
    expect(result).toMatchObject({ type: 'tool_result', summary: ADVISOR_REDACTED_RESULT })
  })

  it.each([
    ['summary', (messages: ChatMessage[]) => messages.map(projectProgressiveMessage)],
    ['full', stripMessagesForRemote],
  ])('keeps readable advice whole in the %s projection', (_, project) => {
    const advice = 'Check the ledger before you commit. '.repeat(20)
    const withAdvice: ChatMessage = { ...message, content: [message.content[0]!, { type: 'tool_result', toolUseId: 'srvtoolu_1', summary: advice, parentToolUseId: null }] }
    expect(project([withAdvice])[0]!.content[1]).toMatchObject({ summary: advice })
  })

  it('keeps the live result marker', () => {
    const event = projectProgressiveEvent({ type: 'content_delta', messageId: 'm', delta: message.content[1]! }, [message])
    expect(event).toMatchObject({ delta: { type: 'tool_result', summary: ADVISOR_REDACTED_RESULT } })
  })
})
