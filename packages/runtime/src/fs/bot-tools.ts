import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { homedir as osHomedir } from 'node:os'
import type { HarnessId, McpServerConfig } from '@superone/shared/agent-types'
import type { ResourceProvider } from '@superone/shared/environment/resource-rpc'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { botHomePath, botSkillsDir, botToolsBinDir, isBotPathLinked } from './bot-home'
import { listMcpConfigs } from './mcp-config'
import { resolveProjectSuperoneHome } from './superone-home'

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
    const args = server.args ? server.args.map((arg) => (typeof arg === 'string' ? resolveString(server.name, arg) : arg)) : undefined
    const env = resolveRecord(server.name, server.env)
    const headers = resolveRecord(server.name, server.headers)
    return {
      ...server,
      ...(args ? { args } : {}),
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
  harnessId: HarnessId,
  onWarn?: (message: string) => void,
): McpServerConfig[] {
  if (HARNESS_CAPABILITIES[harnessId]?.botToolServers !== 'any-cwd') return []
  return botMcpServersFromHome(botHome, harnessId, onWarn).filter(
    (server) => !server.disabled && server.name !== 'superone',
  )
}

export function mergeBotMcpConfigs(
  cwdConfigs: readonly McpServerConfig[],
  botHome: string,
  harnessId: HarnessId,
  opts?: { secretLookup?: (name: string) => string | null; onWarn?: (message: string) => void },
): McpServerConfig[] {
  const ownNames = new Set(cwdConfigs.map((server) => server.name))
  const carried = botCarriedMcpServersCore(botHome, harnessId, opts?.onWarn).filter(
    (server) => !ownNames.has(server.name),
  )
  const combined = [...cwdConfigs, ...carried]
  return opts?.secretLookup ? substituteBotMcpSecrets(combined, opts.secretLookup).configs : combined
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
      }
    }
  } catch {
  }
  try {
    hash.update(String(statSync(appDir).mtimeMs))
  } catch {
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
  opts?: { appsDir?: string; onWarn?: (message: string) => void },
): { servers: string; skills: string; apps: string } {
  const appsDir = opts?.appsDir ?? defaultBotAppsDir(botHome)
  const servers = createHash('sha1')
    .update(JSON.stringify(botMcpServersFromHome(botHome, harnessId, opts?.onWarn)))
    .digest('hex')
  const skillsHash = createHash('sha1')
  const skillsRoot = botSkillsDir(botHome)
  for (const skill of dirNames(skillsRoot)) {
    skillsHash.update(skill)
    try {
      const skillMd = join(skillsRoot, skill, 'SKILL.md')
      skillsHash.update(readFileSync(skillMd))
      skillsHash.update(String(statSync(skillMd).mtimeMs))
    } catch {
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
