/**
 * Moving a bot (docs/features/bots.md §Moving a bot). `BOT_HOME` is the bot:
 * an export is a gzipped tar of it without its checkouts, and an import reads
 * `bot.json` from the archive so the bot can be recreated on another machine.
 */

import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import * as tar from 'tar'
import { BOT_JSON, BOT_PROJECTS_DIRNAME, botSkillsDir, isBotPathLinked, readBotText } from './bot-home'
import { parseSimpleFrontmatter } from './skills-discover'

/** Left out of an export: checkouts belong to this machine, and so does what git or the host derive. */
function exported(path: string): boolean {
  const top = path.replace(/^\.\//, '').split(/[\\/]/)[0]
  return top !== BOT_PROJECTS_DIRNAME && top !== '.trash'
}

export async function exportBotHome(botHome: string, file: string): Promise<void> {
  await tar.c({ gzip: true, file, cwd: botHome, portable: true, filter: (path) => exported(path) }, ['.'])
}

export interface ExtractedBotArchive {
  /** Where the archive was unpacked; removed by `discardBotArchive`. */
  dir: string
  /** The archive's `bot.json`, unparsed: the caller checks it like any proposed definition. */
  definition: unknown
}

export async function extractBotArchive(file: string): Promise<ExtractedBotArchive> {
  const dir = mkdtempSync(join(tmpdir(), 'superone-bot-import-'))
  try {
    await tar.x({
      file,
      cwd: dir,
      strict: true,
      // Never write outside the folder, never follow links out of it.
      filter: (path) => !path.split(/[\\/]/).includes('..') && !path.startsWith('/'),
    })
    const json = join(dir, BOT_JSON)
    if (!existsSync(json)) throw new Error('This archive has no bot.json; it is not a bot export.')
    return { dir, definition: JSON.parse(readFileSync(json, 'utf8')) }
  } catch (err) {
    rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

/** Real folders in a folder of an unpacked archive; nothing is read through a link. */
function archiveDirs(dir: string, path: string): string[] {
  if (isBotPathLinked(dir, path)) return []
  try {
    return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  } catch {
    return []
  }
}

/** Claude's skills folder: a link to the bot's one in a home the host made, a folder of its own in an older one. */
function claudeSkillsDir(dir: string): string {
  return join(dir, '.claude', 'skills')
}

export interface BotArchiveSkill {
  name: string
  /** From its `SKILL.md`; empty when it has none. */
  description: string
}

const SKILL_DESCRIPTION_MAX = 300

/** Every skill an install copies: what a session of the imported bot loads. */
export function listBotArchiveSkills(dir: string): BotArchiveSkill[] {
  const skills = new Map<string, BotArchiveSkill>()
  for (const root of [botSkillsDir(dir), claudeSkillsDir(dir)]) {
    for (const name of archiveDirs(dir, root)) {
      if (skills.has(name)) continue
      const description = parseSimpleFrontmatter(readBotText(dir, join(root, name, 'SKILL.md')) ?? '').description ?? ''
      skills.set(name, { name, description: description.slice(0, SKILL_DESCRIPTION_MAX) })
    }
  }
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Copy an unpacked export into a new bot's home; its checkouts are never part
 * of it, and neither is a skill named in `skipSkills`.
 *
 * No link is copied: the home has the host's own (`.claude/skills`), and one
 * from an archive would point into the folder it was unpacked in. Skills kept
 * in a `.claude/skills` folder land in the bot's skills folder, which that
 * link leads to. Throws when a skipped skill is in the home afterwards.
 */
export function installBotArchive(dir: string, botHome: string, options: { skipSkills?: Iterable<string> } = {}): void {
  const skip = new Set([...(options.skipSkills ?? [])].map((name) => name.toLowerCase()))
  const unlinked = (source: string): boolean => !lstatSync(source).isSymbolicLink()
  cpSync(dir, botHome, {
    recursive: true,
    force: true,
    filter: (source) => {
      const parts = relative(dir, source).split(sep)
      if (!parts[0]) return true
      if (parts[0] === BOT_PROJECTS_DIRNAME || (parts.length === 1 && parts[0] === BOT_JSON)) return false
      // Folder names are matched whatever their case: on a volume that ignores it, `.Agents` is `.agents`.
      const [top, sub] = [parts[0].toLowerCase(), parts[1]?.toLowerCase()]
      if (top === '.claude' && sub === 'skills') return false
      if (top === '.agents' && sub === 'skills' && parts[2] && skip.has(parts[2].toLowerCase())) return false
      return unlinked(source)
    },
  })
  for (const name of archiveDirs(dir, claudeSkillsDir(dir))) {
    const target = join(botSkillsDir(botHome), name)
    if (!skip.has(name.toLowerCase()) && !existsSync(target)) cpSync(join(claudeSkillsDir(dir), name), target, { recursive: true, filter: unlinked })
  }
  const kept = listBotArchiveSkills(botHome).filter((skill) => skip.has(skill.name.toLowerCase()))
  if (kept.length) throw new Error(`Could not leave out the skill ${kept.map((skill) => `"${skill.name}"`).join(', ')}.`)
}

export function discardBotArchive(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}
