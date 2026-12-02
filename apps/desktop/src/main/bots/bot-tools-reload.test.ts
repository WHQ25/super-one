import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage, HarnessId, McpServerInfo } from '@superone/shared/agent-types'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../superone-home', () => ({ projectSuperoneHome: (root: string) => join(root, '.superone') }))
vi.mock('../session/control-context', () => ({ runHostReaction: (fn: () => unknown) => fn() }))

import { ensureBotSkillsLink } from '@superone/runtime/fs/bot-home'
import { BotToolsReloader } from './bot-tools-reload'

let root: string
let home: string
let previousHome: string | undefined

function writeMcp(servers: Record<string, unknown>): void {
  writeFileSync(join(home, '.mcp.json'), JSON.stringify({ mcpServers: servers }), 'utf8')
}

function writeApp(appId: string, version = '1'): void {
  const dir = join(home, '.superone', 'apps', appId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ appId, name: appId, main: 'main.js', version }), 'utf8')
  writeFileSync(join(dir, 'main.js'), `export const v = "${version}"`, 'utf8')
}

function writeSkill(name: string): void {
  const dir = join(home, '.agents', 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `# ${name}`, 'utf8')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-tools-reload-'))
  home = join(root, 'bots', 'b1')
  mkdirSync(home, { recursive: true })
  ensureBotSkillsLink(home)
  previousHome = process.env.HOME
  process.env.HOME = join(root, 'user-home')
  mkdirSync(process.env.HOME, { recursive: true })
})

afterEach(() => {
  process.env.HOME = previousHome
  rmSync(root, { recursive: true, force: true })
})

function makeSession(id: string, opts: {
  streaming?: boolean
  mcpStatuses?: McpServerInfo[]
  reloadMcpServers?: () => Promise<void>
  reloadSkills?: () => Promise<void>
} = {}) {
  const appended: ChatMessage[] = []
  return {
    id,
    projectPath: home,
    cwd: home,
    appended,
    markNeedsRebuild: vi.fn(),
    rebuildNow: vi.fn(async () => {}),
    reloadMcpServers: opts.reloadMcpServers ?? vi.fn(async () => {}),
    reloadSkills: opts.reloadSkills ?? vi.fn(async () => {}),
    getMcpServerStatus: vi.fn(async () => opts.mcpStatuses ?? []),
    appendTranscriptMessage: (message: ChatMessage) => appended.push(message),
    admitTaskNotification: vi.fn(async () => {}),
    isStreaming: () => Boolean(opts.streaming),
  }
}

function makeReloader(
  sessionsMap: Map<string, ReturnType<typeof makeSession>>,
  harnessId: HarnessId = 'claude',
  extras: {
    syncMiniApps?: ReturnType<typeof vi.fn>
    disableClaudeMcp?: ReturnType<typeof vi.fn>
    invalidateProjectResources?: ReturnType<typeof vi.fn>
    resolveServerSecrets?: (botId: string, configs: Array<{ name: string; env?: Record<string, string>; headers?: Record<string, string> }>) => { missingSecretsByServer: Map<string, string[]> }
  } = {},
) {
  return new BotToolsReloader({
    bots: {
      sessionBot: (sid: string) =>
        sessionsMap.has(sid) ? { bot: { id: 'b1', homePath: home, spec: { runtime: { harnessId } } }, role: 'home' } : null,
    } as never,
    sessions: {
      getSession: (sid: string) => sessionsMap.get(sid) ?? null,
      forEachSession: (fn: (s: unknown) => void) => {
        for (const s of sessionsMap.values()) fn(s)
      },
      invalidateProjectResources: extras.invalidateProjectResources ?? vi.fn(),
    } as never,
    syncMiniApps: extras.syncMiniApps as never,
    disableClaudeMcp: extras.disableClaudeMcp as never,
    resolveServerSecrets: extras.resolveServerSecrets as never,
  })
}

describe('BotToolsReloader', () => {
  const idle = { type: 'status_change', status: 'idle' } as AgentEvent

  it('syncs mini-apps via Tier 0 without triggering markNeedsRebuild', async () => {
    const s1 = makeSession('s1')
    const syncMiniApps = vi.fn(async () => {})
    const reloader = makeReloader(new Map([['s1', s1]]), 'claude', { syncMiniApps })
    reloader.recordLaunch('s1', home, 'claude')

    writeApp('notes', '1')
    const res1 = await reloader.reloadForSession('s1', { midTurn: true })
    expect(res1.status).toBe('reloaded')
    expect(res1.mode).toBe('instant')
    expect(res1.added).toEqual(['app:notes'])
    expect(s1.markNeedsRebuild).not.toHaveBeenCalled()
    expect(syncMiniApps).toHaveBeenCalledWith({
      botHome: home,
      added: ['notes'],
      removed: [],
      changed: [],
      sessionIds: ['s1'],
    })

    writeApp('notes', '2')
    const res2 = await reloader.reloadForSession('s1', { midTurn: true })
    expect(res2.mode).toBe('instant')
    expect(res2.changedApps).toEqual(['notes'])
    expect(s1.markNeedsRebuild).not.toHaveBeenCalled()

    rmSync(join(home, '.superone', 'apps', 'notes'), { recursive: true, force: true })
    const res3 = await reloader.reloadForSession('s1', { midTurn: true })
    expect(res3.mode).toBe('instant')
    expect(res3.removed).toEqual(['app:notes'])
    expect(s1.markNeedsRebuild).not.toHaveBeenCalled()
  })

  it('does not double-reload at turn end after explicit live reload', async () => {
    const s1 = makeSession('s1', { mcpStatuses: [{ name: 'github', status: 'connected', tools: [{ name: 'search' }] }] })
    const reloader = makeReloader(new Map([['s1', s1]]), 'opencode')
    reloader.recordLaunch('s1', home, 'opencode')

    writeMcp({ github: { command: 'gh-mcp' } })
    const res = await reloader.reloadForSession('s1', { midTurn: true })
    expect(res.status).toBe('reloaded')
    expect(res.mode).toBe('live')
    expect(res.servers).toEqual([{ name: 'github', status: 'connected', tools: ['search'] }])
    expect(s1.reloadMcpServers).toHaveBeenCalledTimes(1)

    reloader.observe('s1', idle)
    await new Promise((r) => setTimeout(r, 20))
    expect(s1.reloadMcpServers).toHaveBeenCalledTimes(1)
    expect(s1.admitTaskNotification).not.toHaveBeenCalled()
  })

  it('defers rebuild until idle and delivers continueWith and verified statuses', async () => {
    const s1 = makeSession('s1', { mcpStatuses: [{ name: 'github', status: 'connected', tools: [{ name: 'issues' }] }] })
    const reloader = makeReloader(new Map([['s1', s1]]), 'acp-antigravity')
    reloader.recordLaunch('s1', home, 'acp-antigravity')

    writeMcp({ github: { command: 'gh-mcp' } })
    const mid = await reloader.reloadForSession('s1', { midTurn: true, continueWith: 'Run github issues search next' })
    expect(mid.status).toBe('pending_reload')
    expect(mid.mode).toBe('rebuild')
    expect(s1.markNeedsRebuild).not.toHaveBeenCalled()

    reloader.observe('s1', idle)
    await vi.waitFor(() => expect(s1.admitTaskNotification).toHaveBeenCalledTimes(1))
    expect(s1.markNeedsRebuild).toHaveBeenCalledTimes(1)
    expect(s1.rebuildNow).toHaveBeenCalledTimes(1)
    const wake = String(s1.admitTaskNotification.mock.calls[0]![0])
    expect(wake).toContain('github: connected')
    expect(wake).toContain('<continue-with>\nRun github issues search next\n</continue-with>')
  })

  it('reloads Claude MCP servers and skills live mid-turn and disables auto project MCP', async () => {
    const s1 = makeSession('s1', { mcpStatuses: [{ name: 'github', status: 'connected', tools: [{ name: 'issues' }] }] })
    const disableClaudeMcp = vi.fn()
    const reloader = makeReloader(new Map([['s1', s1]]), 'claude', { disableClaudeMcp })
    reloader.recordLaunch('s1', home, 'claude')

    writeMcp({ github: { command: 'gh-mcp' } })
    writeSkill('triage')
    const mid = await reloader.reloadForSession('s1', { midTurn: true })
    expect(mid.status).toBe('reloaded')
    expect(mid.mode).toBe('live')
    expect(disableClaudeMcp).toHaveBeenCalledWith(home, ['github'])
    expect(s1.reloadMcpServers).toHaveBeenCalledTimes(1)
    expect(s1.reloadSkills).toHaveBeenCalledTimes(1)
    expect(s1.markNeedsRebuild).not.toHaveBeenCalled()
  })

  it('stops auto-rebuilding after 2 consecutive failures on the same fingerprint', async () => {
    const s1 = makeSession('s1', { mcpStatuses: [{ name: 'broken', status: 'failed', error: 'ENOENT' }] })
    s1.rebuildNow = vi.fn(async () => { throw new Error('spawn failed') })
    const reloader = makeReloader(new Map([['s1', s1]]), 'acp-antigravity')
    reloader.recordLaunch('s1', home, 'acp-antigravity')

    writeMcp({ broken: { command: 'missing-bin' } })
    reloader.observe('s1', idle)
    await vi.waitFor(() => expect(s1.admitTaskNotification).toHaveBeenCalledTimes(1))

    reloader.observe('s1', idle)
    await vi.waitFor(() => expect(s1.admitTaskNotification).toHaveBeenCalledTimes(2))

    reloader.observe('s1', idle)
    await new Promise((r) => setTimeout(r, 20))
    expect(s1.admitTaskNotification).toHaveBeenCalledTimes(2)
    expect(s1.appended.at(-1)?.content[0]).toMatchObject({ text: 'Tools reload failed after repeated attempts' })
  })

  it('propagates reloads to idle siblings silently and leaves streaming siblings for their own idle', async () => {
    const s1 = makeSession('s1')
    const sIdle = makeSession('s-idle', { streaming: false })
    const sBusy = makeSession('s-busy', { streaming: true })
    const sessions = new Map([['s1', s1], ['s-idle', sIdle], ['s-busy', sBusy]])
    const invalidateProjectResources = vi.fn()
    const reloader = makeReloader(sessions, 'claude', { invalidateProjectResources })
    reloader.recordLaunch('s1', home, 'claude')
    reloader.recordLaunch('s-idle', home, 'claude')
    reloader.recordLaunch('s-busy', home, 'claude')

    writeSkill('triage')
    await reloader.reloadForSession('s1', { midTurn: true })
    expect(invalidateProjectResources).toHaveBeenCalledWith(home)
    expect(sIdle.reloadSkills).toHaveBeenCalledTimes(1)
    expect(sIdle.admitTaskNotification).not.toHaveBeenCalled()
    expect(sBusy.reloadSkills).not.toHaveBeenCalled()

    reloader.observe('s-busy', idle)
    await vi.waitFor(() => expect(sBusy.admitTaskNotification).toHaveBeenCalledTimes(1))
    expect(sBusy.reloadSkills).toHaveBeenCalledTimes(1)
  })

  it('reloads when a referenced secret is saved or rotated and omits missing-secret servers', async () => {
    const { setBotSecretRevisionResolver } = await import('./bot-tools-scope')
    let rev = 'gh=missing'
    setBotSecretRevisionResolver(() => rev)
    try {
      const s1 = makeSession('s1', { mcpStatuses: [{ name: 'github', status: 'connected', tools: [{ name: 'search' }] }] })
      const reloader = makeReloader(new Map([['s1', s1]]), 'claude')
      reloader.recordLaunch('s1', home, 'claude')

      writeMcp({ github: { command: 'gh-mcp', env: { TOKEN: '${superone:secret:gh}' } } })
      const first = await reloader.reloadForSession('s1', { midTurn: true })
      expect(first.status).toBe('reloaded')
      expect(s1.reloadMcpServers).toHaveBeenCalledTimes(1)

      rev = 'gh=100'
      const afterSave = await reloader.reloadForSession('s1', { midTurn: true })
      expect(afterSave.status).toBe('reloaded')
      expect(s1.reloadMcpServers).toHaveBeenCalledTimes(2)

      rev = 'gh=200'
      const afterRotate = await reloader.reloadForSession('s1', { midTurn: true })
      expect(afterRotate.status).toBe('reloaded')
      expect(s1.reloadMcpServers).toHaveBeenCalledTimes(3)
    } finally {
      setBotSecretRevisionResolver(null)
    }
  })

  it('coalesces concurrent reloads, keeps UI reloadBot silent, filters work sessions, and seals apps across retry', async () => {
    let releaseRebuild!: () => void
    const s1 = makeSession('s1')
    s1.rebuildNow = vi.fn(() => new Promise<void>((r) => { releaseRebuild = r }))
    const sWork = makeSession('s-work')
    const syncMiniApps = vi.fn(async () => {})
    const sessions = new Map([['s1', s1], ['s-work', sWork]])
    const reloader = new BotToolsReloader({
      bots: {
        sessionBot: (sid: string) =>
          sid === 's1'
            ? { bot: { id: 'b1', homePath: home, spec: { runtime: { harnessId: 'acp-antigravity' } } }, role: 'home' }
            : sid === 's-work'
              ? { bot: { id: 'b1', homePath: home, spec: { runtime: { harnessId: 'acp-antigravity' } } }, role: 'work' }
              : null,
      } as never,
      sessions: {
        getSession: (sid: string) => sessions.get(sid) ?? null,
        forEachSession: (fn: (s: unknown) => void) => { for (const s of sessions.values()) fn(s) },
      } as never,
      syncMiniApps: syncMiniApps as never,
    })
    reloader.recordLaunch('s1', home, 'acp-antigravity')
    reloader.recordLaunch('s-work', home, 'acp-antigravity')

    writeMcp({ github: { command: 'gh-mcp' } })
    const p1 = reloader.reloadForSession('s1', { midTurn: false })
    const p2 = reloader.reloadForSession('s1', { midTurn: false })
    await vi.waitFor(() => expect(s1.rebuildNow).toHaveBeenCalledTimes(1))
    releaseRebuild()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual(r2)
    expect(s1.admitTaskNotification).toHaveBeenCalledTimes(1)

    const { reloadedSessions } = await reloader.reloadBot('b1')
    expect(reloadedSessions).toBe(1)
    expect(sWork.markNeedsRebuild).not.toHaveBeenCalled()
    expect(s1.admitTaskNotification).toHaveBeenCalledTimes(1)

    writeApp('dash', '1')
    writeMcp({ github: { command: 'gh-mcp' }, broken: { command: 'bad' } })
    s1.rebuildNow = vi.fn(async () => { throw new Error('boom') })
    await reloader.reloadForSession('s1', { midTurn: false })
    expect(syncMiniApps).toHaveBeenCalledTimes(1)
    await reloader.reloadForSession('s1', { midTurn: false })
    expect(syncMiniApps).toHaveBeenCalledTimes(1)
  })

  it('defers failed mid-turn live reload to pending_reload and reports unsupported args secret refs', async () => {
    const s1 = makeSession('s1', {
      reloadMcpServers: vi.fn(async () => { throw new Error('live sync failed') }),
    })
    const disableClaudeMcp = vi.fn()
    writeMcp({
      existing: { command: 'ex-mcp' },
    })
    const reloader = makeReloader(new Map([['s1', s1]]), 'claude', { disableClaudeMcp })
    reloader.recordLaunch('s1', home, 'claude')
    expect(disableClaudeMcp).toHaveBeenCalledWith(home, ['existing'])

    writeMcp({
      existing: { command: 'ex-mcp' },
      argbot: { command: 'arg-mcp', args: ['--tok', '${superone:secret:gh}'] },
    })
    const mid = await reloader.reloadForSession('s1', {
      midTurn: true,
      continueWith: 'Resume after rebuild',
    })
    expect(mid.status).toBe('pending_reload')
    expect(mid.mode).toBe('rebuild')
    expect(s1.markNeedsRebuild).not.toHaveBeenCalled()
    expect(s1.rebuildNow).not.toHaveBeenCalled()

    const probed = await reloader.probeBotServers('b1', home, 'claude')
    expect(probed.find((s) => s.name === 'argbot')?.error).toContain('env and headers, not args')

    reloader.observe('s1', idle)
    await vi.waitFor(() => expect(s1.rebuildNow).toHaveBeenCalledTimes(1))
    expect(String(s1.admitTaskNotification.mock.calls[0]![0])).toContain('Resume after rebuild')
  })
})
