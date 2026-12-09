import type { McpServer } from '@agentclientprotocol/sdk'
import type { McpServerConfig } from '@superone/shared/agent-types'
import type { AcpAgentCapabilities } from './acp-capabilities'

export const SUPERONE_ACP_MCP_NAME = 'superone'

/** The SuperOne MCP bridge a host runs for one session. */
export interface SuperoneMcpStdioConfig {
  command: string
  args: string[]
  env: Record<string, string>
}

export interface SuperoneMcpHttpConfig {
  url: string
  headers: Record<string, string>
}

/** Host-owned inputs for an ACP session's MCP server list. */
export interface AcpMcpSources {
  /** The user's configured servers for a project, user scope first. */
  listConfigs: (cwd: string) => McpServerConfig[]
  /** Adds the servers a session gets beyond the user's own (a bot's tools). */
  withSessionServers: (configs: readonly McpServerConfig[], superoneSessionId: string | undefined, cwd: string) => McpServerConfig[]
  superoneHttpConfig: (superoneSessionId: string) => SuperoneMcpHttpConfig | null
  superoneStdioConfig: (superoneSessionId: string) => SuperoneMcpStdioConfig | null
}

function bearerTokenMeta(file: string | undefined): { _meta: { 'x.ai/mcp/bearerTokenFile': string } } | Record<string, never> {
  const tokenFile = file?.trim()
  if (!tokenFile) return {}
  return { _meta: { 'x.ai/mcp/bearerTokenFile': tokenFile } }
}

export function buildSuperoneAcpMcpServer(
  superoneSessionId: string,
  sources: AcpMcpSources,
  caps: AcpMcpTransportCaps = { http: false, sse: false },
): McpServer | null {
  if (caps.http) {
    const config = sources.superoneHttpConfig(superoneSessionId)
    if (config) {
      return {
        type: 'http',
        name: SUPERONE_ACP_MCP_NAME,
        url: config.url,
        headers: Object.entries(config.headers).map(([name, value]) => ({ name, value })),
      }
    }
  }

  const config = sources.superoneStdioConfig(superoneSessionId)
  if (!config) return null
  return {
    name: SUPERONE_ACP_MCP_NAME,
    command: config.command,
    args: config.args,
    env: Object.entries(config.env).map(([name, value]) => ({ name, value })),
  }
}

/** Agent MCP transport support used when filtering user-configured servers. */
export interface AcpMcpTransportCaps {
  http: boolean
  sse: boolean
}

export function mcpTransportCapsFromAgent(
  caps: AcpAgentCapabilities | null | undefined,
  agentId?: string | null,
): AcpMcpTransportCaps {
  return {
    http: caps?.mcp.http === true || agentId === 'antigravity',
    sse: caps?.mcp.sse === true,
  }
}

/**
 * Map a SuperOne MCP config entry to an ACP session/new McpServer descriptor.
 * Returns null when disabled, incomplete, or transport unsupported by the agent.
 */
export function toAcpMcpServer(
  config: McpServerConfig,
  caps: AcpMcpTransportCaps,
): McpServer | null {
  if (config.disabled) return null
  const name = acpMcpName(config.name)
  if (!name) return null

  if (config.type === 'http') {
    if (!caps.http) return null
    const url = config.url?.trim()
    if (!url) return null
    return {
      type: 'http',
      name,
      url,
      headers: Object.entries(config.headers ?? {}).map(([n, value]) => ({ name: n, value })),
      ...bearerTokenMeta(config.bearerTokenFile),
    }
  }

  if (config.type === 'sse') {
    if (!caps.sse) return null
    const url = config.url?.trim()
    if (!url) return null
    return {
      type: 'sse',
      name,
      url,
      headers: Object.entries(config.headers ?? {}).map(([n, value]) => ({ name: n, value })),
      ...bearerTokenMeta(config.bearerTokenFile),
    }
  }

  // stdio (default) — always supported by ACP agents that accept mcpServers.
  const command = config.command?.trim()
  if (!command) return null
  return {
    name,
    command,
    args: Array.isArray(config.args) ? config.args.map(String) : [],
    env: Object.entries(config.env ?? {}).map(([n, value]) => ({ name: n, value: String(value) })),
  }
}

/**
 * Build the full mcpServers list for session/new: SuperOne first, then enabled user MCPs.
 * Skips user servers that collide with the SuperOne reserved name.
 */
export function buildAcpSessionMcpServers(opts: {
  cwd: string
  superoneSessionId?: string
  agentCapabilities?: AcpAgentCapabilities | null
  agentId?: string | null
  sources: AcpMcpSources
  /**
   * When false, omit `scope: 'project'` servers. Grok does not treat every
   * host project file as project-scoped, so the host must gate them itself.
   * Default true keeps non-Grok sessions unchanged.
   */
  includeProjectScope?: boolean
  includeDiskConfigs?: boolean
  omitSuperone?: boolean
}): McpServer[] {
  const servers: McpServer[] = []
  const reserved = new Set<string>()
  const caps = mcpTransportCapsFromAgent(opts.agentCapabilities, opts.agentId)

  if (opts.omitSuperone) {
    reserved.add(SUPERONE_ACP_MCP_NAME)
  } else if (opts.superoneSessionId) {
    const superone = buildSuperoneAcpMcpServer(opts.superoneSessionId, opts.sources, caps)
    if (superone) {
      servers.push(superone)
      reserved.add(SUPERONE_ACP_MCP_NAME)
    }
  }

  const includeDisk = opts.includeDiskConfigs !== false
  const includeProject = opts.includeProjectScope !== false
  const disk = includeDisk
    ? opts.sources.listConfigs(opts.cwd).filter((cfg) => includeProject || cfg.scope !== 'project')
    : []
  for (const cfg of opts.sources.withSessionServers(disk, opts.superoneSessionId, opts.cwd)) {
    if (reserved.has(cfg.name)) continue
    const mapped = toAcpMcpServer(cfg, caps)
    if (!mapped) continue
    // Deduplicate by name (listConfigs already prefers user then project, first wins).
    if (reserved.has(mapped.name)) continue
    servers.push(mapped)
    reserved.add(mapped.name)
  }

  return servers
}

/** Same identity `toAcpMcpServer` writes onto the ACP descriptor. */
function acpMcpName(name: string | undefined): string {
  return name?.trim() ?? ''
}

/** Names Grok would not treat as project-scoped, so the host must drop them itself. */
export function projectScopedMcpNames(
  cwd: string,
  listConfigs: (cwd: string) => McpServerConfig[],
): Set<string> {
  const names = new Set<string>()
  for (const cfg of listConfigs(cwd)) {
    if (cfg.scope !== 'project') continue
    const name = acpMcpName(cfg.name)
    if (name) names.add(name)
  }
  return names
}

/**
 * Drop project-scope servers from an already-built ACP list.
 * Used by every grok-build update, including reload and reconnect.
 */
export function omitUntrustedProjectMcpServers<T>(
  servers: T[],
  cwd: string,
  listConfigs: (cwd: string) => McpServerConfig[],
): T[] {
  const blocked = projectScopedMcpNames(cwd, listConfigs)
  if (blocked.size === 0) return servers
  return servers.filter((server) => {
    const raw = server && typeof server === 'object' && 'name' in server
      ? (server as { name?: unknown }).name
      : undefined
    if (typeof raw !== 'string') return true
    const name = acpMcpName(raw)
    return !name || !blocked.has(name)
  })
}
