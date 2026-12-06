import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { createBotCheckout, isBotCheckoutPath, listBotCheckoutPaths, removeBotCheckout } from './bot-checkouts'
import type { BotRow } from '../db/db-bots'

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

  it('gives every task a branch and checkout of its own, keeping the earlier one\'s work', async () => {
    const first = await createBotCheckout(bot, { target: repo, topic: '修复登录' })
    expect(first.branch).toBe('bot/ci/work')
    writeFileSync(join(first.path, 'wip.txt'), 'uncommitted\n')
    writeFileSync(join(first.path, 'done.txt'), 'committed\n')
    git(first.path, ['add', 'done.txt'])
    git(first.path, ['commit', '-m', 'unpushed'])
    const second = await createBotCheckout(bot, { target: repo, topic: '更新文档' })
    expect(second.branch).toBe('bot/ci/work-2')
    expect(second.path).not.toBe(first.path)
    expect(existsSync(join(first.path, 'wip.txt'))).toBe(true)
    expect(git(repo, ['log', '--format=%s', 'bot/ci/work', '-1'])).toBe('unpushed')
    const third = await createBotCheckout(bot, { target: repo, topic: 'Work' })
    expect(third.branch).toBe('bot/ci/work-3')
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

  it('allows the main bot to check out any valid git repository on this machine without listing it', async () => {
    const extraRepo = join(root, 'extra-repo')
    execFileSync('git', ['init', '-b', 'main', extraRepo])
    git(extraRepo, ['config', 'user.email', 't@example.com'])
    git(extraRepo, ['config', 'user.name', 't'])
    git(extraRepo, ['remote', 'add', 'origin', 'git@github.com:acme/extra.git'])
    mkdirSync(join(extraRepo, 'packages', 'ui'), { recursive: true })
    writeFileSync(join(extraRepo, 'packages', 'ui', 'index.ts'), 'export {}\n')
    git(extraRepo, ['add', '.'])
    git(extraRepo, ['commit', '-m', 'init'])

    const mainBot: BotRow = {
      ...bot,
      id: 'main-1',
      slug: 'superbot',
      name: 'SuperBot',
      isMain: true,
      homePath: join(root, 'bots', 'main-1'),
      spec: { version: 1, name: 'SuperBot', description: 'main', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } },
    }

    const checkout = await createBotCheckout(mainBot, { target: join(extraRepo, 'packages', 'ui'), topic: 'add-feature' })
    // git rev-parse --show-toplevel returns the physical path. On macOS that is
    // /private/var while tmpdir() is the /var symlink.
    expect(realpathSync(checkout.project.path)).toBe(realpathSync(extraRepo))
    expect(checkout.project.remote).toBe('git@github.com:acme/extra.git')
    expect(checkout.branch).toBe('bot/superbot/add-feature')
    expect(existsSync(checkout.path)).toBe(true)

    const localOnlyRepo = join(root, 'local-only')
    execFileSync('git', ['init', '-b', 'main', localOnlyRepo])
    git(localOnlyRepo, ['config', 'user.email', 't@example.com'])
    git(localOnlyRepo, ['config', 'user.name', 't'])
    writeFileSync(join(localOnlyRepo, 'README.md'), 'local\n')
    git(localOnlyRepo, ['add', '.'])
    git(localOnlyRepo, ['commit', '-m', 'init'])

    const localCheckout = await createBotCheckout(mainBot, { target: localOnlyRepo, topic: 'local-fix' })
    expect(realpathSync(localCheckout.project.path)).toBe(realpathSync(localOnlyRepo))
    expect(realpathSync(localCheckout.project.remote)).toBe(realpathSync(localOnlyRepo))

    const notGit = join(root, 'not-git')
    mkdirSync(notGit, { recursive: true })
    await expect(createBotCheckout(mainBot, { target: notGit, topic: 'x' })).rejects.toThrow('not a git repository')
    await expect(createBotCheckout(mainBot, { target: join(root, 'missing'), topic: 'x' })).rejects.toThrow('not a git repository')
  })
})
