import { describe, expect, it } from 'vitest'
import { messageContextSuffix, parseMessageContextText, quotedSelectionsText, replyCommentsText } from './message-context-text'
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
  it('appends mini-app contexts, quotes, comments, then annotation, MCP and image edit contexts', () => {
    const suffix = messageContextSuffix({
      contexts: [
        { appId: `${BROWSER_ANNOTATION_CONTEXT_PREFIX}a1`, appName: 'Page', summary: 'tight', content: '<browser_annotation>\nComment: tight\n</browser_annotation>' },
        { appId: 'board', appName: 'Board', summary: '3 cards', content: 'Doing' },
        { appId: 'mcp:figma:1', appName: 'Figma', summary: 'Frame', content: 'Frame body' },
        { appId: 'image-edit:move:e1:0', appName: 'street.jpg', summary: 'Move Buildings', content: '<image_edit>\nEdit "street.jpg"\n\nTarget 1\n</image_edit>' },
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
      '<image_edit>\nEdit "street.jpg"\n\nTarget 1\n</image_edit>',
    ].join('\n\n'))
    expect(messageContextSuffix({})).toBe('')
  })
})

describe('parseMessageContextText', () => {
  const roomPayload = (text: string, userSelections: string[], replyComments: { quote: string; text: string }[]) => {
    const suffix = messageContextSuffix({ userSelections, replyComments })
    return text ? `${text}${suffix}` : suffix.trimStart()
  }

  it.each([
    ['words with one quote', 'look at this', ['a quoted line'], []],
    ['quotes only, several', '', ['first\n\nwith a blank line', 'contains </quote> inside', 'third'], []],
    ['a comment only, multi-line', '', [], [{ quote: 'use a Range', text: 'why not marks?\n\nand a second paragraph' }]],
    ['a file-prefixed quote and comments', 'please fix', ['src/app.ts:L1-L2\nconst a = 1\nconst b = 2'], [
      { quote: 'src/a.ts:L2:D\n-old\n+new', text: 'diff note' },
      { quote: '  indented\n> already quoted\n', text: 'keep spacing' },
    ]],
    ['a lone selection that starts like a numbered one', '', ['<quote1>\nnot numbered'], []],
  ])('reads back %s', (_name, text, userSelections, replyComments) => {
    expect(parseMessageContextText(roomPayload(text, userSelections, replyComments))).toEqual({ text, userSelections, replyComments })
  })

  it('leaves text without a trailing block, or with a malformed one, as written', () => {
    expect(parseMessageContextText('just words')).toBeNull()
    expect(parseMessageContextText('see <quote>\ninline\n</quote> here')).toBeNull()
    const misnumbered = replyCommentsText([{ quote: 'p', text: 'c' }]).replace('1. On this passage', '2. On this passage')
    expect(parseMessageContextText(misnumbered)).toBeNull()
  })
})
