/**
 * A bot's home folder (`BOT_HOME`) and the folder its bots share. The home is
 * the bot: `bot.json` mirrors its definition so the folder alone can recreate
 * it, `SOUL.md` and `memory/` are plain Markdown it edits with file tools.
 *
 *   <superoneHome>/bots/shared/USER.md
 *   <superoneHome>/bots/<botId>/{bot.json, SOUL.md, memory/}
 *
 * No `CLAUDE.md` or `AGENTS.md` is ever written here: harnesses load those from
 * the cwd and its parents, and the host already puts these files in the prompt.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const BOTS_DIRNAME = 'bots'
export const BOT_SHARED_DIRNAME = 'shared'
export const BOT_MACHINES_DIRNAME = 'machines'
export const BOT_JSON = 'bot.json'
export const BOT_SOUL = 'SOUL.md'
export const BOT_USER = 'USER.md'
export const BOT_MACHINE = 'MACHINE.md'
export const BOT_MEMORY_DIRNAME = 'memory'

export type BotMachineTarget = { kind: 'host' } | { kind: 'remote' | 'sandbox'; environmentId: string }

const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export const DEFAULT_USER_MD = `# The user

Short directives every bot follows ("Always…", "Never…", "Prefer…"). Replace a
line in place when a preference changes; history belongs in a memory note.

- Name:
- Timezone:
- Language:
`

export const DEFAULT_MACHINE_MD = `# This machine

Facts and preferences specific to this computer, shared by every bot running on
it (available harnesses, local tools, paths, quirks). Cross-machine user
preferences belong in USER.md. Replace a line in place when a machine detail
changes; history belongs in a memory note.

- Harnesses:
- Tools:
- Paths:
- Quirks:
`

function assertBotId(botId: string): void {
  if (!BOT_ID.test(botId) || botId === BOT_SHARED_DIRNAME || botId === BOT_MACHINES_DIRNAME) throw new Error(`Invalid bot id: ${botId}`)
}

export function botsRoot(superoneHome: string): string {
  return join(superoneHome, BOTS_DIRNAME)
}

export function botSharedDir(superoneHome: string): string {
  return join(botsRoot(superoneHome), BOT_SHARED_DIRNAME)
}

export function botUserFile(superoneHome: string): string {
  return join(botSharedDir(superoneHome), BOT_USER)
}

export function botMachineKey(computer?: BotMachineTarget | null): string {
  if (!computer || computer.kind === 'host') return 'host'
  const safeEnvId = computer.environmentId.replace(/[^A-Za-z0-9._-]/g, '_')
  return `${computer.kind}-${safeEnvId}`
}

export function botMachineDir(superoneHome: string, computer?: BotMachineTarget | null): string {
  return join(botsRoot(superoneHome), BOT_MACHINES_DIRNAME, botMachineKey(computer))
}

export function botMachineFile(superoneHome: string, computer?: BotMachineTarget | null): string {
  return join(botMachineDir(superoneHome, computer), BOT_MACHINE)
}

export function botHomePath(superoneHome: string, botId: string): string {
  assertBotId(botId)
  return join(botsRoot(superoneHome), botId)
}

export function botMemoryDir(botHome: string): string {
  return join(botHome, BOT_MEMORY_DIRNAME)
}

/**
 * `path` or a folder between it and `root` is a symbolic link. A sandboxed bot
 * has its home and the shared folder mounted into its container and can plant
 * a link there; the host reads and writes these files only where there is
 * none, so a link never makes it read or overwrite something of the user's.
 */
export function isBotPathLinked(root: string, path: string): boolean {
  const stop = resolve(root)
  for (let current = resolve(path); current.startsWith(stop + sep); current = dirname(current)) {
    try {
      if (lstatSync(current).isSymbolicLink()) return true
    } catch {
      // Not there yet: nothing to follow.
    }
  }
  return false
}

/** A bot file's text; null when it is missing, unreadable or reached through a link. */
export function readBotText(root: string, path: string): string | null {
  if (isBotPathLinked(root, path)) return null
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** Write a bot file; refused when the path goes through a link. */
export function writeBotText(root: string, path: string, text: string): void {
  if (isBotPathLinked(root, path)) throw new Error(`Refusing to write through a link: ${path}`)
  writeFileSync(path, text, 'utf8')
}

/**
 * Mirror the definition into the home. `bot.json` is the host's file: a link
 * planted in its place is removed, not followed, so saving a bot never fails
 * on it.
 */
export function writeBotJson(botHome: string, definition: unknown): void {
  const path = join(botHome, BOT_JSON)
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(path)
  writeBotText(botHome, path, `${JSON.stringify(definition, null, 2)}\n`)
}

/** `bots/shared/USER.md` once; an existing file is the user's and is never rewritten. */
export function ensureBotShared(superoneHome: string): void {
  mkdirSync(botSharedDir(superoneHome), { recursive: true })
  const user = botUserFile(superoneHome)
  if (!existsSync(user)) writeFileSync(user, DEFAULT_USER_MD, { encoding: 'utf8', flag: 'wx' })
}

/**
 * Create (or complete) a bot's home: the folder, an empty `memory/`, `bot.json`,
 * and `SOUL.md` when given one and none exists yet.
 */
export function ensureBotMachine(superoneHome: string, computer?: BotMachineTarget | null): string {
  mkdirSync(botMachineDir(superoneHome, computer), { recursive: true })
  const machine = botMachineFile(superoneHome, computer)
  if (!existsSync(machine)) writeFileSync(machine, DEFAULT_MACHINE_MD, { encoding: 'utf8', flag: 'wx' })
  return machine
}

export function createBotHome(superoneHome: string, botId: string, input: { definition: unknown; soul?: string; computer?: BotMachineTarget | null }): string {
  const home = botHomePath(superoneHome, botId)
  ensureBotShared(superoneHome)
  ensureBotMachine(superoneHome, input.computer)
  mkdirSync(botMemoryDir(home), { recursive: true })
  ensureBotSkillsLink(home)
  writeBotJson(home, input.definition)
  const soul = join(home, BOT_SOUL)
  if (input.soul?.trim() && !existsSync(soul)) writeFileSync(soul, `${input.soul.trim()}\n`, { encoding: 'utf8', flag: 'wx' })
  return home
}

/**
 * Delete a bot's home for good: soul, memory, tools and checkouts. False when
 * there was none. A home that is a link is unlinked, never followed.
 */
export function removeBotHome(superoneHome: string, botId: string): boolean {
  const home = botHomePath(superoneHome, botId)
  if (!lstatSync(home, { throwIfNoEntry: false })) return false
  rmSync(home, { recursive: true, force: true })
  return true
}

export const BOT_PROJECTS_DIRNAME = 'projects'

/** `BOT_HOME/projects`: the bot's own checkouts, one folder per repository key. */
export function botProjectsDir(botHome: string): string {
  return join(botHome, BOT_PROJECTS_DIRNAME)
}

/**
 * The repository key of a path inside one of the bot's checkouts
 * (`BOT_HOME/projects/<key>/…`), or undefined anywhere else — `BOT_HOME`
 * itself is not a project for the bot's memory.
 */
export function botCheckoutProjectKey(botHome: string, path: string): string | undefined {
  const root = botProjectsDir(botHome)
  const rel = relative(root, resolve(path))
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined
  const key = rel.split(sep)[0]
  return key && key !== '.' ? key : undefined
}

/** A bot's skills: `BOT_HOME/.agents/skills`, which Codex and most harnesses read. */
export function botSkillsDir(botHome: string): string {
  return join(botHome, '.agents', 'skills')
}

export function botToolsBinDir(botHome: string): string {
  return join(botHome, '.tools', 'bin')
}

/**
 * Claude reads `.claude/skills`; it is linked to `.agents/skills` so a bot keeps
 * one skills folder whatever its harness. An existing `.claude/skills` is left alone.
 */
export function ensureBotSkillsLink(botHome: string): void {
  const target = botSkillsDir(botHome)
  mkdirSync(target, { recursive: true })
  const link = join(botHome, '.claude', 'skills')
  try {
    lstatSync(link)
    return
  } catch {
    // Missing: create it.
  }
  mkdirSync(join(botHome, '.claude'), { recursive: true })
  try {
    symlinkSync(join('..', '.agents', 'skills'), link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    // A filesystem without links: Claude simply has no bot skills there.
  }
}
