import { describe, expect, it } from 'vitest'
import { messageContextSuffix, quotedSelectionsText, replyCommentsText } from './message-context-text'
import { BROWSER_ANNOTATION_CONTEXT_PREFIX } from './user-message-parts'

describe('replyCommentsText', () => {
  it('is empty without comments', () => {
    expect(replyCommentsText([])).toBe('')
  })

  it('numbers each comment under its block-quoted passage', () => {
    expect(replyCommentsText([
      { quote: 'line one\nline two', text: 'clarify' },
      { quote: 'other', text: 'drop this' },
    ])).toBe([
      '<reply_comments>',
      'The user commented on passages of this conversation:',
      '',
      '1. On this passage:',
      '> line one',
      '> line two',
      'Comment: clarify',
      '',
      '2. On this passage:',
      '> other',
      'Comment: drop this',
      '</reply_comments>',
    ].join('\n'))
  })
})

describe('quotedSelectionsText', () => {
  it('wraps one selection plainly and numbers several', () => {
    expect(quotedSelectionsText([])).toBe('')
    expect(quotedSelectionsText(['only'])).toBe('<quote>\nonly\n</quote>')
    expect(quotedSelectionsText(['a', 'b'])).toBe('<quote>\n<quote1>\na\n</quote1>\n<quote2>\nb\n</quote2>\n</quote>')
  })
})

describe('messageContextSuffix', () => {
  it('appends mini-app contexts, quotes, comments, then annotation and MCP contexts', () => {
    const suffix = messageContextSuffix({
      contexts: [
        { appId: `${BROWSER_ANNOTATION_CONTEXT_PREFIX}a1`, appName: 'Page', summary: 'tight', content: '<browser_annotation>\nComment: tight\n</browser_annotation>' },
        { appId: 'board', appName: 'Board', summary: '3 cards', content: 'Doing' },
        { appId: 'mcp:figma:1', appName: 'Figma', summary: 'Frame', content: 'Frame body' },
      ],
      userSelections: ['q'],
      replyComments: [{ quote: 'p', text: 'c' }],
    })
    expect(suffix).toBe([
      '',
      '<app-context app="Board" summary="3 cards">\nDoing\n</app-context>',
      '<quote>\nq\n</quote>',
      replyCommentsText([{ quote: 'p', text: 'c' }]),
      '<browser_annotation>\nComment: tight\n</browser_annotation>',
      'Frame body',
    ].join('\n\n'))
    expect(messageContextSuffix({})).toBe('')
  })
})
