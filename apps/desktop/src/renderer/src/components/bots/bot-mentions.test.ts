import { describe, expect, it } from 'vitest'
import type { TFunction } from 'i18next'
import { botFixture, MAIN_BOT_FIXTURE } from '@/components/sidebar/bot-fixtures'
import {
  botMentionAllowsSpaces,
  collectBotMentionProjects,
  isBotMentionQuery,
  matchBotMentionItems,
  matchBotMentionPortals,
  matchDirectBotMentions,
  parseBotMentionQuery,
  remainingBotArgumentHint,
  type BotMentionData,
} from './bot-mentions'

const t = ((key: string) => key) as unknown as TFunction

const sampleData: BotMentionData = {
  otherBots: [
    MAIN_BOT_FIXTURE,
    botFixture({ id: 'bot-sec', slug: 'sec-auditor', name: 'Security Auditor', description: 'Audits PRs for CVEs' }),
  ],
  notes: [
    {
      path: 'ci-flakes.md',
      title: 'CI Flakes',
      description: 'Known flaky integration tests',
      deprecated: false,
      parsed: true,
    },
    {
      path: 'release-checklist.md',
      title: 'Release Checklist',
      description: 'Pre-flight steps',
      deprecated: false,
      parsed: true,
    },
  ],
  projects: [
    { name: 'super-one', path: '/Users/me/work/super-one', remote: 'origin' },
    { name: 'docs-site', path: '/Users/me/work/docs-site', remote: '' },
  ],
}

describe('bot-mentions', () => {
  it('opens bot, memory and project portals with or without a trailing space', () => {
    expect(isBotMentionQuery('bot')).toBe(true)
    expect(isBotMentionQuery('project')).toBe(true)
    expect(isBotMentionQuery('memory')).toBe(true)
    expect(isBotMentionQuery('bots')).toBe(false)

    expect(parseBotMentionQuery('bot')).toEqual({ portal: 'bot', query: '' })
    expect(parseBotMentionQuery('bot ')).toEqual({ portal: 'bot', query: '' })
    expect(parseBotMentionQuery('project')).toEqual({ portal: 'project', query: '' })
    expect(parseBotMentionQuery('memory flake')).toEqual({ portal: 'memory', query: 'flake' })
    expect(parseBotMentionQuery('PROJECT super')).toEqual({ portal: 'project', query: 'super' })
    expect(parseBotMentionQuery('git branch')).toBeNull()
  })

  it('computes ghost argument hints and allows spaces for portals and multi-word names', () => {
    expect(remainingBotArgumentHint('bot')).toBe('<bot>')
    expect(remainingBotArgumentHint('project ')).toBe('<project>')
    expect(remainingBotArgumentHint('memory')).toBe('<note>')
    expect(remainingBotArgumentHint('bot sec')).toBeNull()

    expect(botMentionAllowsSpaces('bot ', [])).toBe(true)
    expect(botMentionAllowsSpaces('project super one', [])).toBe(true)
    expect(botMentionAllowsSpaces('Security Au', ['Security Auditor'])).toBe(true)
    expect(botMentionAllowsSpaces('hello world', ['Security Auditor'])).toBe(false)
  })

  it('merges bound repos with workspace folders while excluding bot homes and missing folders', () => {
    const merged = collectBotMentionProjects(
      [{ path: '/Users/me/work/super-one', remote: 'origin' }],
      [
        { path: '/Users/me/work/super-one/', name: 'super-one' },
        { path: '/Users/me/work/My App', name: 'My App' },
        { path: '/Users/me/.superone/bots/bot-ci', name: 'bot-ci' },
        { path: '/Users/me/work/deleted', missing: true },
        { path: 'remote:node-1:/srv/app', name: 'app' },
      ],
      ['/Users/me/.superone/bots/bot-ci'],
    )
    expect(merged).toEqual([
      { name: 'super-one', path: '/Users/me/work/super-one', remote: 'origin' },
      { name: 'My App', path: '/Users/me/work/My App', remote: '' },
    ])
  })

  it('matches bot-specific portals', () => {
    expect(matchBotMentionPortals('', t).map((item) => item.portal)).toEqual(['bot', 'memory', 'project'])
    expect(matchBotMentionPortals('mem', t).map((item) => item.portal)).toEqual(['memory'])
  })

  it('filters portal items for bots, memory notes and projects', () => {
    const bots = matchBotMentionItems('bot', 'sec', sampleData)
    expect(bots).toHaveLength(1)
    expect(bots[0]).toMatchObject({ kind: 'bot-ref', slug: 'sec-auditor', name: 'Security Auditor' })

    const notes = matchBotMentionItems('memory', 'flake', sampleData)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ kind: 'bot-memory', path: 'ci-flakes.md' })

    const projects = matchBotMentionItems('project', 'super', sampleData)
    expect(projects).toHaveLength(1)
    expect(projects[0]).toMatchObject({ kind: 'bot-project', name: 'super-one', path: '/Users/me/work/super-one' })

    const falsePositive = matchBotMentionItems('project', 'issue', {
      ...sampleData,
      projects: [{ name: 'super-one', path: '/Users/me/Projects/super-one', remote: 'origin' }],
    })
    expect(falsePositive).toEqual([])
  })

  it('returns direct matches across bots, memory notes and projects for non-empty queries', () => {
    expect(matchDirectBotMentions('', sampleData)).toEqual([])
    const matches = matchDirectBotMentions('super', sampleData)
    expect(matches.some((item) => item.kind === 'bot-ref' && item.slug === MAIN_BOT_FIXTURE.slug)).toBe(true)
    expect(matches.some((item) => item.kind === 'bot-project' && item.name === 'super-one')).toBe(true)
  })
})
