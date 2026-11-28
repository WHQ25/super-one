/**
 * A bot's own tools (docs/features/bots.md §A bot's own tools): MCP servers in
 * its harness's project config in `BOT_HOME`, skills in
 * `BOT_HOME/.agents/skills` (linked as `.claude/skills`), mini-apps in
 * `BOT_HOME/.superone/apps`. Sessions whose cwd is `BOT_HOME` read them the
 * way any project's are read; where the host builds the harness's server list
 * (`botToolServers: 'any-cwd'`), a work session whose cwd is a checkout gets
 * them too, through `withBotMcpServers` / `botMcpServersForSession`.
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { HarnessId, McpServerConfig } from '@superone/shared/agent-types'
import type { ResourceProvider } from '@superone/shared/environment/resource-rpc'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { botSkillsDir } from '@superone/runtime/fs/bot-home'
import { listMcpConfigs, saveMcpConfig } from '@superone/runtime/fs/mcp-config'
import { toClaudeSdkMcpEntry, type ClaudeSdkMcpEntry } from '@superone/runtime/fs/mcp-merge'
import log from '../logger'
import { projectSuperoneHome } from '../superone-home'

export function resourceProviderFor(harnessId: HarnessId): ResourceProvider {
  return harnessId === 'codex' ? 'codex' : harnessId === 'dsh' ? 'dsh' : 'claude'
}

/** Where mini-apps of the bot's home project live (the project scope `getProjectAppsDir` reads). */
export function botAppsDir(botHome: string): string {
  return join(projectSuperoneHome(botHome), 'apps')
}

function dirNames(path: string): string[] {
  try {
    return readdirSync(path).filter((name) => !name.startsWith('.') && statSync(join(path, name)).isDirectory()).sort()
  } catch {
    return []
  }
}

/** The bot's own servers: its home's project scope only, never the user-level ones every session has. */
export function botMcpServers(botHome: string, harnessId: HarnessId): McpServerConfig[] {
  if (HARNESS_CAPABILITIES[harnessId]?.botToolServers === 'none') return []
  try {
    return listMcpConfigs(resourceProviderFor(harnessId), botHome).filter((server) => server.scope === 'project')
  } catch (err) {
    log.warn('[bots] reading the MCP servers of %s failed: %s', botHome, String(err))
    return []
  }
}

export interface BotToolInventory {
  support: 'any-cwd' | 'home-only' | 'none'
  servers: Array<{ name: string; type: McpServerConfig['type']; disabled: boolean }>
  skills: string[]
  apps: string[]
}

export function botToolInventory(botHome: string, harnessId: HarnessId): BotToolInventory {
  return {
    support: HARNESS_CAPABILITIES[harnessId]?.botToolServers ?? 'home-only',
    servers: botMcpServers(botHome, harnessId).map((server) => ({ name: server.name, type: server.type, disabled: server.disabled === true })),
    skills: dirNames(botSkillsDir(botHome)),
    apps: dirNames(botAppsDir(botHome)),
  }
}

/**
 * The bot's enabled servers a launch carries into any cwd: what a work session
 * in a checkout gets on top of its own. Empty where the harness only reads its
 * cwd's config.
 */
export function botCarriedMcpServers(botHome: string, harnessId: HarnessId): McpServerConfig[] {
  if (HARNESS_CAPABILITIES[harnessId]?.botToolServers !== 'any-cwd') return []
  return botMcpServers(botHome, harnessId).filter((server) => !server.disabled && server.name !== 'superone')
}

/** Servers keyed by name in one harness's own entry shape. */
export function mcpServerEntries<T>(servers: readonly McpServerConfig[], toEntry: (server: McpServerConfig) => T | null): Record<string, T> {
  const out: Record<string, T> = {}
  for (const server of servers) {
    const entry = toEntry(server)
    if (entry) out[server.name] = entry
  }
  return out
}

/** SDK `mcpServers` entries: what Claude is handed at launch so a work session in a checkout has the bot's servers. */
export function botSdkMcpServers(botHome: string, harnessId: HarnessId): Record<string, ClaudeSdkMcpEntry> {
  return mcpServerEntries(botCarriedMcpServers(botHome, harnessId), toClaudeSdkMcpEntry)
}

/**
 * What the session loaded, hashed in two parts: its servers, and its skill
 * files and app folders. A change to the servers alone can be reloaded live
 * where the harness supports it.
 */
export function botToolsFingerprints(botHome: string, harnessId: HarnessId): { servers: string; other: string } {
  const servers = createHash('sha1').update(JSON.stringify(botMcpServers(botHome, harnessId))).digest('hex')
  const hash = createHash('sha1')
  for (const skill of dirNames(botSkillsDir(botHome))) {
    hash.update(skill)
    try { hash.update(readFileSync(join(botSkillsDir(botHome), skill, 'SKILL.md'))) } catch { /* a skill without SKILL.md */ }
  }
  for (const app of dirNames(botAppsDir(botHome))) {
    hash.update(app)
    try { hash.update(String(statSync(join(botAppsDir(botHome), app)).mtimeMs)) } catch { /* removed meanwhile */ }
  }
  return { servers, other: hash.digest('hex') }
}

/** Both parts as one hash. */
export function botToolsFingerprint(botHome: string, harnessId: HarnessId): string {
  const { servers, other } = botToolsFingerprints(botHome, harnessId)
  return `${servers}:${other}`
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
      saveMcpConfig(toProvider, server.name, { type, command, args, env, url, headers, bearerTokenFile }, 'project', botHome)
      copied.push(server.name)
    } catch (err) {
      log.warn('[bots] copying MCP server %s to %s failed: %s', server.name, to, String(err))
    }
  }
  return copied
}

let sessionScope: ((sessionId: string) => { home: string; harnessId: HarnessId } | null) | null = null

/** Bound from main: the bot home and harness of a bot's session. */
export function setBotToolScopeResolver(resolver: typeof sessionScope): void {
  sessionScope = resolver
}

/** The bot's carried servers for one session; empty for a session no bot owns. */
export function botMcpConfigsForSession(sessionId: string | undefined): McpServerConfig[] {
  const scope = sessionId ? sessionScope?.(sessionId) : null
  return scope ? botCarriedMcpServers(scope.home, scope.harnessId) : []
}

/**
 * A harness's server list read from the cwd, plus the session's bot servers it
 * does not name yet: the cwd's own config wins on a shared name (in `BOT_HOME`
 * they are the same entries).
 */
export function withBotMcpServers(configs: readonly McpServerConfig[], sessionId: string | undefined): McpServerConfig[] {
  const names = new Set(configs.map((config) => config.name))
  return [...configs, ...botMcpConfigsForSession(sessionId).filter((server) => !names.has(server.name))]
}

/** The bot's servers for a Claude launch; empty for any other session. */
export function botMcpServersForSession(sessionId: string): Record<string, ClaudeSdkMcpEntry> {
  return mcpServerEntries(botMcpConfigsForSession(sessionId), toClaudeSdkMcpEntry)
}
