import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import * as tar from 'tar'
import {
  BOT_ACTION_SNAPSHOTS_DIR,
  BOT_DECLARATION_FILE,
  BOT_LOCK_FILE,
  botBehaviorsDir,
  getBehaviorRefCommit,
  isBehaviorRepoInitialized,
  readCommitFiles,
} from '../bot'
import { BOT_JSON, BOT_PROJECTS_DIRNAME, botSkillsDir, isBotPathLinked, readBotText } from './bot-home'
import { parseSimpleFrontmatter } from './skills-discover'

function exported(path: string): boolean {
  const top = path.replace(/^\.\//, '').split(/[\\/]/)[0]
  const parts = pathParts(path)
  if (parts.includes('.git') || ['.behaviors-runtime', '.actions-runtime', '.behaviors-backups'].includes(parts[0] ?? '')) return false
  if (parts[0] === 'behaviors' && parts[1] === '.action-snapshots' && parts[2] === 'default') return false
  return top !== BOT_PROJECTS_DIRNAME && top !== '.trash'
}

export async function exportBotHome(botHome: string, file: string): Promise<void> {
  const behaviorsDir = botBehaviorsDir(botHome)
  let stageDir: string | null = null
  try {
    if (isBehaviorRepoInitialized(behaviorsDir)) {
      const deployedCommit = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/deployed')
      if (deployedCommit) {
        const deployedFiles = await readCommitFiles(behaviorsDir, deployedCommit)
        const portableEntries: Record<string, string> = {}
        if (deployedFiles[BOT_LOCK_FILE]) {
          portableEntries[`behaviors/${BOT_LOCK_FILE}`] = deployedFiles[BOT_LOCK_FILE]!
        }
        if (deployedFiles[BOT_DECLARATION_FILE]) {
          portableEntries[`behaviors/${BOT_DECLARATION_FILE}`] = deployedFiles[BOT_DECLARATION_FILE]!
        }
        const pinPrefix = `${BOT_ACTION_SNAPSHOTS_DIR}/`
        for (const [relPath, content] of Object.entries(deployedFiles)) {
          if (!relPath.startsWith(pinPrefix)) continue
          const rest = relPath.slice(pinPrefix.length)
          const key = rest.split('/')[0] ?? ''
          if (/^[a-f0-9]{64}$/.test(key)) {
            portableEntries[`behaviors/${relPath}`] = content
          }
        }
        if (Object.keys(portableEntries).length > 0) {
          stageDir = mkdtempSync(join(tmpdir(), 'superone-bot-export-'))
          cpSync(botHome, stageDir, {
            recursive: true,
            verbatimSymlinks: true,
            filter: (source) => {
              const rel = relative(botHome, source)
              if (!rel) return true
              return exported(rel)
            },
          })
          for (const [relPath, content] of Object.entries(portableEntries)) {
            const target = join(stageDir, relPath)
            if (existsSync(target)) continue
            mkdirSync(dirname(target), { recursive: true })
            writeFileSync(target, content, 'utf8')
          }
        }
      }
    }
    const cwd = stageDir ?? botHome
    await tar.c({ gzip: true, file, cwd, portable: true, filter: (path) => exported(path) }, ['.'])
  } finally {
    if (stageDir) rmSync(stageDir, { recursive: true, force: true })
  }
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
      filter: (path, entry) => exported(path) && entry.type !== 'Link' && !path.split(/[\\/]/).includes('..') && !path.startsWith('/'),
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

/** A path of the home in parts, lower-cased: on a volume that ignores case, `.Agents` is `.agents`. */
function pathParts(path: string): string[] {
  return path.split(/[\\/]/).filter(Boolean).map((part) => part.toLowerCase())
}

/** Never copied as it is, whatever is asked for: the checkouts, the definition, and Claude's skills folder (see `installBotArchive`). */
function carried(parts: readonly string[]): boolean {
  if (parts.includes('.git') || ['.behaviors-runtime', '.actions-runtime', '.behaviors-backups', '.trash'].includes(parts[0] ?? '')) return false
  if (parts[0] === BOT_PROJECTS_DIRNAME || (parts.length === 1 && parts[0] === BOT_JSON.toLowerCase())) return false
  return !(parts[0] === '.claude' && parts[1] === 'skills')
}

/** `parts` is one of the `kept` paths or inside one; a folder also when it leads to one. */
function keptPath(parts: readonly string[], kept: ReadonlyArray<readonly string[]>, folder: boolean): boolean {
  return kept.some((root) => {
    const shared = Math.min(parts.length, root.length)
    return parts.slice(0, shared).every((part, index) => part === root[index]) && (parts.length >= root.length || folder)
  })
}

/** The paths an install limited to `only` copies: those, and the skills. */
function keptRoots(only: readonly string[]): string[][] {
  return [...only.map(pathParts), ['.agents', 'skills']].filter((root) => root.length > 0)
}

export interface BotArchiveInstallOptions {
  /** Skills that are not copied. */
  skipSkills?: Iterable<string>
  skipPaths?: readonly string[]
  /**
   * The files and folders, by their path in the home, that are copied besides
   * the skills. Everything is when this is absent.
   */
  only?: readonly string[]
}

/**
 * The files an install limited to `only` leaves behind, by their path in the
 * home. Links are not among them: no install copies one.
 */
export function listBotArchiveRest(dir: string, only: readonly string[]): string[] {
  const kept = keptRoots(only)
  const rest: string[] = []
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      const parts = pathParts(relative(dir, path))
      if (entry.isSymbolicLink() || !carried(parts)) continue
      if (entry.isDirectory()) walk(path)
      else if (!keptPath(parts, kept, false)) rest.push(relative(dir, path).split(sep).join('/'))
    }
  }
  walk(dir)
  return rest.sort()
}

/**
 * Copy an unpacked export into a new bot's home; its checkouts are never part
 * of it, and neither is a skill named in `skipSkills`. With `only`, nothing
 * but those paths and the skills is copied.
 *
 * No link is copied: the home has the host's own (`.claude/skills`), and one
 * from an archive would point into the folder it was unpacked in. Skills kept
 * in a `.claude/skills` folder land in the bot's skills folder, which that
 * link leads to. Throws when a skipped skill is in the home afterwards.
 */
export function installBotArchive(dir: string, botHome: string, options: BotArchiveInstallOptions = {}): void {
  const skip = new Set([...(options.skipSkills ?? [])].map((name) => name.toLowerCase()))
  const excluded = (options.skipPaths ?? []).map(pathParts)
  const roots = options.only ? keptRoots(options.only) : null
  const unlinked = (source: string): boolean => !lstatSync(source).isSymbolicLink()
  cpSync(dir, botHome, {
    recursive: true,
    force: true,
    filter: (source) => {
      const parts = pathParts(relative(dir, source))
      if (!parts.length) return true
      if (keptPath(parts, excluded, false)) return false
      const stat = lstatSync(source)
      if (stat.isSymbolicLink() || !carried(parts)) return false
      if (parts[0] === '.agents' && parts[1] === 'skills' && parts[2] && skip.has(parts[2])) return false
      return !roots || keptPath(parts, roots, stat.isDirectory())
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
