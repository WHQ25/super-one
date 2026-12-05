import { describe, expect, it } from 'vitest'
import { rankMentionGroups } from './mention-group-rank'
import { bestMentionMatchKey, fileMentionMatchKey } from './mention-match-tier'

interface Row {
  group: string
  texts: string[]
  file?: boolean
}

const BASE = ['capability', 'session', 'git-branch', 'desktop-app', 'file']

function rank(rows: Row[], query: string) {
  return rankMentionGroups({
    items: rows,
    base: BASE,
    query,
    groupOf: (row) => row.group,
    matchKey: (row, q) => (row.file ? fileMentionMatchKey(row.texts[0]!, q) : bestMentionMatchKey(row.texts, q)),
    sortable: (row) => row.group === 'file' || row.group === 'desktop-app',
  })
}

const order = (groups: ReturnType<typeof rank>) => groups.map((group) => group.key)
const firstTexts = (groups: ReturnType<typeof rank>, key: string) =>
  groups.find((group) => group.key === key)!.items.map((row) => row.texts[0])

describe('rankMentionGroups', () => {
  it('puts a branch that starts with the query above nested files whose names do', () => {
    const groups = rank([
      { group: 'git-branch', texts: ['perf/chat-scroll-smoothness'] },
      { group: 'file', texts: ['apps/desktop/scripts/perf-report.ts'], file: true },
    ], 'perf')
    expect(order(groups)).toEqual(['git-branch', 'file'])
  })

  it('ranks a capability by its keyword when its label is translated', () => {
    const groups = rank([
      { group: 'capability', texts: ['computer', '使用电脑'] },
      { group: 'file', texts: ['docs/computer-use.md'], file: true },
    ], 'comp')
    expect(order(groups)).toEqual(['capability', 'file'])
  })

  it('sorts unranked sections and places them by the row now on top', () => {
    const groups = rank([
      { group: 'session', texts: ['perf probes'] },
      { group: 'file', texts: ['perf-old/deep/x.ts'], file: true },
      { group: 'file', texts: ['src/perf.ts'], file: true },
    ], 'perf')
    expect(firstTexts(groups, 'file')).toEqual(['src/perf.ts', 'perf-old/deep/x.ts'])
    // `src/perf.ts` is a nested name (tier 1); the title starts with the query.
    expect(order(groups)).toEqual(['session', 'file'])
  })

  it('keeps fzf order for a path query', () => {
    const groups = rank([
      { group: 'file', texts: ['src/deep/perf.ts'], file: true },
      { group: 'file', texts: ['src/perf-x.ts'], file: true },
    ], 'src/perf')
    expect(firstTexts(groups, 'file')).toEqual(['src/deep/perf.ts', 'src/perf-x.ts'])
  })

  it('keeps the order of a section whose producer ranked it', () => {
    const groups = rank([
      { group: 'session', texts: ['Notes about perf'] },
      { group: 'session', texts: ['perf pass'] },
    ], 'perf')
    expect(firstTexts(groups, 'session')).toEqual(['Notes about perf', 'perf pass'])
  })

  it('breaks an equal key by the direct-search slot order, then the base order', () => {
    const groups = rank([
      { group: 'file', texts: ['feat'], file: true },
      { group: 'session', texts: ['feat'] },
      { group: 'git-branch', texts: ['feat'] },
      { group: 'capability', texts: ['feat'] },
    ], 'feat')
    expect(order(groups)).toEqual(['capability', 'git-branch', 'session', 'file'])
  })

  it('keeps the base order for an empty query', () => {
    const groups = rank([
      { group: 'file', texts: ['a.ts'], file: true },
      { group: 'git-branch', texts: ['main'] },
    ], ' ')
    expect(order(groups)).toEqual(['git-branch', 'file'])
  })
})
