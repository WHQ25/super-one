import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { botMachineDir, botMachineFile, botSharedDir } from '@superone/runtime/fs/bot-home'
import type { BotRow } from '../db/db-bots'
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
  it('grants host home and voice sessions access to existing bot project dirs and deduplicates main project paths', () => {
    const shared = botSharedDir(superoneHome)
    const machine = botMachineDir(superoneHome, { kind: 'host' })
    const bot = makeBot()
    for (const role of ['home', 'voice'] as const) {
      expect(
        botAdditionalDirectories({
          bot,
          role,
          superoneHome,
          mainProjectPaths: [repoB],
        }),
      ).toEqual([botHome, shared, machine, repoA])
    }

    const mainBot = makeBot({ isMain: true })
    expect(
      botAdditionalDirectories({
        bot: mainBot,
        role: 'home',
        superoneHome,
        mainProjectPaths: [repoA, repoB, join(root, 'missing-main'), repoC, repoB],
      }),
    ).toEqual([botHome, shared, machine, repoA, repoB, repoC])
  })

  it('restricts work, run, room, review, and non-host sessions to home, shared, and machine dirs', () => {
    const shared = botSharedDir(superoneHome)
    const hostMachine = botMachineDir(superoneHome, { kind: 'host' })
    const mainBot = makeBot({ isMain: true })
    for (const role of ['work', 'run', 'room'] as const) {
      expect(
        botAdditionalDirectories({
          bot: mainBot,
          role,
          superoneHome,
          mainProjectPaths: [repoB],
        }),
      ).toEqual([botHome, shared, hostMachine])
    }
    expect(
      botAdditionalDirectories({
        bot: mainBot,
        role: 'home',
        review: true,
        superoneHome,
        mainProjectPaths: [repoB],
      }),
    ).toEqual([botHome, shared, hostMachine])

    const remoteComputer = { kind: 'remote' as const, environmentId: 'node-1' }
    const remoteBot = makeBot({
      isMain: true,
      spec: {
        ...makeBot().spec!,
        computer: remoteComputer,
      },
    })
    expect(
      botAdditionalDirectories({
        bot: remoteBot,
        role: 'home',
        superoneHome,
        mainProjectPaths: [repoB],
      }),
    ).toEqual([botHome, shared, botMachineDir(superoneHome, remoteComputer)])
  })

  it('builds role-aware systemPromptAppend and worker boundary', () => {
    const hostMachine = botMachineDir(superoneHome, { kind: 'host' })
    const workLaunch = buildBotLaunch({
      bot: makeBot({ isMain: true }),
      role: 'work',
      superoneHome,
      mainProjectPaths: [repoB],
    })
    expect(workLaunch?.systemPromptAppend).toContain('<superone-bot-work>')
    expect(workLaunch?.systemPromptAppend).toContain('never edit or commit directly inside the user\'s main repository worktree')
    expect(workLaunch?.additionalDirectories).toEqual([botHome, botSharedDir(superoneHome), hostMachine])

    const homeLaunch = buildBotLaunch({
      bot: makeBot(),
      role: 'home',
      superoneHome,
    })
    const machineFile = botMachineFile(superoneHome, { kind: 'host' })
    expect(existsSync(machineFile)).toBe(true)
    expect(homeLaunch?.systemPromptAppend).toContain(machineFile)
    expect(homeLaunch?.systemPromptAppend).toContain('<machine>')
    expect(homeLaunch?.systemPromptAppend).toContain(repoA)
    expect(homeLaunch?.systemPromptAppend).toContain('direct small, focused edits')
    expect(homeLaunch?.additionalDirectories).toEqual([botHome, botSharedDir(superoneHome), hostMachine, repoA])

    const reviewLaunch = buildBotLaunch({
      bot: makeBot(),
      role: 'home',
      review: true,
      superoneHome,
    })
    expect(reviewLaunch?.systemPromptAppend).toBe(homeLaunch?.systemPromptAppend)
    expect(reviewLaunch?.additionalDirectories).toEqual([botHome, botSharedDir(superoneHome), hostMachine])
    expect(reviewLaunch?.unattended).toBe(true)

    const voiceLaunch = buildBotLaunch({
      bot: makeBot({ isMain: true }),
      role: 'voice',
      superoneHome,
      mainProjectPaths: [repoB],
    })
    expect(voiceLaunch?.systemPromptAppend).toContain('live voice call')
    expect(voiceLaunch?.systemPromptAppend).toContain('bot_apply')
    expect(voiceLaunch?.additionalDirectories).toEqual([botHome, botSharedDir(superoneHome), hostMachine, repoA, repoB])

    const homeWorkLaunch = buildBotLaunch({
      bot: makeBot(),
      role: 'work',
      sessionProjectPath: botHome,
      superoneHome,
      memoryIndex: () => '## Index\n- memory/prefs.md',
    })
    expect(homeWorkLaunch?.systemPromptAppend).toContain('<superone-bot>')
    expect(homeWorkLaunch?.systemPromptAppend).toContain('<machine>')
    expect(homeWorkLaunch?.systemPromptAppend).toContain('memory/prefs.md')
    expect(homeWorkLaunch?.systemPromptAppend).toContain('bot_behavior')
    expect(homeWorkLaunch?.systemPromptAppend).toContain('<superone-bot-work>')

    const checkoutWorkLaunch = buildBotLaunch({
      bot: makeBot(),
      role: 'work',
      sessionProjectPath: repoA,
      superoneHome,
      memoryIndex: () => '## Index\n- memory/prefs.md',
    })
    expect(checkoutWorkLaunch?.systemPromptAppend).toContain('<superone-bot-work>')
    expect(checkoutWorkLaunch?.systemPromptAppend).not.toContain('<superone-bot>')
  })
})
