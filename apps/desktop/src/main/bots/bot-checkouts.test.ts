import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { createBotCheckout, isBotCheckoutPath, listBotCheckoutPaths, removeBotCheckout } from './bot-checkouts'
import type { BotRow } from '../db-bots'

const git = (cwd: string, args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()

let root: string
let repo: string
let bot: BotRow

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-checkouts-'))
  repo = join(root, 'app')
  execFileSync('git', ['init', '-b', 'main', repo])
  git(repo, ['config', 'user.email', 't@example.com'])
  git(repo, ['config', 'user.name', 't'])
  writeFileSync(join(repo, 'README.md'), 'hi\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'init'])
  bot = {
    id: 'b1', slug: 'ci', name: 'CI', isMain: false, homePath: join(root, 'bots', 'b1'), homeProjectId: 'p', pausedAt: null, reviewEnabled: true, createdAt: '', updatedAt: '',
    spec: { version: 1, name: 'CI', description: 'ci', runtime: { harnessId: 'claude' }, computer: { kind: 'host' }, projects: [{ remote: 'git@github.com:acme/app.git', path: repo }] },
  }
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('bot checkouts', () => {
  it('commits on its own branch in its own checkout, leaving the user\'s tree and branch alone', async () => {
    writeFileSync(join(repo, 'wip.txt'), 'user work\n')
    const checkout = await createBotCheckout(bot, { target: repo, topic: 'Fix flaky test' })
    expect(checkout.branch).toBe('bot/ci/fix-flaky-test')
    expect(checkout.path.startsWith(join(bot.homePath!, 'projects'))).toBe(true)
    writeFileSync(join(checkout.path, 'fix.txt'), 'fix\n')
    git(checkout.path, ['add', 'fix.txt'])
    git(checkout.path, ['commit', '-m', 'fix'])
    expect(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main')
    expect(git(repo, ['status', '--porcelain'])).toBe('?? wip.txt')
    expect(git(repo, ['log', '--format=%s', 'bot/ci/fix-flaky-test', '-1'])).toBe('fix')
    expect(listBotCheckoutPaths(bot)).toEqual([checkout.path])
    expect(isBotCheckoutPath(bot, join(checkout.path, 'src'))).toBe(true)
    await removeBotCheckout(bot, checkout.path)
    expect(existsSync(checkout.path)).toBe(false)
  })

  it('gives no checkout of a repository that is not on the bot\'s list', async () => {
    await expect(createBotCheckout(bot, { target: join(root, 'other'), topic: 'x' })).rejects.toThrow('not one of this bot\'s repositories')
    await expect(createBotCheckout(bot, { target: 'git@github.com:acme/other.git', topic: 'x' })).rejects.toThrow('not one of')
    await expect(removeBotCheckout(bot, repo)).rejects.toThrow('Not one of this bot')
  })

  it('finds the repository by its remote too', async () => {
    const checkout = await createBotCheckout(bot, { target: 'https://github.com/acme/app', topic: 'docs' })
    expect(checkout.project.path).toBe(repo)
  })
})
