import type { BotSummary } from '@superone/shared/bot'

/** A bot row as `bots:list` returns it; stories and tests override what they show. */
export function botFixture(overrides: Partial<BotSummary> = {}): BotSummary {
  const name = overrides.name ?? 'CI Watcher'
  return {
    id: 'bot-ci',
    slug: 'ci-watcher',
    name,
    description: 'Watches CI and reports failures.',
    avatar: { emoji: '🛠️' },
    isMain: false,
    harnessId: 'claude',
    homePath: '/Users/me/.superone/bots/bot-ci',
    homeSessionId: 'home-ci',
    state: 'idle',
    unread: 0,
    reviewEnabled: true,
    spec: {
      version: 1,
      name,
      description: overrides.description ?? 'Watches CI and reports failures.',
      avatar: overrides.avatar ?? { emoji: '🛠️' },
      runtime: { harnessId: overrides.harnessId ?? 'claude', model: 'claude-opus' },
      computer: { kind: 'host' },
      projects: [{ remote: 'git@github.com:acme/app.git', path: '/Users/me/src/app' }],
    },
    ...overrides,
  }
}

/** A bot that runs in a sandbox, in the given sandbox state. */
export function sandboxBotFixture(sandbox: NonNullable<BotSummary['sandbox']>, gui = false): BotSummary {
  const base = botFixture({ id: 'bot-crawler', slug: 'crawler', name: 'Crawler', avatar: { emoji: '🕷️' }, homeSessionId: undefined })
  return {
    ...base,
    sandbox,
    spec: { ...base.spec, name: 'Crawler', avatar: { emoji: '🕷️' }, computer: { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e', ...(gui ? { gui: true } : {}) } },
  }
}

export const MAIN_BOT_FIXTURE = botFixture({
  id: 'bot-main',
  slug: 'superbot',
  name: 'SuperBot',
  description: 'Your main bot. Ask it to create and manage your other bots.',
  avatar: { emoji: '🤖' },
  isMain: true,
  homePath: '/Users/me/.superone/bots/bot-main',
  homeSessionId: 'home-main',
})
