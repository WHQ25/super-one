import { describe, expect, it } from 'vitest'
import { buildMatchSnippet } from './bot-message-search'

describe('buildMatchSnippet', () => {
  it('returns null when the query is not present', () => {
    expect(buildMatchSnippet('Hello world', 'missing')).toBeNull()
  })

  it('centers the snippet around a case-insensitive match with ellipses', () => {
    const text = `${'a'.repeat(60)}Deploy Pipeline Failed${'b'.repeat(60)}`
    const snippet = buildMatchSnippet(text, 'deploy pipeline')
    expect(snippet).not.toBeNull()
    expect(snippet!.startsWith('…')).toBe(true)
    expect(snippet!.endsWith('…')).toBe(true)
    expect(snippet).toContain('Deploy Pipeline Failed')
  })
})
