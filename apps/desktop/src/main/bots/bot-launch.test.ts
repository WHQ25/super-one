import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { botSharedDir } from '@superone/runtime/fs/bot-home'
import type { BotRow } from '../db-bots'
import { botAdditionalDirectories, buildBotLaunch } from './bot-launch'

let root: string
let superoneHome: string
let botHome: string
let repoA: string
let repoB: string
let repoC: string

function makeBot(overrides: Partial<BotRow> = {}): BotRow {
  return {
    id: 'b1',
    slug: 'helper',
    name: 'Helper',
    isMain: false,
    homePath: botHome,
    homeProjectId: 'p1',
    pausedAt: null,
    reviewEnabled: true,
    createdAt: '',
    updatedAt: '',
    spec: {
      version: 1,
      name: 'Helper',
      description: 'helper bot',
      runtime: { harnessId: 'claude', permissionMode: 'acceptEdits' },
      computer: { kind: 'host' },
      projects: [
        { remote: 'git@github.com:acme/a.git', path: repoA },
        { remote: 'git@github.com:acme/missing.git', path: join(root, 'missing-repo') },
      ],
    },
    ...overrides,
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-launch-'))
  superoneHome = join(root, 'superone')
  botHome = join(superoneHome, 'bots', 'b1')
  repoA = join(root, 'repo-a')
  repoB = join(root, 'repo-b')
  repoC = join(root, 'repo-c')
  mkdirSync(botHome, { recursive: true })
  mkdirSync(repoA, { recursive: true })
  mkdirSync(repoB, { recursive: true })
  mkdirSync(repoC, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('botAdditionalDirectories and buildBotLaunch', () => {
  it('grants host home sessions access to existing bot project dirs and deduplicates main project paths', () => {
    const shared = botSharedDir(superoneHome)
    const bot = makeBot()
    expect(
      botAdditionalDirectories({
        bot,
        role: 'home',
        superoneHome,
        mainProjectPaths: [repoB],
      }),
    ).toEqual([botHome, shared, repoA])

    const mainBot = makeBot({ isMain: true })
    expect(
      botAdditionalDirectories({
        bot: mainBot,
        role: 'home',
        superoneHome,
        mainProjectPaths: [repoA, repoB, join(root, 'missing-main'), repoC, repoB],
      }),
    ).toEqual([botHome, shared, repoA, repoB, repoC])
  })

  it('restricts work, run, room, review, and non-host sessions to home and shared dirs', () => {
    const shared = botSharedDir(superoneHome)
    const mainBot = makeBot({ isMain: true })
    for (const role of ['work', 'run', 'room'] as const) {
      expect(
        botAdditionalDirectories({
          bot: mainBot,
          role,
          superoneHome,
          mainProjectPaths: [repoB],
        }),
      ).toEqual([botHome, shared])
    }
    expect(
      botAdditionalDirectories({
        bot: mainBot,
        role: 'home',
        review: true,
        superoneHome,
        mainProjectPaths: [repoB],
      }),
    ).toEqual([botHome, shared])

    const remoteBot = makeBot({
      isMain: true,
      spec: {
        ...makeBot().spec!,
        computer: { kind: 'remote', environmentId: 'node-1' },
      },
    })
    expect(
      botAdditionalDirectories({
        bot: remoteBot,
        role: 'home',
        superoneHome,
        mainProjectPaths: [repoB],
      }),
    ).toEqual([botHome, shared])
  })

  it('builds role-aware systemPromptAppend and worker boundary', () => {
    const workLaunch = buildBotLaunch({
      bot: makeBot({ isMain: true }),
      role: 'work',
      superoneHome,
      mainProjectPaths: [repoB],
    })
    expect(workLaunch?.systemPromptAppend).toContain('<superone-bot-work>')
    expect(workLaunch?.systemPromptAppend).toContain('never edit or commit directly inside the user\'s main repository worktree')
    expect(workLaunch?.additionalDirectories).toEqual([botHome, botSharedDir(superoneHome)])

    const homeLaunch = buildBotLaunch({
      bot: makeBot(),
      role: 'home',
      superoneHome,
    })
    expect(homeLaunch?.systemPromptAppend).toContain(repoA)
    expect(homeLaunch?.systemPromptAppend).toContain('direct small, focused edits')
    expect(homeLaunch?.additionalDirectories).toEqual([botHome, botSharedDir(superoneHome), repoA])

    const reviewLaunch = buildBotLaunch({
      bot: makeBot(),
      role: 'home',
      review: true,
      superoneHome,
    })
    expect(reviewLaunch?.systemPromptAppend).toBe(homeLaunch?.systemPromptAppend)
    expect(reviewLaunch?.additionalDirectories).toEqual([botHome, botSharedDir(superoneHome)])
    expect(reviewLaunch?.unattended).toBe(true)
  })
})
