import { describe, expect, it } from 'vitest'
import { matchDesktopApps } from './mention-popup-matchers'
import { buildMentionGroups, DESKTOP_APP_MENTION_LIMIT, type FlatItem } from './mention-popup-types'

const file = (path: string): FlatItem => ({ kind: 'file', path, displayPath: path, isDirectory: false, matchIndices: [] })
const keys = (items: FlatItem[], query: string) => buildMentionGroups(items, false, [], query).map((group) => group.key)

describe('buildMentionGroups', () => {
  it('ranks a capability matched by its keyword above files when its label is translated', () => {
    const capability: FlatItem = {
      kind: 'capability', id: 'computer', displayName: '使用电脑', matchIndices: [], keywordMatchIndices: [0, 1, 2, 3], matchRank: 0,
    }
    expect(keys([capability, file('docs/computer-use.md')], 'comp')).toEqual(['capability', 'file'])
  })

  it('ranks an app matched by its alias above files', () => {
    const app: FlatItem = { kind: 'desktop-app', bundleId: 'com.google.Chrome', aliases: ['Chrome'], displayName: '谷歌浏览器', matchIndices: [] }
    expect(keys([app, file('src/chrome.ts')], 'chrome')).toEqual(['desktop-app', 'file'])
  })

  it('puts the best file on top of its section', () => {
    const groups = buildMentionGroups([file('perf-old/deep/x.ts'), file('src/perf.ts')], false, [], 'perf')
    expect(groups[0]!.items.map((item) => (item.kind === 'file' ? item.path : ''))).toEqual(['src/perf.ts', 'perf-old/deep/x.ts'])
  })
})

describe('matchDesktopApps', () => {
  it('ranks before the cap', () => {
    const apps = [
      ...Array.from({ length: DESKTOP_APP_MENTION_LIMIT }, (_, index) => ({ kind: 'desktop-app' as const, path: `com.example.r${index}`, label: `Rechrome ${index}` })),
      { kind: 'desktop-app' as const, path: 'com.google.Chrome', label: '谷歌浏览器', aliases: ['Chrome'] },
    ]
    const matched = matchDesktopApps(apps, 'chrome', 'all')
    expect(matched).toHaveLength(DESKTOP_APP_MENTION_LIMIT)
    expect(matched[0]).toMatchObject({ kind: 'desktop-app', bundleId: 'com.google.Chrome' })
  })
})
