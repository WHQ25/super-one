import { describe, expect, it } from 'vitest'
import { mapRemoteSessionRow } from './remote-session-row'

describe('mapRemoteSessionRow', () => {
  it('keeps every harness id, including cursor and deepseek', () => {
    for (const harnessId of ['claude', 'codex', 'acp-grok', 'acp-antigravity', 'opencode', 'cursor', 'dsh'] as const) {
      expect(mapRemoteSessionRow({ sessionId: harnessId, harnessId }).provider).toBe(harnessId)
    }
    expect(mapRemoteSessionRow({ sessionId: 'x', harnessId: 'pi' }).provider).toBe('claude')
  })

  it('names grok and antigravity from their acp catalog ids and keeps a session agent ahead of that default', () => {
    expect(mapRemoteSessionRow({ sessionId: 'g', harnessId: 'acp-grok' })).toMatchObject({
      provider: 'acp-grok',
      acpAgentId: 'grok-build',
    })
    expect(mapRemoteSessionRow({ sessionId: 'a', harnessId: 'acp-antigravity' })).toMatchObject({
      provider: 'acp-antigravity',
      acpAgentId: 'antigravity',
    })
    expect(mapRemoteSessionRow({ sessionId: 'g', harnessId: 'acp-grok', acpAgentId: 'custom' })).toMatchObject({
      provider: 'acp-grok',
      acpAgentId: 'custom',
    })
    expect(mapRemoteSessionRow({ sessionId: 'g', harnessId: 'acp-grok', acpAgentId: 'antigravity' }).provider).toBe('acp-grok')
    expect(mapRemoteSessionRow({ sessionId: 'g', harnessId: 'acp' })).toMatchObject({
      provider: 'acp-grok',
      acpAgentId: 'grok-build',
    })
    expect(mapRemoteSessionRow({ sessionId: 'g', harnessId: 'acp', acpAgentId: 'antigravity' }).provider).toBe('acp-antigravity')
    expect(mapRemoteSessionRow({ sessionId: 'g', harnessId: 'acp', providerId: 'acp-antigravity' }).provider).toBe('acp-antigravity')
    expect(mapRemoteSessionRow({ sessionId: 'g', harnessId: 'acp', acpAgentId: ' grok-build ' }).acpAgentId).toBe('grok-build')
  })

  it('keeps an explicit unread and treats a missing flag as read', () => {
    expect(mapRemoteSessionRow({ sessionId: 's', harnessId: 'claude', unread: true }).unread).toBe(true)
    expect(mapRemoteSessionRow({ sessionId: 's', harnessId: 'claude' })).not.toHaveProperty('unread')
  })

  it('keeps the bare provider session id, tags, spawn parent, and continuation source', () => {
    expect(mapRemoteSessionRow({
      sessionId: 's',
      harnessId: 'cursor',
      providerResume: 'thread:t-abc',
      tags: '["oauth"]',
      parentSessionId: 'parent',
      continuedFrom: 'prev-1',
    })).toMatchObject({
      provider: 'cursor',
      providerSessionId: 't-abc',
      tags: ['oauth'],
      parentSessionId: 'parent',
      continuedFrom: 'prev-1',
    })
  })
})
