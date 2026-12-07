import { describe, expect, it } from 'vitest'
import {
  MAX_SESSION_SEARCH_PATHS,
  parseSessionSearchProjectPaths,
  sessionSearchTier,
  sessionTagHits,
  sessionTagMatchTier,
  sessionTagTermLikePatterns,
  sessionTagTerms,
  sessionTitleLikePatterns,
} from './session-title-search'

describe('sessionTitleLikePatterns', () => {
  it('escapes LIKE metacharacters and walks code points', () => {
    const body = 'a\\%b\\_c\\\\'
    expect(sessionTitleLikePatterns('A%b_c\\')).toEqual({
      prefix: `${body}%`,
      wordPrefix: [' ', '/', '-', '_', '.'].map((separator) => {
        const escaped = separator === '_' ? '\\_' : separator
        return `%${escaped}${body}%`
      }),
      contains: `%${body}%`,
      subsequence: '%a%\\%%b%\\_%c%\\\\%',
    })
    expect(sessionTitleLikePatterns('搜索')).toEqual({
      prefix: '搜索%',
      wordPrefix: ['% 搜索%', '%/搜索%', '%-搜索%', '%\\_搜索%', '%.搜索%'],
      contains: '%搜索%',
      subsequence: '%搜%索%',
    })
    expect(sessionTitleLikePatterns('feat').wordPrefix).toEqual([
      '% feat%', '%/feat%', '%-feat%', '%\\_feat%', '%.feat%',
    ])
  })
})

describe('parseSessionSearchProjectPaths', () => {
  it('treats a missing value as every project', () => {
    expect(parseSessionSearchProjectPaths(undefined)).toBeUndefined()
    expect(parseSessionSearchProjectPaths(null)).toBeUndefined()
  })

  it('keeps a short list of paths and rejects anything else', () => {
    expect(parseSessionSearchProjectPaths(['/work/a', '/work/b'])).toEqual(['/work/a', '/work/b'])
    expect(parseSessionSearchProjectPaths([])).toEqual([])
    expect(parseSessionSearchProjectPaths(Array.from({ length: MAX_SESSION_SEARCH_PATHS + 1 }, (_, i) => `/p/${i}`))).toBeNull()
    expect(parseSessionSearchProjectPaths([''])).toBeNull()
    expect(parseSessionSearchProjectPaths(['/ok', 1])).toBeNull()
    expect(parseSessionSearchProjectPaths(' /work ')).toBeNull()
    expect(parseSessionSearchProjectPaths(['x'.repeat(4097)])).toBeNull()
  })
})

describe('session tag search', () => {
  it('splits the query into lowercased tag terms', () => {
    expect(sessionTagTerms('  Remote  #Bugfix #296 # ')).toEqual([
      { text: 'remote' },
      { text: 'bugfix' },
      { text: '296', refTags: ['issue-296', 'pr-296'] },
    ])
    expect(sessionTagTerms('a b c d e f g h i')).toEqual([])
    expect(sessionTagTermLikePatterns({ text: 'a%b' })).toEqual({ tagPrefix: 'a\\%b%', titleContains: '%a\\%b%' })
  })

  it('matches tags by prefix and #N by exact tracker ref, with the hit length', () => {
    const tags = ['remote-node', 'remote-sync', 'pr-296', 'issue-29']
    expect([...sessionTagHits(tags, 'remote')]).toEqual([['remote-node', 6], ['remote-sync', 6]])
    expect([...sessionTagHits(tags, 'rem remote-n')]).toEqual([['remote-node', 8], ['remote-sync', 3]])
    expect([...sessionTagHits(tags, '#29')]).toEqual([['issue-29', 8]])
    expect([...sessionTagHits(tags, 'pr-2')]).toEqual([['pr-296', 4]])
    expect([...sessionTagHits(tags, 'remote-node')]).toEqual([['remote-node', 'remote-node'.length]])
    expect(sessionTagHits(tags, '').size).toBe(0)
  })

  it('needs every word in a tag or the title, and one tag hit', () => {
    const tags = ['remote-node']
    expect(sessionTagMatchTier('Fix the tunnel', tags, 'remote-node')).toBe(0)
    expect(sessionTagMatchTier('Fix the tunnel', tags, 'remote')).toBe(2)
    expect(sessionTagMatchTier('Fix the tunnel', tags, 'remote tunnel')).toBe(2)
    expect(sessionTagMatchTier('Fix the tunnel', tags, 'remote proxy')).toBeNull()
    expect(sessionTagMatchTier('Fix the tunnel', tags, 'tunnel')).toBeNull()
    expect(sessionTagMatchTier('Fix', ['pr-296'], '#296')).toBe(0)
  })

  it('keeps the better of the title tier and the tag tier', () => {
    expect(sessionSearchTier('Remote probe', [], 'remote')).toBe(0)
    expect(sessionSearchTier('Sync spike', ['remote-sync'], 'remote')).toBe(2)
    expect(sessionSearchTier('the remote probe', ['remote'], 'remote')).toBe(0)
    expect(sessionSearchTier('Unrelated', ['design'], 'remote')).toBeNull()
  })
})
