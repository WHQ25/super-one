import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/path-utils', () => ({
  toMediaUrl: (p: string) => `media://${p}`,
  toLocalFileUrl: (p: string) => `local-file://${p}`,
}))

vi.mock('streamdown', () => ({
  defaultRehypePlugins: {},
}))

vi.mock('rehype-sanitize', () => ({
  default: () => {},
  defaultSchema: { tagNames: [], attributes: {}, protocols: {} },
}))
vi.mock('@streamdown/code', () => ({ createCodePlugin: () => ({}) }))
vi.mock('@streamdown/math', () => ({ createMathPlugin: () => ({ rehypePlugin: [{}, {}] }) }))
vi.mock('katex/dist/katex.min.css', () => ({}))
vi.mock('./markdown/CodeBlock', () => ({ createStreamdownCodeComponent: () => ({}) }))
vi.mock('./markdown/LinkSafetyModal', () => ({ LinkSafetyModal: () => null }))
vi.mock('./markdown/markdown-image', () => ({ MarkdownImage: () => null }))

import { rebaseMarkdownSrc, resolveMarkdownMediaSrc, resolveMarkdownFileLinks, formatTokens } from './chat-shared'

describe('formatTokens', () => {
  it('should return "0" for 0', () => {
    expect(formatTokens(0)).toBe('0')
  })

  it('should return plain number below 1000', () => {
    expect(formatTokens(1)).toBe('1')
    expect(formatTokens(999)).toBe('999')
    expect(formatTokens(500)).toBe('500')
  })

  it('should format 1000 as 1.0k', () => {
    expect(formatTokens(1000)).toBe('1.0k')
  })

  it('should format 1500 as 1.5k', () => {
    expect(formatTokens(1500)).toBe('1.5k')
  })

  it('should format 10000 as 10.0k', () => {
    expect(formatTokens(10000)).toBe('10.0k')
  })

  it('should format 999999 as 1000.0k', () => {
    expect(formatTokens(999999)).toBe('1000.0k')
  })

  it('should format 1000000 as 1.0m (not 1000.0k)', () => {
    expect(formatTokens(1_000_000)).toBe('1.0m')
  })

  it('should format multi-million with one decimal m', () => {
    expect(formatTokens(1_500_000)).toBe('1.5m')
    expect(formatTokens(12_300_000)).toBe('12.3m')
  })

  it('should return negative numbers as plain string below 1000', () => {
    expect(formatTokens(-1)).toBe('-1')
    expect(formatTokens(-999)).toBe('-999')
  })
})

describe('rebaseMarkdownSrc', () => {
  it('should resolve a src against the markdown file directory', () => {
    expect(rebaseMarkdownSrc('assets/a.png', 'docs/report')).toBe('docs/report/assets/a.png')
  })

  it('should collapse a leading ./', () => {
    expect(rebaseMarkdownSrc('./assets/a.png', 'docs/report')).toBe('docs/report/assets/a.png')
  })

  it('should walk up for ..', () => {
    expect(rebaseMarkdownSrc('../shared/a.png', 'docs/report')).toBe('docs/shared/a.png')
  })

  it('should keep .. that escapes the project root', () => {
    expect(rebaseMarkdownSrc('../../../a.png', 'docs')).toBe('../../a.png')
  })

  it('should leave the src alone for a file at the project root', () => {
    expect(rebaseMarkdownSrc('assets/a.png', '')).toBe('assets/a.png')
  })

  it('should leave absolute paths alone', () => {
    expect(rebaseMarkdownSrc('/tmp/a.png', 'docs/report')).toBe('/tmp/a.png')
    expect(rebaseMarkdownSrc('C:\\tmp\\a.png', 'docs/report')).toBe('C:\\tmp\\a.png')
  })

  it('should leave srcs that name their own transport alone', () => {
    expect(rebaseMarkdownSrc('https://example.com/a.png', 'docs')).toBe('https://example.com/a.png')
    expect(rebaseMarkdownSrc('data:image/png;base64,AA', 'docs')).toBe('data:image/png;base64,AA')
  })

  it('should resolve the reported case to the file that exists on disk', () => {
    const rebased = rebaseMarkdownSrc('assets/01-bug-stuck-queued-bubble.png', 'docs/report')
    expect(resolveMarkdownMediaSrc(rebased, '/Users/foo/super-one')).toBe(
      'local-file:///Users/foo/super-one/docs/report/assets/01-bug-stuck-queued-bubble.png',
    )
  })
})

describe('resolveMarkdownMediaSrc', () => {
  const project = '/Users/foo/project'

  it('should resolve a relative src against the project root', () => {
    expect(resolveMarkdownMediaSrc('./image.png', project)).toBe('local-file:///Users/foo/project/image.png')
  })

  it('should resolve a bare relative src', () => {
    expect(resolveMarkdownMediaSrc('media/clip.mp4', project)).toBe('local-file:///Users/foo/project/media/clip.mp4')
  })

  it('should resolve an absolute path to a local-file url', () => {
    expect(resolveMarkdownMediaSrc('/tmp/a.png', project)).toBe('local-file:///tmp/a.png')
  })

  it('should resolve a remote project src to a remote-media ref', () => {
    expect(resolveMarkdownMediaSrc('shot.png', 'remote:conn-1:/Users/foo/project').startsWith('remote-media://ref/')).toBe(true)
  })

  it.each([
    'https://example.com/a.png',
    'http://example.com/a.png',
    'data:image/png;base64,AAAA',
    'blob:abc',
    'local-file:///tmp/a.png',
    'remote-media://ref/abc',
  ])('should leave %s untouched', (src) => {
    expect(resolveMarkdownMediaSrc(src, project)).toBe(src)
  })

  it('should leave the src untouched without a project root', () => {
    expect(resolveMarkdownMediaSrc('./image.png', null)).toBe('./image.png')
  })
})

describe('resolveMarkdownFileLinks', () => {
  const project = '/Users/foo/project'

  it('rewrites bare relative file links to absolute project paths', () => {
    const input = 'see [superone-mcp-server.ts](apps/desktop/src/main/mcp/superone-mcp-server.ts)'
    expect(resolveMarkdownFileLinks(input, project)).toBe(
      'see [superone-mcp-server.ts](/Users/foo/project/apps/desktop/src/main/mcp/superone-mcp-server.ts)',
    )
  })

  it('rewrites ./ relative file links', () => {
    expect(resolveMarkdownFileLinks('[x](./src/x.ts)', project)).toBe('[x](/Users/foo/project/src/x.ts)')
  })

  it('leaves absolute file links unchanged', () => {
    const input = '[x](/Users/foo/project/src/x.ts)'
    expect(resolveMarkdownFileLinks(input, project)).toBe(input)
  })

  it('leaves angle-bracket absolute paths unchanged, including non-ASCII directories', () => {
    const input = '[推荐三张](</Users/foo/project/assets/outputs/芷晴-可心三条起始图-2026-10-25/推荐三张>)'
    expect(resolveMarkdownFileLinks(input, project)).toBe(input)
  })

  it('rewrites an angle-bracket relative path as one destination', () => {
    expect(resolveMarkdownFileLinks('[x](<src/my file.ts>)', project)).toBe(
      '[x](</Users/foo/project/src/my file.ts>)',
    )
  })

  it('rewrites Windows drive paths to the slash-led form sanitize keeps', () => {
    expect(resolveMarkdownFileLinks('[x](F:/proj/docs/x.md)', project)).toBe('[x](/F:/proj/docs/x.md)')
    expect(resolveMarkdownFileLinks('[x](F:\\proj\\docs\\x.md#L3)', project)).toBe('[x](/F:/proj/docs/x.md#L3)')
    expect(resolveMarkdownFileLinks('[x](</F:/proj/a b.md>)', project)).toBe('[x](</F:/proj/a b.md>)')
  })

  it('joins relative links onto a Windows project root', () => {
    expect(resolveMarkdownFileLinks('[x](docs/中文/x.md)', 'F:\\A_KUAI\\proj')).toBe('[x](/F:/A_KUAI/proj/docs/中文/x.md)')
  })

  it('leaves http links unchanged', () => {
    const input = '[docs](https://example.com/path)'
    expect(resolveMarkdownFileLinks(input, project)).toBe(input)
  })

  it('leaves scheme URLs unchanged', () => {
    expect(resolveMarkdownFileLinks('[x](javascript:alert(1))', project)).toBe('[x](javascript:alert(1))')
    expect(resolveMarkdownFileLinks('[x](mailto:a@b.com)', project)).toBe('[x](mailto:a@b.com)')
  })

  it('does not rewrite image syntax', () => {
    const input = '![alt](./image.png)'
    expect(resolveMarkdownFileLinks(input, project)).toBe(input)
  })

  it('preserves line anchors and titles', () => {
    expect(resolveMarkdownFileLinks('[x](src/x.ts#L10)', project)).toBe(
      '[x](/Users/foo/project/src/x.ts#L10)',
    )
    expect(resolveMarkdownFileLinks('[x](src/x.ts "title")', project)).toBe(
      '[x](/Users/foo/project/src/x.ts "title")',
    )
  })
})
