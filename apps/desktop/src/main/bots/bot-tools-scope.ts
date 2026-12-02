import { join } from 'node:path'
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
  type BotToolInventoryCore,
} from '@superone/runtime/fs/bot-tools'
import { saveMcpConfig } from '@superone/runtime/fs/mcp-config'
import { toClaudeSdkMcpEntry, type ClaudeSdkMcpEntry } from '@superone/runtime/fs/mcp-merge'
import log from '../logger'
import { projectSuperoneHome } from '../superone-home'

export { botCliTools, resourceProviderFor }
export type BotToolInventory = BotToolInventoryCore

export function botAppsDir(botHome: string): string {
  return join(projectSuperoneHome(botHome), 'apps')
}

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

export function botToolsFingerprints(botHome: string, harnessId: HarnessId): { servers: string; skills: string; apps: string } {
  return botToolsFingerprintsCore(botHome, harnessId, {
    appsDir: botAppsDir(botHome),
    onWarn: (msg) => log.warn('[bots] %s', msg),
  })
}

export function botToolsFingerprint(botHome: string, harnessId: HarnessId): string {
  const { servers, skills, apps } = botToolsFingerprints(botHome, harnessId)
  return `${servers}:${skills}:${apps}`
}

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
) => { configs: McpServerConfig[]; missingSecrets: string[] }

let sessionScope: ((sessionId: string) => BotScope | null) | null = null
let secretResolver: BotMcpSecretResolver | null = null

export function setBotToolScopeResolver(resolver: typeof sessionScope): void {
  sessionScope = resolver
}

export function setBotMcpSecretResolver(resolver: BotMcpSecretResolver | null): void {
  secretResolver = resolver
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
  if (!scope.botId || !secretResolver || configs.length === 0) return [...configs]
  const resolved = secretResolver(scope.botId, configs)
  if (resolved.missingSecrets.length > 0) {
    log.warn('[bots] missing secrets for bot %s MCP servers: %s', scope.botId, resolved.missingSecrets.join(', '))
  }
  return resolved.configs
}

export function botMcpConfigsForSession(sessionId: string | undefined): McpServerConfig[] {
  const scope = sessionId ? sessionScope?.(sessionId) : null
  if (!scope) return []
  return resolveForScope(scope, botCarriedMcpServers(scope.home, scope.harnessId))
}

export function withBotMcpServers(configs: readonly McpServerConfig[], sessionId: string | undefined): McpServerConfig[] {
  const scope = sessionId ? sessionScope?.(sessionId) : null
  const resolvedDisk = scope ? resolveForScope(scope, configs) : configs
  const names = new Set(resolvedDisk.map((config) => config.name))
  return [...resolvedDisk, ...botMcpConfigsForSession(sessionId).filter((server) => !names.has(server.name))]
}

export function botMcpServersForSession(sessionId: string): Record<string, ClaudeSdkMcpEntry> {
  return mcpServerEntries(botMcpConfigsForSession(sessionId), toClaudeSdkMcpEntry)
}
