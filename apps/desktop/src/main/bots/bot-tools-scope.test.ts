import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../superone-home', () => ({ projectSuperoneHome: (root: string) => join(root, '.superone') }))
vi.mock('../session/control-context', () => ({ runHostReaction: (fn: () => unknown) => fn() }))

import { ensureBotSkillsLink } from '@superone/runtime/fs/bot-home'
import { botMcpServersForSession, botSdkMcpServers, botToolInventory, botToolsFingerprint, copyBotMcpServers, setBotToolScopeResolver } from './bot-tools-scope'
import { BotToolsReloader } from './bot-tools-reload'

let root: string
let home: string
let previousHome: string | undefined

function writeMcp(servers: Record<string, unknown>): void {
  writeFileSync(join(home, '.mcp.json'), JSON.stringify({ mcpServers: servers }), 'utf8')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-tools-'))
  home = join(root, 'bots', 'b1')
  mkdirSync(home, { recursive: true })
  ensureBotSkillsLink(home)
  previousHome = process.env.HOME
  process.env.HOME = join(root, 'user-home')
  mkdirSync(process.env.HOME, { recursive: true })
})
afterEach(() => {
  process.env.HOME = previousHome
  setBotToolScopeResolver(null)
  rmSync(root, { recursive: true, force: true })
})

describe('a bot\'s own tools', () => {
  it('lists the servers, skills and apps in its home and hands Claude its servers at launch', () => {
    writeMcp({ github: { command: 'gh-mcp', args: ['--stdio'] }, sentry: { type: 'http', url: 'https://mcp.sentry.dev' } })
    mkdirSync(join(home, '.agents', 'skills', 'triage'), { recursive: true })
    mkdirSync(join(home, '.superone', 'apps', 'dash'), { recursive: true })
    expect(botToolInventory(home, 'claude')).toEqual({
      support: 'any-cwd',
      servers: [{ name: 'github', type: 'stdio', disabled: false }, { name: 'sentry', type: 'http', disabled: false }],
      skills: ['triage'],
      apps: ['dash'],
    })
    expect(botSdkMcpServers(home, 'claude')).toEqual({
      github: { type: 'stdio', command: 'gh-mcp', args: ['--stdio'] },
      sentry: { type: 'http', url: 'https://mcp.sentry.dev' },
    })
    expect(botSdkMcpServers(home, 'codex')).toEqual({})
    expect(botToolInventory(home, 'dsh').support).toBe('none')
    setBotToolScopeResolver((sessionId) => (sessionId === 'work' ? { home, harnessId: 'claude' } : null))
    expect(Object.keys(botMcpServersForSession('work'))).toEqual(['github', 'sentry'])
    expect(botMcpServersForSession('other-project-session')).toEqual({})
  })

  it('changes its fingerprint when a server or skill is added', () => {
    const before = botToolsFingerprint(home, 'claude')
    writeMcp({ github: { command: 'gh-mcp' } })
    const withServer = botToolsFingerprint(home, 'claude')
    expect(withServer).not.toBe(before)
    mkdirSync(join(home, '.agents', 'skills', 'triage'))
    writeFileSync(join(home, '.agents', 'skills', 'triage', 'SKILL.md'), '# triage')
    expect(botToolsFingerprint(home, 'claude')).not.toBe(withServer)
  })

  it('copies its servers to a new harness', () => {
    writeMcp({ github: { command: 'gh-mcp', args: ['--stdio'] } })
    expect(copyBotMcpServers(home, 'claude', 'codex')).toEqual(['github'])
    expect(botToolInventory(home, 'codex').servers.map((server) => server.name)).toEqual(['github'])
    expect(copyBotMcpServers(home, 'claude', 'codex')).toEqual([])
  })
})

describe('reload at turn end', () => {
  it('rebuilds, leaves a row and tells the bot what changed — once', async () => {
    const appended: ChatMessage[] = []
    const session = { markNeedsRebuild: vi.fn(), appendTranscriptMessage: (message: ChatMessage) => appended.push(message), admitTaskNotification: vi.fn(async () => {}) }
    const reloader = new BotToolsReloader({
      bots: { sessionBot: () => ({ bot: { id: 'b1', homePath: home, spec: { runtime: { harnessId: 'claude' } } }, role: 'home' }) } as never,
      sessions: { getSession: () => session } as never,
    })
    const idle = { type: 'status_change', status: 'idle' } as AgentEvent
    reloader.recordLaunch('s', home, 'claude')
    reloader.observe('s', idle)
    expect(session.markNeedsRebuild).not.toHaveBeenCalled()
    writeMcp({ github: { command: 'gh-mcp' } })
    reloader.observe('s', idle)
    expect(session.markNeedsRebuild).toHaveBeenCalledTimes(1)
    expect(appended[0]?.metadata?.botNotice).toEqual({ kind: 'tools', botId: 'b1', added: ['server:github'], removed: [] })
    expect(String((session.admitTaskNotification.mock.calls[0] as unknown[])[0])).toContain('Added: server:github')
    reloader.observe('s', idle)
    expect(session.markNeedsRebuild).toHaveBeenCalledTimes(1)
  })
})
