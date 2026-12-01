/**
 * What a bot archive installs, read from the folder it was unpacked in
 * (docs/features/bots.md §Moving a bot): the import dialog lists it, and the
 * user unticks the MCP servers and skills not wanted.
 */

import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { McpServerConfig } from '@superone/shared/agent-types'
import type { ResourceProvider } from '@superone/shared/environment/resource-rpc'
import { BOT_IMPORT_SOUL_MAX, type BotImportContents, type BotImportExclusions, type BotImportServer } from '@superone/shared/bot-management'
import { listBotArchiveSkills } from '@superone/runtime/fs/bot-archive'
import { BOT_SOUL, isBotPathLinked, readBotText } from '@superone/runtime/fs/bot-home'
import { deleteMcpConfig, listScopeMcpConfigs } from '@superone/runtime/fs/mcp-config'
import { botAppsDir } from './bot-tools-scope'

/**
 * Where a home keeps the bot's servers: `.mcp.json` and `.codex/config.toml`.
 * Both count whatever the bot's harness, since a harness change reads the other.
 */
const SERVER_PROVIDERS: readonly ResourceProvider[] = ['claude', 'codex']

function homeServers(home: string): Array<{ provider: ResourceProvider; server: McpServerConfig }> {
  return SERVER_PROVIDERS.flatMap((provider) => listScopeMcpConfigs(provider, 'project', home).map((server) => ({ provider, server })))
}

/** An archive is anyone's file: its fields are whatever it says they are. */
function names(value: unknown): string[] {
  return value && typeof value === 'object' ? Object.keys(value) : []
}

/**
 * Everything the entry could start or reach, not only what its `type` picks:
 * an entry can name a command and a URL, and which one runs is the harness's
 * choice. A token file is listed too, since its contents go to that URL.
 */
function launchesOf(server: McpServerConfig): string[] {
  const args = Array.isArray(server.args) ? server.args : []
  const command = [server.command, ...args].filter((part) => part !== undefined && part !== null).map(String).join(' ')
  const text = (value: unknown): string => (value === undefined || value === null || value === '' ? '' : String(value))
  const tokenFile = text(server.bearerTokenFile)
  return [command, text(server.url), tokenFile && `bearerTokenFile: ${tokenFile}`].filter(Boolean)
}

function addAll(into: string[], values: readonly string[]): void {
  for (const value of values) if (value && !into.includes(value)) into.push(value)
}

export function readBotImportContents(dir: string): BotImportContents {
  const servers = new Map<string, BotImportServer>()
  for (const { server } of homeServers(dir)) {
    const entry = servers.get(server.name) ?? { name: server.name, launches: [], env: [], headers: [] }
    addAll(entry.launches, launchesOf(server))
    addAll(entry.env, names(server.env))
    addAll(entry.headers, names(server.headers))
    servers.set(server.name, entry)
  }
  const soul = readBotText(dir, join(dir, BOT_SOUL))?.trim()
  return {
    ...(soul ? { soul: soul.slice(0, BOT_IMPORT_SOUL_MAX) } : {}),
    ...(soul && soul.length > BOT_IMPORT_SOUL_MAX ? { soulCut: true as const } : {}),
    servers: [...servers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    skills: listBotArchiveSkills(dir),
    apps: appNames(dir),
  }
}

function appNames(dir: string): string[] {
  const apps = botAppsDir(dir)
  if (isBotPathLinked(dir, apps)) return []
  try {
    return readdirSync(apps, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  } catch {
    return []
  }
}

/** The exclusions that name something the dialog listed; anything else the renderer sent is dropped. */
export function listedExclusions(contents: BotImportContents | undefined, exclude: unknown): Required<BotImportExclusions> {
  const picked = (value: unknown, listed: readonly string[]): string[] =>
    Array.isArray(value) ? listed.filter((name) => value.includes(name)) : []
  const input = (exclude && typeof exclude === 'object' ? exclude : {}) as BotImportExclusions
  return {
    servers: picked(input.servers, (contents?.servers ?? []).map((server) => server.name)),
    skills: picked(input.skills, (contents?.skills ?? []).map((skill) => skill.name)),
  }
}

/**
 * Take the unticked servers out of a home the archive was just copied into.
 * Throws when one is still there afterwards, so the caller never keeps a bot
 * holding a server the user said no to.
 */
export function removeImportedServers(home: string, excluded: readonly string[]): void {
  if (!excluded.length) return
  const unwanted = (): Array<{ provider: ResourceProvider; server: McpServerConfig }> =>
    homeServers(home).filter(({ server }) => excluded.includes(server.name))
  // A name can sit in more than one of a provider's files; each pass takes it out of one.
  for (let pass = 0; pass < 4; pass++) {
    const left = unwanted()
    if (!left.length) return
    for (const { provider, server } of left) deleteMcpConfig(provider, server.name, 'project', home)
  }
  const left = unwanted()
  if (left.length) throw new Error(`Could not leave out the MCP server ${left.map(({ server }) => `"${server.name}"`).join(', ')}. Nothing was imported.`)
}
