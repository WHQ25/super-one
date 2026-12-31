import { describe, expect, it } from 'vitest'
import { messageContextSuffix } from '@superone/shared/message-context-text'
import { EMPTY_COMPOSER_QUOTES, hasComposerQuotes, quotesForSend, quotesFromMessage, type ComposerQuotes } from './composer-quotes'
import { SessionComposerDrafts, EMPTY_SESSION_COMPOSER } from './composer-session-drafts'
import { localUserMessage } from './runtime-user-message'

const quotes: ComposerQuotes = {
  userSelections: ['`retry()` runs twice'],
  replyComments: [{ id: 'c1', messageId: 'a1', anchorText: 'token refresh', quote: 'token refresh', text: 'Why here?' }],
}

describe('composer quotes', () => {
  it('sends only the quote and text of a comment, as the desktop does', () => {
    const fields = quotesForSend(quotes)
    expect(fields).toEqual({ userSelections: ['`retry()` runs twice'], replyComments: [{ quote: 'token refresh', text: 'Why here?' }] })
    expect(messageContextSuffix(fields)).toContain('<quote>\n`retry()` runs twice\n</quote>')
    expect(messageContextSuffix(fields)).toContain('Comment: Why here?')
    expect(quotesForSend(EMPTY_COMPOSER_QUOTES)).toEqual({})
  })

  it('paints the sent quotes on the optimistic bubble', () => {
    const message = localUserMessage('u1', 'look', undefined, undefined, quotesForSend(quotes))
    expect(message.userSelections).toEqual(quotes.userSelections)
    expect(message.replyComments).toEqual([{ quote: 'token refresh', text: 'Why here?' }])
  })

  it('brings a message back as chips that paint nothing', () => {
    const restored = quotesFromMessage({ userSelections: ['a'], replyComments: [{ quote: 'q', text: 't' }] })
    expect(restored.userSelections).toEqual(['a'])
    expect(restored.replyComments).toEqual([expect.objectContaining({ messageId: null, anchorText: '', quote: 'q', text: 't' })])
    expect(quotesFromMessage({})).toEqual(EMPTY_COMPOSER_QUOTES)
  })

  it('keeps a session draft that holds only quotes', () => {
    const drafts = new SessionComposerDrafts()
    drafts.stash('s', { ...EMPTY_SESSION_COMPOSER, quotes })
    expect(drafts.load('s').quotes).toEqual(quotes)
    expect(hasComposerQuotes(drafts.load('s').quotes!)).toBe(true)
    drafts.stash('s', { ...EMPTY_SESSION_COMPOSER, quotes: EMPTY_COMPOSER_QUOTES })
    expect(drafts.load('s').quotes).toBeUndefined()
  })

  it('pairs excerpt and replyToEntryId from the same entry for identical text across sessions and preserves pairing on failed resend', () => {
    const fromA: ComposerQuotes = {
      userSelections: ['Option 2: Switch to tokens'],
      selectionEntries: [{ text: 'Option 2: Switch to tokens', entryId: 'entry-from-a' }],
      replyToEntryId: 'entry-from-a',
      quoteText: 'Option 2: Switch to tokens',
      replyComments: [],
    }
    const fromBWithFirstUnlinked: ComposerQuotes = {
      userSelections: ['Unlinked file excerpt', 'Option 2: Switch to tokens'],
      selectionEntries: [
        { text: 'Unlinked file excerpt' },
        { text: 'Option 2: Switch to tokens', entryId: 'entry-from-b' },
      ],
      replyComments: [],
    }
    const sendA = quotesForSend(fromA)
    const sendB = quotesForSend(fromBWithFirstUnlinked)
    expect(sendA.replyToEntryId).toBe('entry-from-a')
    expect(sendA.quoteText).toBe('Option 2: Switch to tokens')
    expect(sendB.replyToEntryId).toBe('entry-from-b')
    expect(sendB.quoteText).toBe('Option 2: Switch to tokens')

    const restoredB = quotesFromMessage(sendB)
    expect(quotesForSend(restoredB)).toMatchObject({
      replyToEntryId: 'entry-from-b',
      quoteText: 'Option 2: Switch to tokens',
    })
  })
})
