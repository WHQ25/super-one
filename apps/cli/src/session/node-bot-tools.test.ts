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
})
