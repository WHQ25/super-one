import { describe, expect, it } from 'vitest'
import {
  buildMultiTermSnippet,
  findAllHighlightIndices,
  scoreTextMatch,
  stripMarkdownForSearch,
  tokenizeSearchQuery,
} from './search-match'

describe('search-match', () => {
  it('strips Markdown syntax noise while preserving visible text, inline code, fenced code, and snake_case identifiers', () => {
    const raw = [
      '### **全局搜索**与 _高亮_ 优化',
      '- 查看 [notes.md](file:///Users/me/secret_path/notes.md) 和 ![diagram](https://cdn.example.com/img.png)',
      '- 变量 `foo_bar_baz` 且 `a < b && c > d`',
      '```ts',
      'const result_ok = run_query(foo_bar_baz)',
      '```',
    ].join('\n')

    const clean = stripMarkdownForSearch(raw)
    expect(clean).toContain('全局搜索与 高亮 优化')
    expect(clean).toContain('notes.md')
    expect(clean).toContain('diagram')
    expect(clean).toContain('foo_bar_baz')
    expect(clean).toContain('a < b && c > d')
    expect(clean).toContain('const result_ok = run_query(foo_bar_baz)')
    expect(clean).not.toContain('**')
    expect(clean).not.toContain('###')
    expect(clean).not.toContain('secret_path')
    expect(clean).not.toContain('https://cdn.example.com')
    expect(clean).not.toContain('```')
  })

  it('tokenizes, lowercases, and deduplicates whitespace-separated terms', () => {
    expect(tokenizeSearchQuery('  实现   高亮  实现  OAuth  ')).toEqual(['实现', '高亮', 'oauth'])
    expect(tokenizeSearchQuery('   ')).toEqual([])
  })

  it('enforces strict tiers: exact full phrase with space > all terms > partial terms', () => {
    const query = 'git push'
    const terms = tokenizeSearchQuery(query)

    const exact = scoreTextMatch('Run git push when ready', terms, query)!
    const allScattered = scoreTextMatch('git status git log git commit then push push push push', terms, query)!
    const partial = scoreTextMatch('push push push push push push', terms, query)!

    expect(exact.tier).toBe(3)
    expect(exact.exactPhraseMatch).toBe(true)
    expect(allScattered.tier).toBe(2)
    expect(allScattered.exactPhraseMatch).toBe(false)
    expect(partial.tier).toBe(1)

    expect(exact.score).toBeGreaterThan(allScattered.score)
    expect(allScattered.score).toBeGreaterThan(partial.score)
  })

  it('orders partial matches strictly by distinct matched term count and applies BM25 tie-breaking within a tier', () => {
    const terms = tokenizeSearchQuery('实现 高亮 跳转')
    const hit2 = scoreTextMatch('实现临时高亮效果', terms, '实现 高亮 跳转', -0.5)!
    const hit1StrongBm25 = scoreTextMatch('这里只有高亮出现多次高亮高亮', terms, '实现 高亮 跳转', -12)!
    const hit1WeakBm25 = scoreTextMatch('这里只有高亮出现多次高亮高亮', terms, '实现 高亮 跳转', -0.2)!
    const hit0 = scoreTextMatch('完全不相关的内容', terms, '实现 高亮 跳转')

    expect(hit0).toBeNull()
    expect(hit2.score).toBeGreaterThan(hit1StrongBm25.score)
    expect(hit1StrongBm25.score).toBeGreaterThan(hit1WeakBm25.score)
  })

  it('builds Markdown-stripped snippets centered on exact phrase or best partial match', () => {
    const terms = tokenizeSearchQuery('实现 高亮')
    const raw = `${'前文'.repeat(30)}这里支持**搜索结果**的[高亮](https://example.com/hidden)展示${'后文'.repeat(30)}`
    const result = buildMultiTermSnippet(raw, terms, { fullQuery: '实现 高亮', radius: 20 })
    expect(result).not.toBeNull()
    expect(result!.matchedTerms).toBe(1)
    expect(result!.snippet).toContain('高亮')
    expect(result!.snippet).not.toContain('**')
    expect(result!.snippet).not.toContain('https://example.com')
  })

  it('highlights full phrase with spaces continuously alongside all individual term occurrences', () => {
    const text = 'Use git push safely, then check git status before push'
    const indices = findAllHighlightIndices(text, ['git', 'push'], 'git push')
    const highlighted = indices.map((idx) => text[idx]).join('')
    expect(highlighted).toBe('git pushgitpush')
  })
})
