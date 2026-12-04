import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearFileSearchCache, searchFilesCached, searchMentionsCached } from './file-search-cache'

describe('searchFilesCached', () => {
  const dirs: string[] = []

  afterEach(() => {
    clearFileSearchCache()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('crawls asynchronously, caches Fzf index across queries, and refreshes after cache clear', async () => {
    const root = mkdtempSync(join(tmpdir(), 's1-file-cache-'))
    dirs.push(root)
    mkdirSync(join(root, 'src/search'), { recursive: true })
    writeFileSync(join(root, 'src/search/palette.ts'), 'export {}')
    writeFileSync(join(root, 'src/search/index.ts'), 'export {}')

    const first = await searchFilesCached([root], 'palette', 10)
    expect(first.some((r) => r.path === 'src/search/palette.ts')).toBe(true)

    writeFileSync(join(root, 'src/search/added-later.ts'), 'export {}')
    const cachedHit = await searchFilesCached([root], 'added-later', 10)
    expect(cachedHit).toEqual([])

    clearFileSearchCache(root)
    const refreshed = await searchFilesCached([root], 'added-later', 10)
    expect(refreshed.some((r) => r.path === 'src/search/added-later.ts')).toBe(true)
  })
})

describe('searchMentionsCached', () => {
  const dirs: string[] = []

  afterEach(() => {
    clearFileSearchCache()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('caches mention file inventory, includes gitignored root children, and crawls scoped gitignored trees', async () => {
    const root = mkdtempSync(join(tmpdir(), 's1-mention-cache-'))
    dirs.push(root)
    writeFileSync(join(root, '.gitignore'), 'ignored-dir/\n')
    mkdirSync(join(root, 'src'), { recursive: true })
    mkdirSync(join(root, 'ignored-dir/nested'), { recursive: true })
    writeFileSync(join(root, 'src/mention.ts'), 'export {}')
    writeFileSync(join(root, 'ignored-dir/nested/secret.md'), '# secret')

    const first = await searchMentionsCached([root], 'mention', [], 10)
    expect(first.some((r) => r.kind === 'file' && r.path === 'src/mention.ts')).toBe(true)

    const rootIgnored = await searchMentionsCached([root], 'ignored-dir', [], 10)
    expect(rootIgnored.some((r) => r.kind === 'file' && r.path === 'ignored-dir')).toBe(true)

    const scoped = await searchMentionsCached([root], 'secret', [], 10, 'ignored-dir/')
    expect(scoped.some((r) => r.kind === 'file' && r.path === 'ignored-dir/nested/secret.md')).toBe(true)

    writeFileSync(join(root, 'src/late-file.ts'), 'export {}')
    expect(await searchMentionsCached([root], 'late-file', [], 10)).toEqual([])

    clearFileSearchCache(root)
    const refreshed = await searchMentionsCached([root], 'late-file', [], 10)
    expect(refreshed.some((r) => r.kind === 'file' && r.path === 'src/late-file.ts')).toBe(true)
  })
})
