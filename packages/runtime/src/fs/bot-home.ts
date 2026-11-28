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

import { existsSync, lstatSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export const BOTS_DIRNAME = 'bots'
export const BOT_SHARED_DIRNAME = 'shared'
export const BOT_JSON = 'bot.json'
export const BOT_SOUL = 'SOUL.md'
export const BOT_USER = 'USER.md'
export const BOT_MEMORY_DIRNAME = 'memory'
const TRASH_DIRNAME = '.trash'

const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export const DEFAULT_USER_MD = `# The user

Short directives every bot follows ("Always…", "Never…", "Prefer…"). Replace a
line in place when a preference changes; history belongs in a memory note.

- Name:
- Timezone:
- Language:
`

function assertBotId(botId: string): void {
  if (!BOT_ID.test(botId) || botId === BOT_SHARED_DIRNAME) throw new Error(`Invalid bot id: ${botId}`)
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

export function botHomePath(superoneHome: string, botId: string): string {
  assertBotId(botId)
  return join(botsRoot(superoneHome), botId)
}

export function botMemoryDir(botHome: string): string {
  return join(botHome, BOT_MEMORY_DIRNAME)
}

export function writeBotJson(botHome: string, definition: unknown): void {
  writeFileSync(join(botHome, BOT_JSON), `${JSON.stringify(definition, null, 2)}\n`, 'utf8')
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
export function createBotHome(superoneHome: string, botId: string, input: { definition: unknown; soul?: string }): string {
  const home = botHomePath(superoneHome, botId)
  ensureBotShared(superoneHome)
  mkdirSync(botMemoryDir(home), { recursive: true })
  ensureBotSkillsLink(home)
  writeBotJson(home, input.definition)
  const soul = join(home, BOT_SOUL)
  if (input.soul?.trim() && !existsSync(soul)) writeFileSync(soul, `${input.soul.trim()}\n`, { encoding: 'utf8', flag: 'wx' })
  return home
}

/** Move a deleted bot's home to `bots/.trash/<botId>-<time>`; returns where it went, or null when there was none. */
export function trashBotHome(superoneHome: string, botId: string, now = Date.now()): string | null {
  const home = botHomePath(superoneHome, botId)
  if (!existsSync(home)) return null
  const trash = join(botsRoot(superoneHome), TRASH_DIRNAME)
  mkdirSync(trash, { recursive: true })
  const target = join(trash, `${botId}-${now}`)
  renameSync(home, target)
  return target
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
