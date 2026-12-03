import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionAgentLaunchProposal } from '@superone/shared/agent-types'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { BOT_WORK_PROTOCOL, botLaunchParent, botWorkProtocol, prepareBotLaunches as prepare, type BotLaunchWorker } from './bot-work'
import type { BotRow } from '../db/db-bots'
import type { BotService } from './bot-service'

let root: string
let repo: string
let bot: BotRow

const launch = (config: SessionAgentLaunchProposal['config'], extra: Partial<SessionAgentLaunchProposal> = {}): SessionAgentLaunchProposal => ({
  launchId: 'l1', agentId: 'claude-base', title: 'Fixer', summary: 'fix', config, ...extra,
} as SessionAgentLaunchProposal)

/** A Claude work session whose mode, when the launch names one, is the bot's own request. */
const prepareBotLaunches = (owner: BotRow, launches: SessionAgentLaunchProposal[], worker: Partial<BotLaunchWorker> = {}) =>
  prepare(owner, launches, launches.map((item) => ({ harnessId: 'claude', requested: item.config.permissionMode, ...worker })))

const runtime = (next: NonNullable<BotRow['spec']>['runtime']): BotRow => ({ ...bot, spec: { ...bot.spec!, runtime: next } })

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

  it('starts in auto when the bot names no mode, whatever the profile or the user\'s defaults say', async () => {
    const auto = runtime({ harnessId: 'claude' })
    // `default` from a profile would stop the session for every approval; `bypassPermissions` is not the bot's to take.
    for (const fromDefaults of ['default', 'bypassPermissions'] as const) {
      const [prepared] = await prepareBotLaunches(auto, [launch({ permissionMode: fromDefaults })], { requested: undefined })
      expect(prepared!.config.permissionMode).toBe('auto')
    }
    // Never above the bot's own mode.
    const [capped] = await prepareBotLaunches(bot, [launch({})])
    expect(capped!.config.permissionMode).toBe('acceptEdits')
  })

  it('holds a bot whose harness has no auto mode to that harness\'s default', async () => {
    for (const harnessId of ['cursor', 'dsh', 'opencode'] as const) {
      const [prepared] = await prepareBotLaunches(runtime({ harnessId }), [launch({ permissionMode: 'bypassPermissions' })])
      expect(prepared!.config.permissionMode).toBe('default')
    }
  })

  it('says the mode in the work session\'s own harness, and gives Codex the preset of that mode', async () => {
    const auto = runtime({ harnessId: 'claude' })
    // Codex runs on the preset: one taken from the request or the user's default would bypass the cap.
    const codex = { harnessId: 'codex' as const }
    const [asked] = await prepareBotLaunches(auto, [launch({ permissionMode: 'bypassPermissions', codexPermissionPreset: 'full-access' })], codex)
    expect(asked!.config).toMatchObject({ permissionMode: 'auto', codexPermissionPreset: 'auto-review' })
    const [byDefault] = await prepareBotLaunches(auto, [launch({ permissionMode: 'bypassPermissions', codexPermissionPreset: 'full-access' })], { ...codex, requested: undefined })
    expect(byDefault!.config).toMatchObject({ permissionMode: 'auto', codexPermissionPreset: 'auto-review' })
    const [edits] = await prepareBotLaunches(bot, [launch({})], codex)
    expect(edits!.config).toMatchObject({ permissionMode: 'default', codexPermissionPreset: 'default' })
    const [full] = await prepareBotLaunches(runtime({ harnessId: 'claude', permissionMode: 'bypassPermissions' }), [launch({ permissionMode: 'bypassPermissions' })], codex)
    expect(full!.config).toMatchObject({ permissionMode: 'bypassPermissions', codexPermissionPreset: 'full-access' })

    const [cursor] = await prepareBotLaunches(auto, [launch({})], { harnessId: 'cursor' })
    expect(cursor!.config.permissionMode).toBe('agent')
    expect(cursor!.config).not.toHaveProperty('codexPermissionPreset')
    // OpenCode has no modes: its own configuration decides.
    const [opencode] = await prepareBotLaunches(auto, [launch({ permissionMode: 'bypassPermissions' })], { harnessId: 'opencode' })
    expect(opencode!.config.permissionMode).toBe('default')
    // Nothing on Codex stays within plan.
    await expect(prepareBotLaunches(runtime({ harnessId: 'claude', permissionMode: 'plan' }), [launch({})], codex)).rejects.toThrow(/codex has no permission mode within plan, the most CI may use/)
  })

  it('runs in the bot\'s harness sandbox where the work session\'s harness has one', async () => {
    const sandboxed = runtime({ harnessId: 'claude', sandboxMode: 'auto' })
    const [same] = await prepareBotLaunches(sandboxed, [launch({ sandboxMode: 'off' })])
    expect(same!.config.sandboxMode).toBe('auto')
    const [cursor] = await prepareBotLaunches(sandboxed, [launch({ sandboxMode: 'off' })], { harnessId: 'cursor' })
    expect(cursor!.config.sandboxMode).toBe('on')
    // Codex has no sandbox switch; its presets below full access sandbox it.
    const [codex] = await prepareBotLaunches(sandboxed, [launch({ sandboxMode: 'off' })], { harnessId: 'codex' })
    expect(codex!.config).not.toHaveProperty('sandboxMode')
  })

  it('lets a launch turn the sandbox on, never off', async () => {
    // No setting of its own: the bot's sessions start on the platform's default, and so do its work sessions.
    const [asksOff] = await prepareBotLaunches(bot, [launch({ sandboxMode: 'off' })])
    expect(asksOff!.config).not.toHaveProperty('sandboxMode')
    // The user's default for that agent being off does not turn it off either: the bot's own runs ignore that default.
    const [defaultOff] = await prepareBotLaunches(bot, [launch({ sandboxMode: 'off' })], { sandboxMode: 'off' })
    expect(defaultOff!.config).not.toHaveProperty('sandboxMode')
    const [asksOn] = await prepareBotLaunches(bot, [launch({ sandboxMode: 'off' })], { sandboxMode: 'on' })
    expect(asksOn!.config.sandboxMode).toBe('on')
    // Only a bot set to run outside the sandbox starts work sessions outside it.
    const open = runtime({ harnessId: 'claude', sandboxMode: 'off' })
    const [off] = await prepareBotLaunches(open, [launch({})])
    expect(off!.config.sandboxMode).toBe('off')
    const [stricter] = await prepareBotLaunches(open, [launch({})], { sandboxMode: 'auto' })
    expect(stricter!.config.sandboxMode).toBe('auto')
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

  it('instructs the bot to settle finished worker sessions with session_cleanup rather than detaching', () => {
    const joined = BOT_WORK_PROTOCOL.join('\n')
    expect(joined).toContain('session_cleanup')
    expect(joined).toContain('do not use `session_collab_detach` for cleanup')
  })

  it('strips additionalDirectories from worker launch configs', async () => {
    const [prepared] = await prepareBotLaunches(bot, [launch({ cwd: repo, additionalDirectories: ['/etc', repo] } as never)])
    expect('additionalDirectories' in prepared!.config).toBe(false)
    expect(prepared!.config.cwd!.startsWith(join(bot.homePath!, 'projects'))).toBe(true)
  })

  it('builds role-aware work protocols for home, run and room sessions', () => {
    const mainHome = botWorkProtocol({ isMain: true, role: 'home' }).join('\n')
    expect(mainHome).toContain('Delegate longer or heavier tasks to worker sessions')
    expect(mainHome).toContain('directly inspect and edit added project main worktrees')
    expect(mainHome).toContain('Worker sessions started via session_collab_request still cannot edit the main worktree directly')
    expect(mainHome).toContain('Parallelize independent work')

    const botHomeWithProjects = botWorkProtocol({ isMain: false, role: 'home', projectPaths: ['/repos/a', '/repos/b'] }).join('\n')
    expect(botHomeWithProjects).toContain('Delegate longer or heavier tasks to worker sessions')
    expect(botHomeWithProjects).toContain('/repos/a, /repos/b')
    expect(botHomeWithProjects).toContain('direct small, focused edits without starting a work session')
    expect(botHomeWithProjects).toContain('Parallelize independent work')

    expect(botWorkProtocol({ isMain: false, role: 'home', projectPaths: [] })).toEqual(BOT_WORK_PROTOCOL)
    expect(botWorkProtocol({ isMain: true, role: 'run', projectPaths: ['/repos/a'] })).toEqual(BOT_WORK_PROTOCOL)
    expect(botWorkProtocol({ isMain: false, role: 'room', projectPaths: ['/repos/a'] })).toEqual(BOT_WORK_PROTOCOL)

    const mainVoice = botWorkProtocol({ isMain: true, role: 'voice' }).join('\n')
    expect(mainVoice).toContain('Delegate longer or heavier tasks to worker sessions')
    expect(mainVoice).toContain('directly inspect and edit added project main worktrees')
  })
})
