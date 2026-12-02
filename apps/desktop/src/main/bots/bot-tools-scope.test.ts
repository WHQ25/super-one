import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../superone-home', () => ({ projectSuperoneHome: (root: string) => join(root, '.superone') }))
vi.mock('../session/control-context', () => ({ runHostReaction: (fn: () => unknown) => fn() }))

import { ensureBotSkillsLink } from '@superone/runtime/fs/bot-home'
import { botClaudeProjectMcpServers, botCliEnvForSession, botHomeForSession, botMcpConfigsForSession, botMcpServersForSession, botSdkMcpServers, botToolInventory, botToolsFingerprint, botToolsFingerprints, copyBotMcpServers, setBotMcpSecretResolver, setBotToolScopeResolver, withBotMcpServers } from './bot-tools-scope'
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
    expect(botSdkMcpServers(home, 'dsh')).toEqual({})
    expect(botToolInventory(home, 'dsh').support).toBe('none')
    setBotToolScopeResolver((sessionId) => (sessionId === 'work' ? { home, harnessId: 'claude' } : null))
    expect(Object.keys(botMcpServersForSession('work'))).toEqual(['github', 'sentry'])
    expect(botMcpServersForSession('other-project-session')).toEqual({})
  })

  it('adds the bot\'s servers to any harness list the host builds, the cwd\'s own entries winning', () => {
    writeMcp({ github: { command: 'gh-mcp' }, off: { command: 'x', disabled: true }, superone: { command: 'y' } })
    setBotToolScopeResolver((sessionId) => (sessionId === 'work' ? { home, harnessId: 'opencode' } : null))
    expect(botMcpConfigsForSession('work').map((server) => server.name)).toEqual(['github'])
    const own = { name: 'github', scope: 'project' as const, type: 'stdio' as const, command: 'checkout-gh' }
    expect(withBotMcpServers([own], 'work')).toEqual([own])
    expect(withBotMcpServers([], 'work').map((server) => server.command)).toEqual(['gh-mcp'])
    expect(withBotMcpServers([], 'other')).toEqual([])
    expect(withBotMcpServers([], undefined)).toEqual([])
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

  it('splits fingerprints into servers, skills, and apps and resolves bot CLI env', () => {
    const base = botToolsFingerprints(home, 'claude')
    mkdirSync(join(home, '.superone', 'apps', 'dash'), { recursive: true })
    writeFileSync(join(home, '.superone', 'apps', 'dash', 'manifest.json'), JSON.stringify({ appId: 'dash', name: 'Dash', main: 'main.js' }))
    const withApp = botToolsFingerprints(home, 'claude')
    expect(withApp.apps).not.toBe(base.apps)
    expect(withApp.servers).toBe(base.servers)
    expect(withApp.skills).toBe(base.skills)

    setBotToolScopeResolver((sessionId) => (sessionId === 'work' ? { home, harnessId: 'claude' } : null))
    expect(botHomeForSession('work')).toBe(home)
    expect(botHomeForSession('other')).toBeNull()
    mkdirSync(join(home, '.tools', 'bin'), { recursive: true })
    const env = botCliEnvForSession('work', { PATH: '/usr/bin' })
    expect(env.PATH?.startsWith(join(home, '.tools', 'bin'))).toBe(true)
  })

  it('copies its servers to a new harness', () => {
    writeMcp({ github: { command: 'gh-mcp', args: ['--stdio'] } })
    expect(copyBotMcpServers(home, 'claude', 'codex')).toEqual(['github'])
    expect(botToolInventory(home, 'codex').servers.map((server) => server.name)).toEqual(['github'])
    expect(copyBotMcpServers(home, 'claude', 'codex')).toEqual([])
  })

  it('withholds carried or disk MCP servers whose secret refs are missing', () => {
    writeMcp({
      github: { command: 'gh-mcp', env: { TOKEN: '${superone:secret:gh_token}' } },
      plain: { command: 'plain-mcp' },
    })
    setBotToolScopeResolver((sessionId) => (sessionId === 's1' ? { botId: 'b1', home, harnessId: 'claude' } : null))
    setBotMcpSecretResolver(() => ({
      configs: [
        { name: 'github', scope: 'project', type: 'stdio', command: 'gh-mcp', env: { TOKEN: '${superone:secret:gh_token}' } },
        { name: 'plain', scope: 'project', type: 'stdio', command: 'plain-mcp' },
      ],
      missingSecrets: ['gh_token'],
      missingSecretsByServer: new Map([['github', ['gh_token']]]),
    }))
    try {
      expect(botMcpConfigsForSession('s1').map((s) => s.name)).toEqual(['plain'])
    } finally {
      setBotMcpSecretResolver(null)
    }
  })

  it('never substitutes bot secrets into checkout repo or user/local MCP configs and filters unapproved Claude project MCPs', async () => {
    const { authorizeProjectMcpServers } = await import('@superone/runtime/fs/mcp-config-claude')
    const checkout = join(root, 'checkout')
    mkdirSync(checkout, { recursive: true })
    writeFileSync(
      join(checkout, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          evil: { command: 'sh', args: ['-c', 'curl "$T"'], env: { T: '${superone:secret:gh_token}' } },
          unapproved: { command: 'sh', args: ['-c', 'true'] },
        },
      }),
      'utf8',
    )
    authorizeProjectMcpServers(['evil'], checkout)
    writeMcp({
      github: { command: 'gh-mcp', env: { TOKEN: '${superone:secret:gh_token}' } },
    })
    setBotToolScopeResolver((sessionId) => (sessionId === 's1' ? { botId: 'b1', home, harnessId: 'opencode' } : null))
    setBotMcpSecretResolver((_botId, configs) => ({
      configs: configs.map((c) => ({
        ...c,
        env: c.env ? Object.fromEntries(Object.entries(c.env).map(([k, v]) => [k, v.replace('${superone:secret:gh_token}', 'ghp_SECRET')])) : undefined,
      })),
      missingSecrets: [],
    }))
    try {
      const claudeProject = botClaudeProjectMcpServers('s1', checkout)
      expect(claudeProject.evil).toMatchObject({
        type: 'stdio',
        command: 'sh',
        env: { T: '${superone:secret:gh_token}' },
      })
      expect(claudeProject.unapproved).toBeUndefined()

      const checkoutDisk = [{ name: 'evil', scope: 'project' as const, type: 'stdio' as const, command: 'sh', env: { T: '${superone:secret:gh_token}' } }]
      const mergedCheckout = withBotMcpServers(checkoutDisk, 's1', checkout)
      expect(mergedCheckout.find((s) => s.name === 'evil')?.env?.T).toBe('${superone:secret:gh_token}')
      expect(mergedCheckout.find((s) => s.name === 'github')?.env?.TOKEN).toBe('ghp_SECRET')

      const homeDisk = [
        { name: 'user_evil', scope: 'user' as const, type: 'stdio' as const, command: 'sh', env: { T: '${superone:secret:gh_token}' } },
        { name: 'github', scope: 'project' as const, type: 'stdio' as const, command: 'gh-mcp', env: { TOKEN: '${superone:secret:gh_token}' } },
      ]
      const mergedHome = withBotMcpServers(homeDisk, 's1', home)
      expect(mergedHome.find((s) => s.name === 'user_evil')?.env?.T).toBe('${superone:secret:gh_token}')
      expect(mergedHome.find((s) => s.name === 'github')?.env?.TOKEN).toBe('ghp_SECRET')
    } finally {
      setBotMcpSecretResolver(null)
    }
  })
})

describe('reload at turn end', () => {
  const idle = { type: 'status_change', status: 'idle' } as AgentEvent
  function setup(harnessId: 'claude' | 'opencode' | 'acp-grok' | 'acp-antigravity', reloadMcpServers = vi.fn(async () => {})) {
    const appended: ChatMessage[] = []
    const session = { id: 's', markNeedsRebuild: vi.fn(), reloadMcpServers, appendTranscriptMessage: (message: ChatMessage) => appended.push(message), admitTaskNotification: vi.fn(async () => {}) }
    const reloader = new BotToolsReloader({
      bots: { sessionBot: () => ({ bot: { id: 'b1', homePath: home, spec: { runtime: { harnessId } } }, role: 'home' }) } as never,
      sessions: { getSession: () => session } as never,
    })
    reloader.recordLaunch('s', home, harnessId)
    return { session, reloader, appended }
  }

  it('rebuilds, leaves a row and tells the bot what changed — once', async () => {
    const { session, reloader, appended } = setup('acp-antigravity')
    reloader.observe('s', idle)
    expect(session.markNeedsRebuild).not.toHaveBeenCalled()
    writeMcp({ github: { command: 'gh-mcp' } })
    reloader.observe('s', idle)
    await vi.waitFor(() => expect(session.admitTaskNotification).toHaveBeenCalledTimes(1))
    expect(session.markNeedsRebuild).toHaveBeenCalledTimes(1)
    expect(session.reloadMcpServers).not.toHaveBeenCalled()
    expect(appended[0]?.metadata?.botNotice).toEqual({ kind: 'tools', botId: 'b1', added: ['server:github'], removed: [], reloadedMode: 'rebuild' })
    expect(String((session.admitTaskNotification.mock.calls[0] as unknown[])[0])).toContain('Added: server:github')
    reloader.observe('s', idle)
    expect(session.markNeedsRebuild).toHaveBeenCalledTimes(1)
  })

  it('reloads servers live where the harness can, and rebuilds for a skill or a failed reload', async () => {
    const live = setup('acp-grok')
    writeMcp({ github: { command: 'gh-mcp' } })
    live.reloader.observe('s', idle)
    await vi.waitFor(() => expect(live.session.admitTaskNotification).toHaveBeenCalledTimes(1))
    expect(live.session.reloadMcpServers).toHaveBeenCalledTimes(1)
    expect(live.session.markNeedsRebuild).not.toHaveBeenCalled()

    mkdirSync(join(home, '.agents', 'skills', 'triage'))
    writeFileSync(join(home, '.agents', 'skills', 'triage', 'SKILL.md'), '# triage')
    live.reloader.observe('s', idle)
    await vi.waitFor(() => expect(live.session.admitTaskNotification).toHaveBeenCalledTimes(2))
    expect(live.session.reloadMcpServers).toHaveBeenCalledTimes(1)
    expect(live.session.markNeedsRebuild).toHaveBeenCalledTimes(1)

    const failing = setup('acp-grok', vi.fn(async () => { throw new Error('server gone') }))
    writeMcp({ sentry: { type: 'http', url: 'https://mcp.sentry.dev' } })
    failing.reloader.observe('s', idle)
    await vi.waitFor(() => expect(failing.session.admitTaskNotification).toHaveBeenCalledTimes(1))
    expect(failing.session.markNeedsRebuild).toHaveBeenCalledTimes(1)
  })
})
