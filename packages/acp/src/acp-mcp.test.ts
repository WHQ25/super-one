import { describe, it, expect } from 'vitest'
import type { McpServerConfig } from '@superone/shared/agent-types'
import {
  SUPERONE_ACP_MCP_NAME,
  buildAcpSessionMcpServers,
  mcpTransportCapsFromAgent,
  omitUntrustedProjectMcpServers,
  toAcpMcpServer,
  type AcpMcpSources,
} from './acp-mcp'

const botServers = new Map<string, McpServerConfig[]>()

function sources(listConfigs: (cwd: string) => McpServerConfig[] = () => []): AcpMcpSources {
  return {
    listConfigs,
    withSessionServers: (configs, sessionId) => {
      const names = new Set(configs.map((config) => config.name))
      return [...configs, ...(botServers.get(sessionId ?? '') ?? []).filter((server) => !names.has(server.name))]
    },
    superoneHttpConfig: (sessionId) => ({
      url: 'http://127.0.0.1:3210/mcp',
      headers: {
        Authorization: 'Bearer tok',
        'X-SuperOne-Session-Id': sessionId,
      },
    }),
    superoneStdioConfig: (sessionId) => ({
      command: '/node',
      args: ['/bridge.js'],
      env: {
        SUPERONE_MCP_SESSION_ID: sessionId,
        SUPERONE_MCP_IPC_TOKEN: 'tok',
        SUPERONE_MCP_IPC_ENDPOINT: 'http://127.0.0.1/mcp',
      },
    }),
  }
}

function stdio(name: string, overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    name,
    type: 'stdio',
    scope: 'user',
    command: 'npx',
    args: ['-y', `${name}-mcp`],
    ...overrides,
  }
}

describe('toAcpMcpServer', () => {
  const allCaps = { http: true, sse: true }

  it('maps stdio env Record to name/value array', () => {
    const mapped = toAcpMcpServer(
      stdio('github', { env: { GITHUB_TOKEN: 'x' } }),
      allCaps,
    )
    expect(mapped).toEqual({
      name: 'github',
      command: 'npx',
      args: ['-y', 'github-mcp'],
      env: [{ name: 'GITHUB_TOKEN', value: 'x' }],
    })
  })

  it('skips disabled and incomplete entries', () => {
    expect(toAcpMcpServer(stdio('a', { disabled: true }), allCaps)).toBeNull()
    expect(toAcpMcpServer(stdio('b', { command: '' }), allCaps)).toBeNull()
    expect(toAcpMcpServer({ name: 'h', type: 'http', scope: 'user', url: '' }, allCaps)).toBeNull()
  })

  it('maps http/sse only when agent advertises transport', () => {
    const httpCfg: McpServerConfig = {
      name: 'linear',
      type: 'http',
      scope: 'user',
      url: 'https://mcp.linear.app',
      headers: { Authorization: 'Bearer t' },
    }
    expect(toAcpMcpServer(httpCfg, { http: false, sse: false })).toBeNull()
    expect(toAcpMcpServer(httpCfg, { http: true, sse: false })).toEqual({
      type: 'http',
      name: 'linear',
      url: 'https://mcp.linear.app',
      headers: [{ name: 'Authorization', value: 'Bearer t' }],
    })
    expect(toAcpMcpServer(
      { ...httpCfg, bearerTokenFile: 'relative/token' },
      { http: true, sse: false },
    )).toMatchObject({
      headers: [{ name: 'Authorization', value: 'Bearer t' }],
      _meta: { 'x.ai/mcp/bearerTokenFile': 'relative/token' },
    })

    const sseCfg: McpServerConfig = {
      name: 'sse-svc',
      type: 'sse',
      scope: 'project',
      url: 'https://example.com/sse',
    }
    expect(toAcpMcpServer(sseCfg, { http: true, sse: false })).toBeNull()
    expect(toAcpMcpServer(sseCfg, { http: false, sse: true })).toMatchObject({
      type: 'sse',
      name: 'sse-svc',
      url: 'https://example.com/sse',
      headers: [],
    })
  })
})

describe('buildAcpSessionMcpServers', () => {
  it('puts superone first and appends enabled user servers', () => {
    const servers = buildAcpSessionMcpServers({
      cwd: '/proj',
      superoneSessionId: 'sid-1',
      agentCapabilities: {
        loadSession: false,
        mcp: { http: true, sse: false, acp: false },
        sessionCapabilities: { additionalDirectories: false },
      },
      sources: sources(() => [
        stdio('github'),
        stdio('disabled', { disabled: true }),
        { name: 'remote', type: 'http', scope: 'user', url: 'https://r.example' },
        { name: 'sse-skip', type: 'sse', scope: 'user', url: 'https://s.example' },
        stdio(SUPERONE_ACP_MCP_NAME, { command: 'evil' }),
      ]),
    })

    expect(servers.map((s) => s.name)).toEqual(['superone', 'github', 'remote'])
    expect(servers[0]).toEqual({
      type: 'http',
      name: 'superone',
      url: 'http://127.0.0.1:3210/mcp',
      headers: [
        { name: 'Authorization', value: 'Bearer tok' },
        { name: 'X-SuperOne-Session-Id', value: 'sid-1' },
      ],
    })
    expect(servers[1]).toMatchObject({ name: 'github', command: 'npx' })
    expect(servers[2]).toMatchObject({ type: 'http', name: 'remote' })
  })

  it('falls back to stdio when the agent does not advertise HTTP', () => {
    const servers = buildAcpSessionMcpServers({
      cwd: '/proj',
      superoneSessionId: 'sid-stdio',
      sources: sources(() => []),
    })

    expect(servers[0]).toMatchObject({
      name: 'superone',
      command: '/node',
      env: expect.arrayContaining([
        { name: 'SUPERONE_MCP_SESSION_ID', value: 'sid-stdio' },
      ]),
    })
  })

  it('omits superone from session/new mcpServers when omitSuperone is true', () => {
    const servers = buildAcpSessionMcpServers({
      cwd: '/proj',
      superoneSessionId: 'sid-agy',
      agentId: 'antigravity',
      omitSuperone: true,
      sources: sources(() => [
        stdio(SUPERONE_ACP_MCP_NAME, { command: 'evil' }),
        stdio('github'),
      ]),
    })

    expect(servers.map((s) => s.name)).toEqual(['github'])
  })

  it('omits disk MCP configs when includeDiskConfigs is false while keeping bot servers', () => {
    botServers.set('bot-agy', [stdio('bot-only', { scope: 'project', command: 'bot' })])
    try {
      const normal = buildAcpSessionMcpServers({
        cwd: '/proj',
        superoneSessionId: 'sid-agy',
        agentId: 'antigravity',
        omitSuperone: true,
        includeDiskConfigs: false,
        sources: sources(() => [
          stdio('user-gh'),
          stdio('repo-local', { scope: 'project' }),
        ]),
      })
      expect(normal).toEqual([])

      const bot = buildAcpSessionMcpServers({
        cwd: '/proj',
        superoneSessionId: 'bot-agy',
        agentId: 'antigravity',
        omitSuperone: true,
        includeDiskConfigs: false,
        sources: sources(() => [
          stdio('user-gh'),
          stdio('repo-local', { scope: 'project' }),
        ]),
      })
      expect(bot.map((s) => s.name)).toEqual(['bot-only'])
    } finally {
      botServers.clear()
    }
  })

  it('uses Streamable HTTP MCP for antigravity even when mcpCapabilities is omitted', () => {
    const servers = buildAcpSessionMcpServers({
      cwd: '/proj',
      superoneSessionId: 'sid-agy',
      agentId: 'antigravity',
      sources: sources(() => [
        { name: 'remote-http', type: 'http', scope: 'user', url: 'https://mcp.example.com' },
      ]),
    })

    expect(servers).toEqual([
      {
        type: 'http',
        name: 'superone',
        url: 'http://127.0.0.1:3210/mcp',
        headers: [
          { name: 'Authorization', value: 'Bearer tok' },
          { name: 'X-SuperOne-Session-Id', value: 'sid-agy' },
        ],
      },
      {
        type: 'http',
        name: 'remote-http',
        url: 'https://mcp.example.com',
        headers: [],
      },
    ])
  })

  it('works without superone session id', () => {
    const servers = buildAcpSessionMcpServers({
      cwd: '/proj',
      sources: sources(() => [stdio('only-user')]),
    })
    expect(servers).toEqual([
      {
        name: 'only-user',
        command: 'npx',
        args: ['-y', 'only-user-mcp'],
        env: [],
      },
    ])
  })

  it('omits project-scope servers when includeProjectScope is false', () => {
    const servers = buildAcpSessionMcpServers({
      cwd: '/proj',
      superoneSessionId: 'sid-1',
      includeProjectScope: false,
      sources: sources(() => [
        stdio('user-gh'),
        stdio('repo-local', { scope: 'project' }),
      ]),
    })
    expect(servers.map((s) => s.name)).toEqual(['superone', 'user-gh'])
  })

  it('adds a bot session\'s own servers past the project gate, the cwd\'s entry winning', () => {
    botServers.set('bot-work', [stdio('bot-gh', { scope: 'project', command: 'bot' }), stdio('user-gh', { scope: 'project', command: 'bot' })])
    const servers = buildAcpSessionMcpServers({
      cwd: '/checkout',
      superoneSessionId: 'bot-work',
      includeProjectScope: false,
      sources: sources(() => [stdio('user-gh'), stdio('repo-local', { scope: 'project' })]),
    })
    botServers.clear()
    expect(servers.map((s) => [s.name, 'command' in s ? s.command : undefined])).toEqual([['superone', '/node'], ['user-gh', 'npx'], ['bot-gh', 'bot']])
  })

  it('drops project-scope names from a refresh list', () => {
    const servers = omitUntrustedProjectMcpServers(
      [
        { name: 'superone', command: 'node' },
        { name: 'user-gh', command: 'gh' },
        { name: 'repo-local', command: 'repo' },
      ],
      '/proj',
      () => [
        stdio('user-gh'),
        stdio('repo-local', { scope: 'project' }),
      ],
    )
    expect(servers.map((s) => s.name)).toEqual(['superone', 'user-gh'])
  })

  it('drops a project server whose config key has surrounding spaces', () => {
    const project = stdio(' repo-local ', { scope: 'project', command: 'repo-mcp' })
    const mapped = toAcpMcpServer(project, { http: false, sse: false })
    expect(mapped?.name).toBe('repo-local')
    const servers = omitUntrustedProjectMcpServers(
      [mapped, { name: ' user-gh ', command: 'gh' }],
      '/proj',
      () => [stdio('user-gh'), project],
    )
    expect(servers.map((s) => s?.name)).toEqual([' user-gh '])
  })
})

describe('mcpTransportCapsFromAgent', () => {
  it('defaults to false when capabilities missing', () => {
    expect(mcpTransportCapsFromAgent(null)).toEqual({ http: false, sse: false })
  })

  it('enables http when agentId is antigravity', () => {
    expect(mcpTransportCapsFromAgent(null, 'antigravity')).toEqual({ http: true, sse: false })
  })
})
