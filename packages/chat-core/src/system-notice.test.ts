import { describe, expect, it } from 'vitest'
import { createDefaultChatCoreSession } from './defaults'
import { applyEventToSession } from './reducer'

describe('process notices', () => {
  it('appends the notice without restarting the last-event activity clock', () => {
    const session = { ...createDefaultChatCoreSession(), lastEventAt: 0 }
    const patch = applyEventToSession(session, { type: 'user_message_appended', message: {
      id: 'notice', role: 'assistant', providerId: 'system', content: [], status: 'complete', createdAt: '',
      metadata: { systemNotice: { source: 'Claude Code', level: 'warning' } },
    } })
    expect(patch.messages).toHaveLength(1)
    expect({ ...session, ...patch }.lastEventAt).toBe(0)
  })

  it('updates an existing botNotice row in place when user_message_appended repeats its id', () => {
    const initial = {
      id: 'voice-notice-1',
      role: 'assistant' as const,
      providerId: 'system',
      content: [{ type: 'text' as const, text: 'Voice Call' }],
      status: 'complete' as const,
      createdAt: '2026-01-01T00:00:00Z',
      metadata: {
        botNotice: {
          kind: 'voice' as const,
          botId: 'b1',
          voiceSessionId: 'vs-1',
          status: 'active' as const,
          startedAt: '2026-01-01T00:00:00Z',
        },
      },
    }
    const session = { ...createDefaultChatCoreSession(), messages: [initial] }
    const updated = {
      ...initial,
      content: [{ type: 'text' as const, text: 'Voice Call: Checked build' }],
      metadata: {
        botNotice: {
          kind: 'voice' as const,
          botId: 'b1',
          voiceSessionId: 'vs-1',
          status: 'completed' as const,
          startedAt: '2026-01-01T00:00:00Z',
          endedAt: '2026-01-01T00:01:05Z',
          durationMs: 65_000,
          summary: 'Checked build',
          turns: 2,
        },
      },
    }
    const patch = applyEventToSession(session, { type: 'user_message_appended', message: updated })
    expect(patch.messages).toHaveLength(1)
    expect(patch.messages?.[0]).toMatchObject({
      id: 'voice-notice-1',
      content: [{ type: 'text', text: 'Voice Call: Checked build' }],
      metadata: {
        botNotice: {
          kind: 'voice',
          status: 'completed',
          durationMs: 65_000,
          summary: 'Checked build',
          turns: 2,
        },
      },
    })
  })
})
