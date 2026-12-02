import { describe, expect, it } from 'vitest'
import { sanitizeGitRef } from './sanitize-ref'

describe('sanitizeGitRef', () => {
  it('passes valid branch names through', () => {
    expect(sanitizeGitRef('main')).toBe('main')
    expect(sanitizeGitRef('feature/my-branch')).toBe('feature/my-branch')
    expect(sanitizeGitRef('v1.0.0')).toBe('v1.0.0')
    expect(sanitizeGitRef('HEAD~1')).toBe('HEAD~1')
  })

  it('throws on dash-prefixed ref (flag injection)', () => {
    expect(() => sanitizeGitRef('--orphan')).toThrow()
    expect(() => sanitizeGitRef('-u')).toThrow()
    expect(() => sanitizeGitRef('--no-verify')).toThrow()
  })

  it('throws on empty string', () => {
    expect(() => sanitizeGitRef('')).toThrow()
  })

  it('throws on control characters', () => {
    expect(() => sanitizeGitRef('branch\x00name')).toThrow()
    expect(() => sanitizeGitRef('branch\nname')).toThrow()
    expect(() => sanitizeGitRef('branch\x7f')).toThrow()
  })

  it('throws on whitespace-only', () => {
    expect(() => sanitizeGitRef('   ')).toThrow()
  })
})
