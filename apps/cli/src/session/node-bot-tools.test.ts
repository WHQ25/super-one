import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'

import { botSecretRef } from '@superone/runtime/fs/bot-tools'
import { NodeBotToolsReloader, type NodeBotReloaderRunnerPort, type NodeBotReloaderSessionPort } from './node-bot-tools'
import type { NodeSessionRecord } from '@superone/runtime/session'

let root: string
let sessionsMap: Map<string, NodeSessionRecord>
let published: Array<{ sessionId: string; event: AgentEvent }>
let sentWakes: Array<{ sessionId: string; text: string; source: string }>
let reloader: NodeBotToolsReloader
let runnerMock: NodeBotReloaderRunnerPort

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'node-bot-tools-'))
  sessionsMap = new Map()
  published = []
  sentWakes = []
  runnerMock = {
    reloadMcpServers: vi.fn(async () => [{ name: 'github', status: 'connected' as const, tools: [{ name: 'search_code' }] }]),
    reloadSkills: vi.fn(async () => {}),
    getMcpServerStatus: vi.fn(async () => [{ name: 'github', status: 'connected' as const, tools: [{ name: 'search_code' }] }]),
    disposeSession: vi.fn(async () => {}),
  }
  const sessions: NodeBotReloaderSessionPort = {
    get: (id) => sessionsMap.get(id) ?? null,
    list: () => [...sessionsMap.values()],
    publishHarnessEvent: (sessionId, event) => {
      published.push({ sessionId, event })
    },
    sendWithoutLease: async (input) => {
      sentWakes.push({ sessionId: input.sessionId, text: input.text, source: input.source })
    },
  }
  reloader = new NodeBotToolsReloader({ sessions, runner: runnerMock, homeDir: root })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('NodeBotToolsReloader', () => {
  it('hot-reloads Claude mid-turn and resolves in-memory secrets without exposing plaintext on disk', async () => {
    const botHome = reloader.botHome('b1')
    mkdirSync(join(botHome, '.agents', 'skills', 'triage'), { recursive: true })
    writeFileSync(join(botHome, '.agents', 'skills', 'triage', 'SKILL.md'), '# triage')
    writeFileSync(
      join(botHome, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          github: { command: 'gh-mcp', env: { TOKEN: botSecretRef('gh_token') } },
        },
      }),
      'utf8',
    )
    sessionsMap.set('s-claude', {
      sessionId: 's-claude',
      projectId: 'p1',
      harnessId: 'claude',
      providerId: 'claude-base',
      title: 'Home',
      status: 'streaming',
      transcript: [],
      pendingInteraction: null,
      providerResume: null,
      cwd: botHome,
      createdAt: 0,
      updatedAt: 0,
      isPinned: false,
      isHidden: false,
      isUserRenamed: false,
      controllerClientSessionId: null,
      hostActionCapabilityVersion: 1,
      hostActionToolGroups: ['superone'],
      alwaysAllowedTools: [],
      botOwner: { botId: 'b1', role: 'home' },
    })

    reloader.setSecrets('b1', { gh_token: 'ghp_live_secret' })
    const res = await reloader.reloadForSession('s-claude', { scope: 'all', midTurn: true })
    expect(res.ok).toBe(true)
    expect(res.status).toBe('reloaded')
    expect(res.mode).toBe('live')
    expect(res.added).toContain('server:github')
    expect(res.added).toContain('skill:triage')
    expect(runnerMock.reloadMcpServers).toHaveBeenCalledWith('s-claude')
    expect(runnerMock.reloadSkills).toHaveBeenCalledWith('s-claude')
    expect(reloader.resolveBotToolsForSession('s-claude')?.secrets('gh_token')).toBe('ghp_live_secret')
  })

  it('queues Codex MCP rebuilds mid-turn, executes on idle, and guards tool mutations', async () => {
    const botHome = reloader.botHome('b2')
    mkdirSync(join(botHome, '.codex'), { recursive: true })
    mkdirSync(join(botHome, '.tools', 'bin'), { recursive: true })
    writeFileSync(join(botHome, '.tools', 'bin', 'ci-cli'), '#!/bin/sh\necho 1\n')
    writeFileSync(join(botHome, '.codex', 'config.toml'), '[mcp_servers.sentry]\ncommand = "sentry-mcp"\n', 'utf8')

    sessionsMap.set('s-codex', {
      sessionId: 's-codex',
      projectId: 'p2',
      harnessId: 'codex',
      providerId: 'codex-base',
      title: 'Home',
      status: 'streaming',
      transcript: [],
      pendingInteraction: null,
      providerResume: null,
      cwd: botHome,
      createdAt: 0,
      updatedAt: 0,
      isPinned: false,
      isHidden: false,
      isUserRenamed: false,
      controllerClientSessionId: null,
      hostActionCapabilityVersion: 1,
      hostActionToolGroups: ['superone'],
      alwaysAllowedTools: [],
      botOwner: { botId: 'b2', role: 'home' },
    })

    reloader.recordLaunch('s-codex')
    writeFileSync(
      join(botHome, '.codex', 'config.toml'),
      '[mcp_servers.sentry]\ncommand = "sentry-mcp"\n\n[mcp_servers.linear]\ncommand = "linear-mcp"\n',
      'utf8',
    )

    const pending = await reloader.reloadForSession('s-codex', {
      scope: 'mcp',
      continueWith: 'Verify Linear MCP',
      midTurn: true,
    })
    expect(pending.status).toBe('pending_reload')
    expect(pending.mode).toBe('rebuild')

    sessionsMap.get('s-codex')!.status = 'idle'
    reloader.observeEvent({
      environmentId: 'env-1',
      sequence: '1',
      eventId: 'e1',
      timestamp: Date.now(),
      eventVersion: 1,
      aggregateType: 'session',
      aggregateId: 's-codex',
      eventType: 'session.turn_completed',
      payload: {},
    })

    await vi.waitFor(() => expect(sentWakes).toHaveLength(1))
    expect(runnerMock.disposeSession).toHaveBeenCalledWith('s-codex')
    expect(sentWakes[0]?.text).toContain('Verify Linear MCP')
    expect(published.some((p) => p.event.type === 'user_message_appended')).toBe(true)

    const toggled = await reloader.toggleMcpServer('b2', 'codex', 'linear', true)
    expect(toggled.servers.find((s) => s.name === 'linear')?.disabled).toBe(true)

    const removedCli = await reloader.removeTool('b2', 'codex', 'cli', 'ci-cli')
    expect(removedCli.cliTools).toEqual([])

    await expect(reloader.removeTool('b2', 'codex', 'skill', '../escape')).rejects.toThrow('Invalid tool name')
  })

  it('reloads after secrets are saved or rotated and flags unsynced node secrets', async () => {
    const botHome = reloader.botHome('b3')
    mkdirSync(botHome, { recursive: true })
    writeFileSync(
      join(botHome, '.mcp.json'),
      JSON.stringify({
        mcpServers: { github: { command: 'gh-mcp', env: { TOKEN: botSecretRef('gh_token') } } },
      }),
      'utf8',
    )
    sessionsMap.set('s-sec', {
      sessionId: 's-sec',
      projectId: 'p3',
      harnessId: 'claude',
      providerId: 'claude-base',
      title: 'Home',
      status: 'streaming',
      transcript: [],
      pendingInteraction: null,
      providerResume: null,
      cwd: botHome,
      createdAt: 0,
      updatedAt: 0,
      isPinned: false,
      isHidden: false,
      isUserRenamed: false,
      controllerClientSessionId: null,
      hostActionCapabilityVersion: 1,
      hostActionToolGroups: ['superone'],
      alwaysAllowedTools: [],
      botOwner: { botId: 'b3', role: 'home' },
    })

    const initial = await reloader.reloadForSession('s-sec', { scope: 'mcp', midTurn: true })
    expect(initial.servers[0]?.status).toBe('missing-secret')
    expect(initial.servers[0]?.error).toContain('not yet synced from desktop')

    reloader.setSecrets('b3', { gh_token: 'tok-v1' })
    const afterSave = await reloader.reloadForSession('s-sec', { scope: 'mcp', midTurn: true })
    expect(afterSave.status).toBe('reloaded')
    expect(runnerMock.reloadMcpServers).toHaveBeenCalledTimes(2)

    reloader.setSecrets('b3', { gh_token: 'tok-v2' })
    const afterRotate = await reloader.reloadForSession('s-sec', { scope: 'mcp', midTurn: true })
    expect(afterRotate.status).toBe('reloaded')
    expect(runnerMock.reloadMcpServers).toHaveBeenCalledTimes(3)
  })

  it('falls back to rebuild when canLiveReload is false for non-Claude/Codex harnesses and stops after 2 failures', async () => {
    const botHome = reloader.botHome('b4')
    mkdirSync(botHome, { recursive: true })
    writeFileSync(join(botHome, '.mcp.json'), JSON.stringify({ mcpServers: {} }), 'utf8')
    sessionsMap.set('s-oc', {
      sessionId: 's-oc',
      projectId: 'p4',
      harnessId: 'opencode',
      providerId: 'opencode-base',
      title: 'Home',
      status: 'streaming',
      transcript: [],
      pendingInteraction: null,
      providerResume: null,
      cwd: botHome,
      createdAt: 0,
      updatedAt: 0,
      isPinned: false,
      isHidden: false,
      isUserRenamed: false,
      controllerClientSessionId: null,
      hostActionCapabilityVersion: 1,
      hostActionToolGroups: ['superone'],
      alwaysAllowedTools: [],
      botOwner: { botId: 'b4', role: 'home' },
    })
    runnerMock.canLiveReload = (sid) => sid === 's-claude'
    reloader.recordLaunch('s-oc')

    writeFileSync(
      join(botHome, '.mcp.json'),
      JSON.stringify({ mcpServers: { linear: { command: 'linear-mcp' } } }),
      'utf8',
    )
    const mid = await reloader.reloadForSession('s-oc', { scope: 'mcp', midTurn: true })
    expect(mid.status).toBe('pending_reload')
    expect(mid.mode).toBe('rebuild')

    runnerMock.disposeSession = vi.fn(async () => { throw new Error('dispose boom') })
    sessionsMap.get('s-oc')!.status = 'idle'
    await reloader.reloadForSession('s-oc', { scope: 'all', midTurn: false })
    await reloader.reloadForSession('s-oc', { scope: 'all', midTurn: false })
    const third = await reloader.reloadForSession('s-oc', { scope: 'all', midTurn: false })
    expect(third.status).toBe('failed')
    expect(runnerMock.disposeSession).toHaveBeenCalledTimes(2)
  })

  it('enforces node:admin and non-mesh checks for mutating bot RPC methods', async () => {
    const { dispatchBotToolsRpc } = await import('../rpc/bot-tools-handlers')
    const baseClient = {
      clientSessionId: 'c1',
      scopes: ['session:operate' as const],
      devicePublicKeyFingerprint: 'fp',
      devicePublicKeyPem: 'pem',
    }
    const deniedScope = await dispatchBotToolsRpc(
      'bot.syncSecrets',
      { botId: 'b1', secrets: { k: 'v' } },
      { client: baseClient, botToolsReloader: reloader },
    )
    expect(deniedScope?.error?.code).toBe('forbidden')

    const deniedMesh = await dispatchBotToolsRpc(
      'bot.removeTool',
      { botId: 'b1', harnessId: 'claude', kind: 'skill', name: 'triage' },
      { client: { ...baseClient, scopes: ['node:admin'], mesh: true }, botToolsReloader: reloader },
    )
    expect(deniedMesh?.error?.code).toBe('forbidden')

    const allowed = await dispatchBotToolsRpc(
      'bot.syncSecrets',
      { botId: 'b1', secrets: { k: 'v' } },
      { client: { ...baseClient, scopes: ['node:admin'] }, botToolsReloader: reloader },
    )
    expect(allowed?.result).toEqual({ ok: true })
  })

  it('defers failed mid-turn live reload to pending_reload and retries at idle', async () => {
    const botHome = reloader.botHome('b5')
    mkdirSync(botHome, { recursive: true })
    writeFileSync(join(botHome, '.mcp.json'), JSON.stringify({ mcpServers: {} }), 'utf8')
    sessionsMap.set('s-r1', {
      sessionId: 's-r1',
      projectId: 'p5',
      harnessId: 'claude',
      providerId: 'claude-base',
      title: 'Home',
      status: 'streaming',
      transcript: [],
      pendingInteraction: null,
      providerResume: null,
      cwd: botHome,
      createdAt: 0,
      updatedAt: 0,
      isPinned: false,
      isHidden: false,
      isUserRenamed: false,
      controllerClientSessionId: null,
      hostActionCapabilityVersion: 1,
      hostActionToolGroups: ['superone'],
      alwaysAllowedTools: [],
      botOwner: { botId: 'b5', role: 'home' },
    })
    reloader.recordLaunch('s-r1')

    runnerMock.reloadMcpServers = vi.fn(async () => { throw new Error('live boom') })
    writeFileSync(
      join(botHome, '.mcp.json'),
      JSON.stringify({ mcpServers: { gh: { command: 'gh-mcp' } } }),
      'utf8',
    )
    const mid = await reloader.reloadForSession('s-r1', { scope: 'mcp', midTurn: true, continueWith: 'Continue R1' })
    expect(mid.status).toBe('pending_reload')
    expect(mid.mode).toBe('rebuild')
    expect(runnerMock.disposeSession).not.toHaveBeenCalled()

    sessionsMap.get('s-r1')!.status = 'idle'
    reloader.observeEvent({
      environmentId: 'env-1',
      sequence: '1',
      eventId: 'e-r1',
      timestamp: Date.now(),
      eventVersion: 1,
      aggregateType: 'session',
      aggregateId: 's-r1',
      eventType: 'session.turn_completed',
      payload: {},
    })
    await vi.waitFor(() => expect(runnerMock.disposeSession).toHaveBeenCalledWith('s-r1'))
    expect(sentWakes.at(-1)?.text).toContain('Continue R1')
  })
})
