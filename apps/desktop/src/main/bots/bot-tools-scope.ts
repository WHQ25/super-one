/**
 * A bot's own tools (docs/features/bots.md §A bot's own tools): MCP servers in
 * its harness's project config in `BOT_HOME`, skills in
 * `BOT_HOME/.agents/skills` (linked as `.claude/skills`), mini-apps in
 * `BOT_HOME/.superone/apps`, and CLI binaries in `BOT_HOME/.tools/bin`.
 * Sessions whose cwd is `BOT_HOME` read them the way any project's are read;
 * where the host builds the harness's server list (`botToolServers: 'any-cwd'`),
 * a work session whose cwd is a checkout gets them too, through
 * `withBotMcpServers` / `botMcpServersForSession`.
 */

import { join, resolve } from 'node:path'
import type { HarnessId, McpServerConfig } from '@superone/shared/agent-types'
import type { ResourceProvider } from '@superone/shared/environment/resource-rpc'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import {
  botAppHashesCore,
  botCliTools,
  botMcpServersFromHome,
  botToolInventoryCore,
  botToolsBinPathIfSafe,
  botToolsFingerprintsCore,
  prependBotCliPath,
  resourceProviderFor,
  unsupportedBotSecretArgRefs,
  type BotToolInventoryCore,
} from '@superone/runtime/fs/bot-tools'
import { saveMcpConfig } from '@superone/runtime/fs/mcp-config'
import { listApprovedClaudeProjectMcpConfigs } from '@superone/runtime/fs/mcp-config-claude'
import { toClaudeSdkMcpEntry, toCodexThreadMcpEntry, type ClaudeSdkMcpEntry, type CodexThreadMcpEntry } from '@superone/runtime/fs/mcp-merge'
import log from '../logger'
import { projectSuperoneHome } from '../superone-home'

export { botCliTools, resourceProviderFor }
export type BotToolInventory = BotToolInventoryCore

/** Where mini-apps of the bot's home project live (the project scope `getProjectAppsDir` reads). */
export function botAppsDir(botHome: string): string {
  return join(projectSuperoneHome(botHome), 'apps')
}

/** The bot's own servers: its home's project scope only, never the user-level ones every session has. */
export function botMcpServers(botHome: string, harnessId: HarnessId): McpServerConfig[] {
  return botMcpServersFromHome(botHome, harnessId, (msg) => log.warn('[bots] %s', msg))
}

export function botToolInventory(botHome: string, harnessId: HarnessId): BotToolInventory {
  return botToolInventoryCore(botHome, harnessId, {
    appsDir: botAppsDir(botHome),
    onWarn: (msg) => log.warn('[bots] %s', msg),
  })
}

export function botCarriedMcpServers(botHome: string, harnessId: HarnessId): McpServerConfig[] {
  if (HARNESS_CAPABILITIES[harnessId]?.botToolServers !== 'any-cwd') return []
  return botMcpServers(botHome, harnessId).filter((server) => !server.disabled && server.name !== 'superone')
}

export function mcpServerEntries<T>(servers: readonly McpServerConfig[], toEntry: (server: McpServerConfig) => T | null): Record<string, T> {
  const out: Record<string, T> = {}
  for (const server of servers) {
    const entry = toEntry(server)
    if (entry) out[server.name] = entry
  }
  return out
}

export function botSdkMcpServers(botHome: string, harnessId: HarnessId): Record<string, ClaudeSdkMcpEntry> {
  return mcpServerEntries(botCarriedMcpServers(botHome, harnessId), toClaudeSdkMcpEntry)
}

export function botAppHashes(botHome: string): Map<string, string> {
  return botAppHashesCore(botHome, botAppsDir(botHome))
}

export function botToolsFingerprints(botHome: string, harnessId: HarnessId, botId?: string): { servers: string; skills: string; apps: string } {
  return botToolsFingerprintsCore(botHome, harnessId, {
    appsDir: botAppsDir(botHome),
    ...(botId && secretRevisionResolver ? { secretVersion: (names) => secretRevisionResolver!(botId, names) } : {}),
    onWarn: (msg) => log.warn('[bots] %s', msg),
  })
}

/** Both parts as one hash. */
export function botToolsFingerprint(botHome: string, harnessId: HarnessId, botId?: string): string {
  const { servers, skills, apps } = botToolsFingerprints(botHome, harnessId, botId)
  return `${servers}:${skills}:${apps}`
}

/** A harness change keeps the bot's servers: they are copied into the new harness's project config. */
export function copyBotMcpServers(botHome: string, from: HarnessId, to: HarnessId): string[] {
  const fromProvider = resourceProviderFor(from)
  const toProvider = resourceProviderFor(to)
  if (fromProvider === toProvider || HARNESS_CAPABILITIES[to]?.botToolServers === 'none') return []
  const existing = new Set(botMcpServers(botHome, to).map((server) => server.name))
  const copied: string[] = []
  for (const server of botMcpServers(botHome, from)) {
    if (existing.has(server.name)) continue
    try {
      const { type, command, args, env, url, headers, bearerTokenFile } = server
      saveMcpConfig(toProvider as ResourceProvider, server.name, { type, command, args, env, url, headers, bearerTokenFile }, 'project', botHome)
      copied.push(server.name)
    } catch (err) {
      log.warn('[bots] copying MCP server %s to %s failed: %s', server.name, to, String(err))
    }
  }
  return copied
}

type BotScope = { botId?: string; home: string; harnessId: HarnessId }
type BotMcpSecretResolver = (
  botId: string,
  configs: readonly McpServerConfig[],
) => { configs: McpServerConfig[]; missingSecrets: string[]; missingSecretsByServer?: Map<string, string[]> }
type BotSecretRevisionResolver = (botId: string, names: readonly string[]) => string

let sessionScope: ((sessionId: string) => BotScope | null) | null = null
let secretResolver: BotMcpSecretResolver | null = null
let secretRevisionResolver: BotSecretRevisionResolver | null = null

/** Bound from main: the bot home and harness of a bot's session. */
export function setBotToolScopeResolver(resolver: typeof sessionScope): void {
  sessionScope = resolver
}

export function setBotMcpSecretResolver(resolver: BotMcpSecretResolver | null): void {
  secretResolver = resolver
}

export function setBotSecretRevisionResolver(resolver: BotSecretRevisionResolver | null): void {
  secretRevisionResolver = resolver
}

export function botHomeForSession(sessionId: string | undefined): string | null {
  return sessionId ? sessionScope?.(sessionId)?.home ?? null : null
}

export function botToolsBinPath(sessionId: string | undefined): string | null {
  const home = botHomeForSession(sessionId)
  return home ? botToolsBinPathIfSafe(home) : null
}

export function botCliEnvForSession(
  sessionId: string | undefined,
  baseEnv?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return prependBotCliPath(botHomeForSession(sessionId), baseEnv)
}

function resolveForScope(scope: BotScope, configs: readonly McpServerConfig[]): McpServerConfig[] {
  const unsupportedArgs = unsupportedBotSecretArgRefs(configs)
  const blocked = new Set<string>(unsupportedArgs.keys())
  let candidates: McpServerConfig[] = [...configs]
  if (scope.botId && secretResolver && configs.length > 0) {
    const resolved = secretResolver(scope.botId, configs)
    if (resolved.missingSecrets.length > 0) {
      log.warn('[bots] missing secrets for bot %s MCP servers: %s', scope.botId, resolved.missingSecrets.join(', '))
    }
    if (resolved.missingSecretsByServer) {
      for (const name of resolved.missingSecretsByServer.keys()) blocked.add(name)
    }
    candidates = resolved.configs
  }
  return blocked.size === 0 ? candidates : candidates.filter((server) => !blocked.has(server.name))
}

export function codexBotMcpServersForSession(sessionId: string | undefined): Record<string, CodexThreadMcpEntry> {
  const scope = sessionId ? sessionScope?.(sessionId) : null
  if (!scope || scope.harnessId !== 'codex') return {}
  const carried = botCarriedMcpServers(scope.home, scope.harnessId)
  const entries = mcpServerEntries(resolveForScope(scope, carried), toCodexThreadMcpEntry)
  const unsupportedArgs = unsupportedBotSecretArgRefs(carried)
  const missingNames = new Set<string>(unsupportedArgs.keys())
  if (scope.botId && secretResolver && carried.length > 0) {
    const resolved = secretResolver(scope.botId, carried)
    if (resolved.missingSecretsByServer) {
      for (const name of resolved.missingSecretsByServer.keys()) missingNames.add(name)
    }
  }
  // Codex rejects mcp_servers.* entries without command or url as invalid transport.
  for (const name of missingNames) {
    if (!(name in entries)) {
      entries[name] = { command: 'superone-disabled-missing-secret', enabled: false }
    }
  }
  return entries
}

export function botClaudeProjectMcpServers(sessionId: string | undefined, cwd: string | undefined): Record<string, ClaudeSdkMcpEntry> {
  const scope = sessionId ? sessionScope?.(sessionId) : null
  if (!scope || !cwd || resolve(cwd) === resolve(scope.home)) return {}
  const projectConfigs = listApprovedClaudeProjectMcpConfigs(cwd).filter((s) => !s.disabled && s.name !== 'superone')
  return mcpServerEntries(projectConfigs, toClaudeSdkMcpEntry)
}

/** The bot's carried servers for one session; empty for a session no bot owns. */
export function botMcpConfigsForSession(sessionId: string | undefined): McpServerConfig[] {
  const scope = sessionId ? sessionScope?.(sessionId) : null
  if (!scope) return []
  return resolveForScope(scope, botCarriedMcpServers(scope.home, scope.harnessId))
}

/**
 * A harness's server list read from the cwd, plus the session's bot servers it
 * does not name yet: the cwd's own config wins on a shared name (in `BOT_HOME`
 * they are the same entries).
 */
export function withBotMcpServers(
  configs: readonly McpServerConfig[],
  sessionId: string | undefined,
  cwd?: string,
): McpServerConfig[] {
  const scope = sessionId ? sessionScope?.(sessionId) : null
  const inBotHome = Boolean(scope && cwd && resolve(cwd) === resolve(scope.home))
  const resolvedDisk = scope && inBotHome
    ? configs.flatMap((config) => (config.scope === 'project' ? resolveForScope(scope, [config]) : [config]))
    : [...configs]
  const names = new Set(resolvedDisk.map((config) => config.name))
  return [...resolvedDisk, ...botMcpConfigsForSession(sessionId).filter((server) => !names.has(server.name))]
}

/** The bot's servers for a Claude launch; empty for any other session. */
export function botMcpServersForSession(sessionId: string, cwd?: string): Record<string, ClaudeSdkMcpEntry> {
  const entries = mcpServerEntries(botMcpConfigsForSession(sessionId), toClaudeSdkMcpEntry)
  if (cwd) {
    for (const name of Object.keys(botClaudeProjectMcpServers(sessionId, cwd))) {
      delete entries[name]
    }
  }
  return entries
}
