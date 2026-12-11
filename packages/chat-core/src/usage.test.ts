import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { applyEventToSession } from './reducer'
import { createDefaultChatCoreSession } from './defaults'

const streaming = (): ChatMessage => ({
  id: 'a1', role: 'assistant', status: 'streaming', content: [], createdAt: '2026-12-11T00:00:00.000Z', providerId: 'acp',
})

describe('message_usage', () => {
  it('keeps the turn usage and model on the message, as the desktop persists them', () => {
    const session = { ...createDefaultChatCoreSession(), messages: [streaming()] }
    Object.assign(session, applyEventToSession(session, {
      type: 'message_usage', messageId: 'a1', inputTokens: 800, outputTokens: 300, cacheReadTokens: 400, model: 'grok-4.5',
    }))
    expect(session.messages[0]?.metadata).toEqual({
      model: 'grok-4.5',
      usage: { inputTokens: 800, outputTokens: 300, cacheReadInputTokens: 400, cacheCreationInputTokens: 0 },
      consumedTokens: { input: 800, output: 300 },
    })

    // Completion keeps it alongside its own metadata.
    Object.assign(session, applyEventToSession(session, { type: 'message_complete', messageId: 'a1', metadata: { durationMs: 5 } }))
    expect(session.messages[0]?.metadata).toMatchObject({
      model: 'grok-4.5', durationMs: 5, usage: { cacheReadInputTokens: 400 },
    })
  })

  it('leaves the message alone for a context-only update', () => {
    const session = { ...createDefaultChatCoreSession(), messages: [streaming()] }
    const patch = applyEventToSession(session, { type: 'message_usage', messageId: 'a1', inputTokens: 0, outputTokens: 0, contextTokens: 9000 })
    expect(patch.messages?.[0]?.metadata).toBeUndefined()
    expect(patch.contextTokens).toBe(9000)
  })
})
