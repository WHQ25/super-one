/**
 * What a bot archive installs, read from the folder it was unpacked in
 * (docs/features/bots.md §Moving a bot): the import dialog lists it, the user
 * unticks the MCP servers and skills not wanted, and nothing the dialog does
 * not list is installed unless the user asks for the rest.
 */

import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { McpServerConfig } from '@superone/shared/agent-types'
import type { ResourceProvider } from '@superone/shared/environment/resource-rpc'
import { BOT_IMPORT_SOUL_MAX, type BotImportContents, type BotImportExclusions, type BotImportServer } from '@superone/shared/bot-management'
import { installBotArchive, listBotArchiveRest, listBotArchiveSkills } from '@superone/runtime/fs/bot-archive'
import { BOT_MEMORY_DIRNAME, BOT_SOUL, isBotPathLinked, readBotText } from '@superone/runtime/fs/bot-home'
import { BOT_BEHAVIORS_DIR, BOT_ACTIONS_DIR, isTestFileName } from '@superone/runtime/bot'
import { copyProjectMcpConfigs, deleteMcpConfig, listScopeMcpConfigs } from '@superone/runtime/fs/mcp-config'
import { botAppsDir } from './bot-tools-scope'

/** How many of the files left behind the dialog names. */
const REST_SAMPLE = 5
const PROGRAMS = [BOT_BEHAVIORS_DIR, BOT_ACTIONS_DIR]

/** Holds nothing a harness reads but servers, and those are installed from it one by one: not a file left behind. */
const SERVERS_FILE = '.mcp.json'

/**
 * What the dialog lists besides skills and servers, by its path in the home:
 * the soul, the memory and the mini-apps. An install copies these, the ticked
 * skills and the ticked servers, and nothing else unless asked.
 */
function listedPaths(dir: string): string[] {
  return [BOT_SOUL, BOT_MEMORY_DIRNAME, relative(dir, botAppsDir(dir))]
}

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
  const memory = `${BOT_MEMORY_DIRNAME}/`
  const files = listBotArchiveRest(dir, [])
  const programs: NonNullable<BotImportContents['programs']> = files
    .filter(path => PROGRAMS.includes(path.split('/')[0]!.toLowerCase()))
    .map(path => ({
      path, size:statSync(join(dir,path)).size,
      kind: isTestFileName(path) ? 'test' : path.toLowerCase() === 'behaviors/pipeline.json' ? 'manifest'
        : path.toLowerCase().startsWith('actions/') ? 'action' : 'behavior',
    }))
  const rest = listBotArchiveRest(dir, [...listedPaths(dir), ...PROGRAMS]).filter((path) => path.toLowerCase() !== SERVERS_FILE)
  return {
    ...(soul ? { soul: soul.slice(0, BOT_IMPORT_SOUL_MAX) } : {}),
    ...(soul && soul.length > BOT_IMPORT_SOUL_MAX ? { soulCut: true as const } : {}),
    servers: [...servers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    skills: listBotArchiveSkills(dir),
    apps: appNames(dir),
    ...(programs.length ? {programs} : {}),
    memory: files.filter((path) => path.toLowerCase().startsWith(memory)).length,
    rest: { count: rest.length, sample: rest.slice(0, REST_SAMPLE) },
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

export function listedExclusions(contents: BotImportContents | undefined, exclude: unknown): Required<BotImportExclusions> {
  const picked = (value: unknown, listed: readonly string[]): string[] =>
    Array.isArray(value) ? listed.filter((name) => value.includes(name)) : []
  const input = (exclude && typeof exclude === 'object' ? exclude : {}) as BotImportExclusions
  return {
    servers: picked(input.servers, (contents?.servers ?? []).map((server) => server.name)),
    skills: picked(input.skills, (contents?.skills ?? []).map((skill) => skill.name)),
    programs: picked(input.programs, (contents?.programs ?? []).map((program) => program.path)),
  }
}

export function installBotImport(
  dir: string,
  home: string,
  exclude: Required<BotImportExclusions>,
  copyRest: boolean,
  includePrograms = false,
): void {
  const skipPaths = includePrograms ? exclude.programs : PROGRAMS
  if (copyRest) {
    installBotArchive(dir, home, { skipPaths, skipSkills: exclude.skills })
  } else {
    const only = includePrograms ? [...listedPaths(dir), ...PROGRAMS] : listedPaths(dir)
    installBotArchive(dir, home, { skipPaths, skipSkills: exclude.skills, only })
    const keep = new Set(homeServers(dir).map(({ server }) => server.name).filter((name) => !exclude.servers.includes(name)))
    for (const provider of SERVER_PROVIDERS) copyProjectMcpConfigs(provider, dir, home, keep)
  }
  removeImportedServers(home, exclude.servers)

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
