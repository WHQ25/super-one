import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearFileSearchCache, searchFilesCached } from './file-search-cache'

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
