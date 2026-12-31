import { describe, expect, it } from 'vitest'
import { quotesForSend } from './composer-quotes'
import { composerDraftKey, SessionComposerDrafts } from './composer-session-drafts'

const fileDraft = (text: string) => ({
  text,
  document: [{ text }] as const,
  insertions: [],
  attachments: [],
})

describe('per-session composer drafts', () => {
  it('isolates colliding IDs and paths on environments reached through one pairing', () => {
    const drafts = new SessionComposerDrafts()
    const local = composerDraftKey('desk', '/proj', 'same')
    const node = composerDraftKey('desk', '/proj', 'same', 'node')
    drafts.stash(local, fileDraft('desktop draft'))
    drafts.stash(node, fileDraft('node draft'))
    expect(drafts.load(local).text).toBe('desktop draft')
    expect(drafts.load(node).text).toBe('node draft')
    expect(composerDraftKey('desk', '/proj', 'same', 'another')).not.toBe(node)
  })
  it('keeps drafts isolated by session and restores the empty composer when none is stored', () => {
    const drafts = new SessionComposerDrafts()
    const sessionA = composerDraftKey('desk', '/proj', 'a')
    const sessionB = composerDraftKey('desk', '/proj', 'b')
    drafts.stash(sessionA, fileDraft('typed in A'))
    drafts.stash(sessionB, fileDraft('typed in B'))

    expect(drafts.load(sessionA).text).toBe('typed in A')
    expect(drafts.load(sessionB).text).toBe('typed in B')
    expect(drafts.load(composerDraftKey('desk', '/proj', 'c')).text).toBe('')
  })

  it('does not leak a landing draft into an existing session key', () => {
    const drafts = new SessionComposerDrafts()
    const landing = composerDraftKey('desk', '/proj', null)
    const live = composerDraftKey('desk', '/proj', 'live')
    drafts.stash(landing, fileDraft('new session idea'))

    expect(landing).not.toBe(live)
    expect(drafts.load(live).text).toBe('')
    expect(drafts.load(landing).text).toBe('new session idea')
  })

  it('drops an emptied draft so a later visit does not resurrect it', () => {
    const drafts = new SessionComposerDrafts()
    const key = composerDraftKey('desk', '/proj', 'a')
    drafts.stash(key, fileDraft('keep me'))
    drafts.stash(key, fileDraft(''))

    expect(drafts.load(key).text).toBe('')
  })

  it('parks attachments with the session they were attached to', () => {
    const drafts = new SessionComposerDrafts()
    const sessionA = composerDraftKey('desk', '/proj', 'a')
    const sessionB = composerDraftKey('desk', '/proj', 'b')
    const image = { name: 'shot.png', mimeType: 'image/png', base64: 'aaa' }
    drafts.stash(sessionA, { ...fileDraft('see attached'), attachments: [image] })

    expect(drafts.load(sessionA).attachments).toEqual([image])
    expect(drafts.load(sessionB).attachments).toEqual([])
  })

  it('preserves paired quote identity across switch-away and switch-back for identical excerpts from different entries', () => {
    const drafts = new SessionComposerDrafts()
    const keyA = composerDraftKey('desk', '/bots/bot-1', 'bot-home:bot-1')
    const keyB = composerDraftKey('desk', '/bots/bot-2', 'bot-home:bot-2')
    drafts.stash(keyA, {
      ...fileDraft('use option 2'),
      quotes: {
        userSelections: ['Option 2: Switch to tokens'],
        selectionEntries: [{ text: 'Option 2: Switch to tokens', entryId: 'entry-from-a' }],
        replyToEntryId: 'entry-from-a',
        quoteText: 'Option 2: Switch to tokens',
        replyComments: [],
      },
    })
    drafts.stash(keyB, {
      ...fileDraft('also option 2'),
      quotes: {
        userSelections: ['Unlinked note', 'Option 2: Switch to tokens'],
        selectionEntries: [
          { text: 'Unlinked note' },
          { text: 'Option 2: Switch to tokens', entryId: 'entry-from-b' },
        ],
        replyToEntryId: 'entry-from-b',
        quoteText: 'Option 2: Switch to tokens',
        replyComments: [],
      },
    })

    const restoredA = drafts.load(keyA)
    const restoredB = drafts.load(keyB)
    expect(quotesForSend(restoredA.quotes!)).toMatchObject({
      replyToEntryId: 'entry-from-a',
      quoteText: 'Option 2: Switch to tokens',
    })
    expect(quotesForSend(restoredB.quotes!)).toMatchObject({
      replyToEntryId: 'entry-from-b',
      quoteText: 'Option 2: Switch to tokens',
    })
  })
})
