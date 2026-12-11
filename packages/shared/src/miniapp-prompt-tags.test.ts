import { describe, expect, it } from 'vitest'
import { formatSessionMentionLine } from './miniapp-prompt-tags'

describe('formatSessionMentionLine', () => {
  it('tells the agent which machine to read a mentioned session on', () => {
    expect(formatSessionMentionLine({ value: 's-1', displayName: 'Leak', environmentId: 'env-mbp', upToMessageId: 'm-2' }))
      .toBe('- "Leak" (sessionId: s-1, environmentId: env-mbp — pass it to session_read and session_collab_request, upToMessageId: m-2 — do not read past this message)')
    expect(formatSessionMentionLine({ value: 's-1' })).toBe('- "s-1" (sessionId: s-1)')
  })
})
