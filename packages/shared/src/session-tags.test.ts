import { describe, expect, it } from 'vitest'
import {
  applySessionTagOp,
  isSessionRefTag,
  normalizeSessionTag,
  normalizeSessionTagList,
  parseSessionRefTag,
  parseSessionTagKind,
  parseSessionTagMatch,
  parseSessionTagOp,
  parseTagsJson,
  sessionTagsMatchClause,
} from './session-tags'

describe('normalizeSessionTag', () => {
  it('lowercases, trims, and collapses whitespace to hyphens', () => {
    expect(normalizeSessionTag('  OAuth Refresh  ')).toBe('oauth-refresh')
  })

  it('accepts CJK', () => {
    expect(normalizeSessionTag('认证')).toBe('认证')
  })

  it('rejects empty, too long, and punctuation', () => {
    expect(normalizeSessionTag('')).toBeNull()
    expect(normalizeSessionTag('   ')).toBeNull()
    expect(normalizeSessionTag('a'.repeat(33))).toBeNull()
    expect(normalizeSessionTag('foo_bar')).toBeNull()
    expect(normalizeSessionTag('foo/bar')).toBeNull()
  })
})

describe('normalizeSessionTagList', () => {
  it('de-dupes after normalize and preserves first-seen order', () => {
    expect(normalizeSessionTagList(['OAuth', 'auth', 'oauth'])).toEqual({
      tags: ['oauth', 'auth'],
    })
  })

  it('rejects more than 8 label tags', () => {
    const raw = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
    expect(normalizeSessionTagList(raw)).toMatchObject({ error: expect.stringMatching(/at most 8 label/) })
  })

  it('does not count issue-N / pr-N refs toward the label cap', () => {
    const raw = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'issue-1', 'pr-2', 'pr-3']
    expect(normalizeSessionTagList(raw)).toEqual({ tags: raw })
  })
})

describe('parseSessionTagOp', () => {
  it('requires exactly one of add/remove/set', () => {
    expect(parseSessionTagOp({})).toMatchObject({ error: expect.stringMatching(/exactly one/) })
    expect(parseSessionTagOp({ add: ['a'], set: [] })).toMatchObject({
      error: expect.stringMatching(/exactly one/),
    })
  })

  it('parses set including empty clear', () => {
    expect(parseSessionTagOp({ set: [] })).toEqual({ kind: 'set', tags: [] })
    expect(parseSessionTagOp({ set: ['Auth'] })).toEqual({ kind: 'set', tags: ['auth'] })
  })
})

describe('applySessionTagOp', () => {
  it('adds without exceeding the cap', () => {
    expect(applySessionTagOp(['oauth'], { kind: 'add', tags: ['auth'] })).toEqual(['oauth', 'auth'])
    const full = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    expect(applySessionTagOp(full, { kind: 'add', tags: ['i'] })).toMatchObject({
      error: expect.stringMatching(/at most 8 label/),
    })
    expect(applySessionTagOp(full, { kind: 'add', tags: ['pr-12', 'issue-3'] })).toEqual([...full, 'pr-12', 'issue-3'])
    expect(applySessionTagOp([...full, 'pr-12'], { kind: 'add', tags: ['i'] })).toMatchObject({
      error: expect.stringMatching(/at most 8 label/),
    })
  })

  it('removes and sets', () => {
    expect(applySessionTagOp(['oauth', 'auth'], { kind: 'remove', tags: ['oauth'] })).toEqual(['auth'])
    expect(applySessionTagOp(['oauth'], { kind: 'set', tags: [] })).toEqual([])
  })
})

describe('sessionTagsMatchClause', () => {
  it('returns empty for no tags', () => {
    expect(sessionTagsMatchClause('s.tags_json', [], 'any')).toEqual({ sql: '', params: [] })
  })

  it('builds any as EXISTS IN and all as distinct count', () => {
    const any = sessionTagsMatchClause('s.tags_json', ['oauth', 'auth'], 'any')
    expect(any.sql).toMatch(/EXISTS/)
    expect(any.sql).toMatch(/json_each/)
    expect(any.params).toEqual(['oauth', 'auth'])

    const all = sessionTagsMatchClause('s.tags_json', ['oauth', 'auth'], 'all')
    expect(all.sql).toMatch(/COUNT\(DISTINCT value\)/)
    expect(all.params).toEqual(['oauth', 'auth', 2])
  })
})

describe('isSessionRefTag / parseSessionTagKind', () => {
  it('matches only issue-N and pr-N', () => {
    expect(isSessionRefTag('issue-123')).toBe(true)
    expect(isSessionRefTag('pr-7')).toBe(true)
    expect(isSessionRefTag('pr-7-followup')).toBe(false)
    expect(isSessionRefTag('issue')).toBe(false)
    expect(isSessionRefTag('mr-12')).toBe(false)
    expect(isSessionRefTag('oauth')).toBe(false)
    expect(parseSessionRefTag('issue-123')).toEqual({ tag: 'issue-123', kind: 'issue', number: '123' })
    expect(parseSessionRefTag('pr-7')).toEqual({ tag: 'pr-7', kind: 'pr', number: '7' })
    expect(parseSessionRefTag('oauth')).toBeNull()
  })

  it('defaults kind to label and rejects unknown values', () => {
    expect(parseSessionTagKind(undefined)).toBe('label')
    expect(parseSessionTagKind('ref')).toBe('ref')
    expect(parseSessionTagKind('all')).toBe('all')
    expect(parseSessionTagKind('bogus')).toBeNull()
  })
})

describe('parseTagsJson / parseSessionTagMatch', () => {
  it('parses json arrays and defaults match to any', () => {
    expect(parseTagsJson('["oauth","auth"]')).toEqual(['oauth', 'auth'])
    expect(parseTagsJson(['oauth'])).toEqual(['oauth'])
    expect(parseTagsJson('nope')).toEqual([])
    expect(parseSessionTagMatch(undefined)).toBe('any')
    expect(parseSessionTagMatch('all')).toBe('all')
    expect(parseSessionTagMatch('or')).toBeNull()
  })
})
