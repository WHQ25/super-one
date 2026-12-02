import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path'
import { homedir as osHomedir } from 'node:os'
import type { HarnessId, McpServerConfig, McpServerInfo } from '@superone/shared/agent-types'
import type { ResourceProvider } from '@superone/shared/environment/resource-rpc'
import { HARNESS_CAPABILITIES, type ToolReloadMode } from '@superone/shared/harness/harness-capabilities'
import { botHomePath, botSkillsDir, botToolsBinDir, isBotPathLinked } from './bot-home'
import { listMcpConfigs } from './mcp-config'
import { resolveProjectSuperoneHome } from './superone-home'

export const MAX_BOT_RELOAD_FAILED_ATTEMPTS = 2
export type BotToolsReloadScope = 'all' | 'mcp' | 'skill' | 'miniapp'
export type BotToolReloadKind = 'mcp' | 'skill'

export interface BotToolsFingerprint {
  servers: string
  skills: string
  apps: string
}

export interface BotServerProbeResult {
  name: string
  status: McpServerInfo['status'] | 'missing-secret' | 'disabled'
  error?: string
  tools?: string[]
  missingSecrets?: string[]
}

export interface BotToolsReloadResult {
  ok: boolean
  status: 'reloaded' | 'pending_reload' | 'no_changes' | 'failed'
  mode: ToolReloadMode
  added: string[]
  removed: string[]
  changedApps?: string[]
  servers: BotServerProbeResult[]
  skills: string[]
  apps: string[]
  cliTools: string[]
  hint?: string
  error?: string
}

export function assertBotToolName(name: string): string {
  const clean = typeof name === 'string' ? name.trim() : ''
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('.') || clean.includes('/') || clean.includes('\\')) {
    throw new Error(`Invalid tool name: ${name}`)
  }
  return clean
}

export function safeBotToolChildPath(baseDir: string, name: string): string {
  const segment = assertBotToolName(name)
  const root = resolve(baseDir)
  const target = resolve(root, segment)
  const rel = relative(root, target)
  if (!rel || isAbsolute(rel) || rel.startsWith('..') || rel !== segment) {
    throw new Error(`Invalid tool path: ${name}`)
  }
  return target
}

export const BOT_SECRET_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
const BOT_SECRET_PLACEHOLDER_RE = /\$\{superone:secret:([a-zA-Z][a-zA-Z0-9_-]{0,63})\}/g

export function botSecretRef(name: string): string {
  return `\${superone:secret:${name}}`
}

export function substituteBotSecretRefs(
  value: string,
  lookup: (name: string) => string | null,
): { value: string; missing: string[] } {
  const missing: string[] = []
  const resolved = value.replace(BOT_SECRET_PLACEHOLDER_RE, (full, name: string) => {
    const secret = lookup(name)
    if (secret === null || secret === '') {
      if (!missing.includes(name)) missing.push(name)
      return full
    }
    return secret
  })
  return { value: resolved, missing }
}

export function substituteBotMcpSecrets(
  configs: readonly McpServerConfig[],
  lookup: (name: string) => string | null,
): {
  configs: McpServerConfig[]
  missingSecrets: string[]
  missingSecretsByServer: Map<string, string[]>
} {
  const missingSet = new Set<string>()
  const missingSecretsByServer = new Map<string, string[]>()

  const resolveString = (serverName: string, input: string): string => {
    const { value, missing } = substituteBotSecretRefs(input, lookup)
    if (missing.length > 0) {
      const serverMissing = missingSecretsByServer.get(serverName) ?? []
      for (const name of missing) {
        missingSet.add(name)
        if (!serverMissing.includes(name)) serverMissing.push(name)
      }
      missingSecretsByServer.set(serverName, serverMissing)
    }
    return value
  }

  const resolveRecord = (serverName: string, record: Record<string, string> | undefined): Record<string, string> | undefined => {
    if (!record) return undefined
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(record)) {
      out[k] = typeof v === 'string' ? resolveString(serverName, v) : v
    }
    return out
  }

  const resolvedConfigs = configs.map((server) => {
    const env = resolveRecord(server.name, server.env)
    const headers = resolveRecord(server.name, server.headers)
    return {
      ...server,
      ...(env ? { env } : {}),
      ...(headers ? { headers } : {}),
    }
  })

  return {
    configs: resolvedConfigs,
    missingSecrets: [...missingSet],
    missingSecretsByServer,
  }
}

export function unsupportedBotSecretArgRefs(configs: readonly McpServerConfig[]): Map<string, string[]> {
  const unsupported = new Map<string, string[]>()
  for (const server of configs) {
    if (server.disabled || !server.args) continue
    const names: string[] = []
    for (const arg of server.args) {
      if (typeof arg !== 'string') continue
      for (const match of arg.matchAll(BOT_SECRET_PLACEHOLDER_RE)) {
        if (match[1] && !names.includes(match[1])) names.push(match[1])
      }
    }
    if (names.length > 0) unsupported.set(server.name, names)
  }
  return unsupported
}

export function resolveReadyBotMcpConfigs(
  configs: readonly McpServerConfig[],
  lookup: (name: string) => string | null,
): {
  configs: McpServerConfig[]
  missingSecrets: string[]
  missingSecretsByServer: Map<string, string[]>
  unsupportedArgRefsByServer: Map<string, string[]>
  blockedNames: Set<string>
} {
  const resolved = substituteBotMcpSecrets(configs, lookup)
  const unsupportedArgRefsByServer = unsupportedBotSecretArgRefs(configs)
  const blockedNames = new Set<string>([
    ...resolved.missingSecretsByServer.keys(),
    ...unsupportedArgRefsByServer.keys(),
  ])
  return {
    ...resolved,
    configs: resolved.configs.filter((server) => !blockedNames.has(server.name)),
    unsupportedArgRefsByServer,
    blockedNames,
  }
}

export function referencedBotSecretNames(configs: readonly McpServerConfig[]): string[] {
  const names = new Set<string>()
  const scan = (record?: Record<string, string>) => {
    if (!record) return
    for (const value of Object.values(record)) {
      if (typeof value !== 'string') continue
      for (const match of value.matchAll(BOT_SECRET_PLACEHOLDER_RE)) {
        if (match[1]) names.add(match[1])
      }
    }
  }
  for (const server of configs) {
    if (server.disabled) continue
    scan(server.env)
    scan(server.headers)
  }
  return [...names].sort()
}

export function resourceProviderFor(harnessId: HarnessId): ResourceProvider {
  return harnessId === 'codex' ? 'codex' : harnessId === 'dsh' ? 'dsh' : 'claude'
}

export function defaultBotAppsDir(botHome: string): string {
  return join(resolveProjectSuperoneHome(botHome), 'apps')
}

export function dirNames(path: string): string[] {
  try {
    return readdirSync(path).filter((name) => !name.startsWith('.') && statSync(join(path, name)).isDirectory()).sort()
  } catch {
    return []
  }
}

export function botCliTools(botHome: string): string[] {
  const binDir = botToolsBinDir(botHome)
  if (isBotPathLinked(botHome, binDir)) return []
  try {
    return readdirSync(binDir)
      .filter((name) => {
        if (name.startsWith('.')) return false
        const full = join(binDir, name)
        if (isBotPathLinked(botHome, full)) return false
        try {
          return statSync(full).isFile()
        } catch {
          return false
        }
      })
      .sort()
  } catch {
    return []
  }
}

export function botToolsBinPathIfSafe(botHome: string): string | null {
  const binDir = botToolsBinDir(botHome)
  if (isBotPathLinked(botHome, binDir)) return null
  try {
    return existsSync(binDir) && statSync(binDir).isDirectory() ? binDir : null
  } catch {
    return null
  }
}

export function prependBotCliPath(
  botHome: string | null | undefined,
  baseEnv?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const binDir = botHome ? botToolsBinPathIfSafe(botHome) : null
  if (!binDir) return { ...(baseEnv ?? {}) }
  const source = baseEnv ?? process.env
  const currentPath = source.PATH ?? process.env.PATH ?? ''
  const parts = currentPath ? currentPath.split(delimiter) : []
  if (parts.includes(binDir)) return { ...(baseEnv ?? {}) }
  return {
    ...(baseEnv ?? {}),
    PATH: currentPath ? `${binDir}${delimiter}${currentPath}` : binDir,
  }
}

export function botMcpServersFromHome(
  botHome: string,
  harnessId: HarnessId,
  onWarn?: (message: string) => void,
): McpServerConfig[] {
  if (HARNESS_CAPABILITIES[harnessId]?.botToolServers === 'none') return []
  try {
    return listMcpConfigs(resourceProviderFor(harnessId), botHome).filter((server) => server.scope === 'project')
  } catch (err) {
    onWarn?.(`reading the MCP servers of ${botHome} failed: ${String(err)}`)
    return []
  }
}

export function nodeBotHomeDir(botId: string, homeDir = osHomedir()): string {
  return botHomePath(resolveProjectSuperoneHome(homeDir), botId)
}

export function botCarriedMcpServersCore(
  botHome: string,
  harnessOrProvider: HarnessId | ResourceProvider,
  onWarn?: (message: string) => void,
): McpServerConfig[] {
  const harnessId = harnessOrProvider as HarnessId
  if (HARNESS_CAPABILITIES[harnessId]?.botToolServers !== 'any-cwd') return []
  return botMcpServersFromHome(botHome, harnessId, onWarn).filter(
    (server) => !server.disabled && server.name !== 'superone',
  )
}

export function mergeBotMcpConfigs(
  cwdConfigs: readonly McpServerConfig[],
  botHome: string,
  harnessId: HarnessId,
  opts?: { cwd?: string; secretLookup?: (name: string) => string | null; onWarn?: (message: string) => void },
): McpServerConfig[] {
  const ownNames = new Set(cwdConfigs.map((server) => server.name))
  const carried = botCarriedMcpServersCore(botHome, harnessId, opts?.onWarn).filter(
    (server) => !ownNames.has(server.name),
  )
  const lookup = opts?.secretLookup
  if (!lookup) return [...cwdConfigs, ...carried]
  const inBotHome = Boolean(opts?.cwd && resolve(opts.cwd) === resolve(botHome))
  const resolvedDisk = inBotHome
    ? cwdConfigs.flatMap((server) => (server.scope === 'project' ? resolveReadyBotMcpConfigs([server], lookup).configs : [server]))
    : [...cwdConfigs]
  return [...resolvedDisk, ...resolveReadyBotMcpConfigs(carried, lookup).configs]
}

export interface BotToolInventoryCore {
  support: 'any-cwd' | 'home-only' | 'none'
  servers: Array<{ name: string; type: McpServerConfig['type']; disabled: boolean }>
  skills: string[]
  apps: string[]
}

export function botToolInventoryCore(
  botHome: string,
  harnessId: HarnessId,
  opts?: { appsDir?: string; onWarn?: (message: string) => void },
): BotToolInventoryCore {
  const appsDir = opts?.appsDir ?? defaultBotAppsDir(botHome)
  return {
    support: HARNESS_CAPABILITIES[harnessId]?.botToolServers ?? 'home-only',
    servers: botMcpServersFromHome(botHome, harnessId, opts?.onWarn).map((server) => ({
      name: server.name,
      type: server.type,
      disabled: server.disabled === true,
    })),
    skills: dirNames(botSkillsDir(botHome)),
    apps: dirNames(appsDir),
  }
}

function appEntryHash(appsDir: string, app: string): string {
  const hash = createHash('sha1').update(app)
  const appDir = join(appsDir, app)
  try {
    const manifestRaw = readFileSync(join(appDir, 'manifest.json'), 'utf8')
    hash.update(manifestRaw)
    const parsed = JSON.parse(manifestRaw) as { main?: unknown }
    if (typeof parsed.main === 'string' && parsed.main) {
      try {
        hash.update(String(statSync(join(appDir, parsed.main)).mtimeMs))
      } catch {
        hash.update('missing-main')
      }
    }
  } catch {
    hash.update('missing-manifest')
  }
  try {
    hash.update(String(statSync(appDir).mtimeMs))
  } catch {
    hash.update('missing-dir')
  }
  return hash.digest('hex')
}

export function botAppHashesCore(botHome: string, appsDir = defaultBotAppsDir(botHome)): Map<string, string> {
  const hashes = new Map<string, string>()
  for (const app of dirNames(appsDir)) {
    hashes.set(app, appEntryHash(appsDir, app))
  }
  return hashes
}

export function botToolsFingerprintsCore(
  botHome: string,
  harnessId: HarnessId,
  opts?: { appsDir?: string; secretVersion?: (names: string[]) => string; onWarn?: (message: string) => void },
): BotToolsFingerprint {
  const appsDir = opts?.appsDir ?? defaultBotAppsDir(botHome)
  const serversList = botMcpServersFromHome(botHome, harnessId, opts?.onWarn)
  const serversHash = createHash('sha1').update(JSON.stringify(serversList))
  if (opts?.secretVersion) {
    serversHash.update(opts.secretVersion(referencedBotSecretNames(serversList)))
  }
  const servers = serversHash.digest('hex')
  const skillsHash = createHash('sha1')
  const skillsRoot = botSkillsDir(botHome)
  for (const skill of dirNames(skillsRoot)) {
    skillsHash.update(skill)
    try {
      const skillMd = join(skillsRoot, skill, 'SKILL.md')
      skillsHash.update(readFileSync(skillMd))
      skillsHash.update(String(statSync(skillMd).mtimeMs))
    } catch {
      skillsHash.update('missing-skill-md')
    }
  }
  const appsHash = createHash('sha1')
  for (const [app, digest] of botAppHashesCore(botHome, appsDir)) {
    appsHash.update(app).update(digest)
  }
  return {
    servers,
    skills: skillsHash.digest('hex'),
    apps: appsHash.digest('hex'),
  }
}

export function botToolEntriesSet(inventory: BotToolInventoryCore): Set<string> {
  return new Set([
    ...inventory.servers.filter((server) => !server.disabled).map((server) => `server:${server.name}`),
    ...inventory.skills.map((skill) => `skill:${skill}`),
    ...inventory.apps.map((app) => `app:${app}`),
  ])
}

export function combinedReloadMode(
  harnessId: HarnessId,
  serversChanged: boolean,
  skillsChanged: boolean,
  canLive?: { mcp?: boolean; skill?: boolean },
): ToolReloadMode {
  const caps = HARNESS_CAPABILITIES[harnessId]?.botToolReload ?? { mcp: 'rebuild', skill: 'rebuild', miniapp: 'instant' }
  const resolveKind = (kind: BotToolReloadKind, raw: ToolReloadMode): ToolReloadMode => {
    if ((raw === 'live' || raw === 'next-turn') && canLive?.[kind] === false) return 'rebuild'
    return raw
  }
  const modes: ToolReloadMode[] = []
  if (serversChanged && caps.mcp !== 'unsupported') modes.push(resolveKind('mcp', caps.mcp))
  if (skillsChanged && caps.skill !== 'unsupported') modes.push(resolveKind('skill', caps.skill))
  if (modes.includes('rebuild')) return 'rebuild'
  if (modes.includes('next-turn')) return 'next-turn'
  if (modes.includes('live')) return 'live'
  return 'instant'
}

export function formatBotServerSummary(servers: readonly BotServerProbeResult[]): string[] {
  return servers.map((server) => {
    const tools = server.tools?.length ? ` (${server.tools.length} tools: ${server.tools.slice(0, 8).join(', ')})` : ''
    const detail = server.error ? ` — ${server.error}` : ''
    const missing = server.missingSecrets?.length ? ` [missing secret: ${server.missingSecrets.join(', ')}]` : ''
    return `- ${server.name}: ${server.status}${tools}${missing}${detail}`
  })
}

export function reloadTurnTextCore(
  added: string[],
  removed: string[],
  available: Set<string>,
  opts?: {
    servers?: readonly BotServerProbeResult[]
    continueWith?: string
    error?: string
  },
): string {
  const list = (items: Iterable<string>) => [...items].join(', ') || 'none'
  const lines = [
    '<superone-tools-reloaded>',
    `Your own tools changed and were reloaded for your next turn. Added: ${list(added)}. Removed: ${list(removed)}.`,
    `Now available from your home: ${list(available)}.`,
  ]
  if (opts?.servers && opts.servers.length > 0) {
    lines.push('Verified MCP server status:')
    lines.push(...formatBotServerSummary(opts.servers))
  }
  if (opts?.error) {
    lines.push(`Reload warning: ${opts.error}`)
  }
  if (opts?.continueWith?.trim()) {
    lines.push('<continue-with>')
    lines.push(opts.continueWith.trim())
    lines.push('</continue-with>')
  }
  lines.push('</superone-tools-reloaded>')
  return lines.join('\n')
}

export function buildBotServerProbeResults(
  inventory: BotToolInventoryCore,
  missingSecretsByServer: ReadonlyMap<string, string[]> | undefined,
  liveStatuses: readonly McpServerInfo[],
  unsupportedArgRefsByServer?: ReadonlyMap<string, string[]>,
): BotServerProbeResult[] {
  const statusMap = new Map(liveStatuses.map((s) => [s.name, s]))
  return inventory.servers.map((server) => {
    if (server.disabled) return { name: server.name, status: 'disabled' }
    const badArgs = unsupportedArgRefsByServer?.get(server.name)
    if (badArgs && badArgs.length > 0) {
      return {
        name: server.name,
        status: 'missing-secret',
        missingSecrets: badArgs,
        error: `Secret placeholders (${badArgs.map(botSecretRef).join(', ')}) are only supported in env and headers, not args.`,
      }
    }
    const missing = missingSecretsByServer?.get(server.name)
    if (missing && missing.length > 0) {
      return {
        name: server.name,
        status: 'missing-secret',
        missingSecrets: missing,
        error: `Missing secret(s): ${missing.join(', ')}. Call bot_request_secret to collect them.`,
      }
    }
    const live = statusMap.get(server.name)
    if (!live) return { name: server.name, status: 'pending' }
    return {
      name: server.name,
      status: live.status,
      ...(live.error ? { error: live.error } : {}),
      ...(live.tools ? { tools: live.tools.map((tool) => tool.name) } : {}),
    }
  })
}

export function resolveBotRetryFingerprint(
  before: BotToolsFingerprint,
  next: BotToolsFingerprint,
  keepUnsealedForRetry: boolean,
): BotToolsFingerprint {
  if (!keepUnsealedForRetry) return next
  return {
    servers: before.servers,
    skills: before.skills,
    apps: next.apps,
  }
}
