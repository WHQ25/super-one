import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionAgentLaunchProposal } from '@superone/shared/agent-types'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { BOT_WORK_PROTOCOL, botLaunchParent, botWorkProtocol, prepareBotLaunches } from './bot-work'
import type { BotRow } from '../db-bots'
import type { BotService } from './bot-service'

let root: string
let repo: string
let bot: BotRow

const launch = (config: SessionAgentLaunchProposal['config'], extra: Partial<SessionAgentLaunchProposal> = {}): SessionAgentLaunchProposal => ({
  launchId: 'l1', agentId: 'claude-base', title: 'Fixer', summary: 'fix', config, ...extra,
} as SessionAgentLaunchProposal)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-work-'))
  repo = join(root, 'app')
  execFileSync('git', ['init', '-b', 'main', repo])
  execFileSync('git', ['-C', repo, 'config', 'user.email', 't@example.com'])
  execFileSync('git', ['-C', repo, 'config', 'user.name', 't'])
  writeFileSync(join(repo, 'README.md'), 'hi\n')
  execFileSync('git', ['-C', repo, 'add', '.'])
  execFileSync('git', ['-C', repo, 'commit', '-m', 'init'])
  const home = join(root, 'bots', 'b1')
  mkdirSync(home, { recursive: true })
  bot = {
    id: 'b1', slug: 'ci', name: 'CI', isMain: false, homePath: home, homeProjectId: 'p', pausedAt: null, reviewEnabled: true, createdAt: '', updatedAt: '',
    spec: { version: 1, name: 'CI', description: 'ci', runtime: { harnessId: 'claude', permissionMode: 'acceptEdits' }, computer: { kind: 'host' }, projects: [{ remote: 'git@github.com:acme/app.git', path: repo }] },
  }
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('work sessions in the bot\'s environment', () => {
  it('runs in BOT_HOME by default and caps the permission mode at the bot\'s', async () => {
    const [prepared] = await prepareBotLaunches(bot, [launch({ permissionMode: 'bypassPermissions' })])
    expect(prepared!.config).toMatchObject({ cwd: bot.homePath, permissionMode: 'acceptEdits' })
    const [lower] = await prepareBotLaunches(bot, [launch({ permissionMode: 'plan' })])
    expect(lower!.config.permissionMode).toBe('plan')
  })

  it('turns one of the bot\'s repositories into a checkout of its own', async () => {
    const [prepared] = await prepareBotLaunches(bot, [launch({ cwd: repo })])
    expect(prepared!.config.cwd!.startsWith(join(bot.homePath!, 'projects'))).toBe(true)
    expect(execFileSync('git', ['-C', prepared!.config.cwd!, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()).toBe('bot/ci/fixer')
  })

  it('refuses the user\'s other folders, other machines, links and worktree requests', async () => {
    await expect(prepareBotLaunches(bot, [launch({ cwd: root })])).rejects.toThrow('not one of this bot\'s repositories')
    await expect(prepareBotLaunches({ ...bot, pausedAt: '2026-01-01T00:00:00.000Z' }, [launch({ cwd: repo })])).rejects.toThrow('CI is paused, so it starts no work sessions')
    await expect(prepareBotLaunches(bot, [launch({ remote: { environmentId: 'e' } } as never)])).rejects.toThrow('own computer')
    await expect(prepareBotLaunches(bot, [launch({}, { mode: 'link' })])).rejects.toThrow('does not link')
    await expect(prepareBotLaunches(bot, [launch({ worktree: { enabled: true } } as never)])).rejects.toThrow('host makes your checkout')
  })

  it('only the bot\'s own sessions launch work sessions', () => {
    const bots = (owner: unknown) => ({ isEnabled: () => true, sessionBot: () => owner }) as unknown as BotService
    expect(botLaunchParent(bots({ bot, role: 'home' }), 's')).toBe(bot)
    expect(botLaunchParent(bots({ bot, role: 'work' }), 's')).toBeNull()
    expect(botLaunchParent(bots({ bot, role: 'home', review: true }), 's')).toBeNull()
    expect(botLaunchParent(null, 's')).toBeNull()
  })

  it('preserves the checkout workflow without restrictive push or merge rules', () => {
    const joined = BOT_WORK_PROTOCOL.join('\n')
    expect(joined).toContain('bot/<you>/<topic>')
    expect(joined).toContain('session_collab_request')
    expect(joined).not.toContain('pull request')
    expect(joined).not.toContain('push only bot/')
    expect(joined).not.toContain('Never force-push')
  })

  it('instructs the bot to parallelize independent work sessions', () => {
    const parallelRule = BOT_WORK_PROTOCOL.find((line) => line.includes('Parallelize independent work'))
    expect(parallelRule).toBeDefined()
    expect(parallelRule).toContain('session_collab_request')
  })

  it('strips additionalDirectories from worker launch configs', async () => {
    const [prepared] = await prepareBotLaunches(bot, [launch({ cwd: repo, additionalDirectories: ['/etc', repo] } as never)])
    expect('additionalDirectories' in prepared!.config).toBe(false)
    expect(prepared!.config.cwd!.startsWith(join(bot.homePath!, 'projects'))).toBe(true)
  })

  it('builds role-aware work protocols for home, run and room sessions', () => {
    const mainHome = botWorkProtocol({ isMain: true, role: 'home' }).join('\n')
    expect(mainHome).toContain('directly inspect and edit added project main worktrees')
    expect(mainHome).toContain('Worker sessions started via session_collab_request still cannot edit the main worktree directly')
    expect(mainHome).toContain('Parallelize independent work')

    const botHomeWithProjects = botWorkProtocol({ isMain: false, role: 'home', projectPaths: ['/repos/a', '/repos/b'] }).join('\n')
    expect(botHomeWithProjects).toContain('/repos/a, /repos/b')
    expect(botHomeWithProjects).toContain('direct small, focused edits without starting a work session')
    expect(botHomeWithProjects).toContain('Parallelize independent work')

    expect(botWorkProtocol({ isMain: false, role: 'home', projectPaths: [] })).toEqual(BOT_WORK_PROTOCOL)
    expect(botWorkProtocol({ isMain: true, role: 'run', projectPaths: ['/repos/a'] })).toEqual(BOT_WORK_PROTOCOL)
    expect(botWorkProtocol({ isMain: false, role: 'room', projectPaths: ['/repos/a'] })).toEqual(BOT_WORK_PROTOCOL)
  })
})
