/**
 * A bot's memory index (docs/features/bots.md §Files and prompt). The bot
 * writes notes with its harness's file tools; the host owns the index, so a
 * forgotten update can never hide a note. At each launch it scans
 * `BOT_HOME/memory`, writes `index.md` at the top and in every site, app and
 * repository folder, and returns the top-level text for the system prompt.
 */

import { existsSync, lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { BOT_INDEX_CAP } from '@superone/shared/bot'
import { parseNote, RESERVED_NAMES, renderIndex, type IndexItem } from './okf-note'
import { botMemoryDir, isBotPathLinked } from './bot-home'

const MAX_NOTE_BYTES = 256 * 1024

export interface BotMemoryNote {
  /** Path under `memory/`, `/`-separated. */
  path: string
  title: string
  description: string
  deprecated: boolean
  /** False when the frontmatter did not parse; the note is listed by file name. */
  parsed: boolean
}

export interface BotMemoryGroup {
  /** `browser/<domain>`, `computer/<platform>/<app>`, `device/<platform>/<app>`, `projects/<repository>`. */
  path: string
  notes: BotMemoryNote[]
}

export interface BotMemoryScan {
  notes: BotMemoryNote[]
  groups: BotMemoryGroup[]
}

function posix(path: string): string {
  return path.split(sep).join('/')
}

function isNoteFile(name: string): boolean {
  return name.endsWith('.md') && !name.startsWith('.') && !RESERVED_NAMES.has(name.slice(0, -3))
}

function dirs(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name).sort()
  } catch {
    return []
  }
}

function readNote(memory: string, file: string): BotMemoryNote {
  const path = posix(relative(memory, file))
  const name = path.split('/').pop()!.slice(0, -3)
  try {
    if (statSync(file).size > MAX_NOTE_BYTES) throw new Error('too large')
    const { meta } = parseNote(readFileSync(file, 'utf8'), { title: name, resource: `file:${path}` })
    const deprecated = meta.status === 'deprecated' || meta.extra.deprecated === true
    return { path, title: meta.title, description: meta.description, deprecated, parsed: true }
  } catch {
    return { path, title: name, description: '', deprecated: false, parsed: false }
  }
}

function notesIn(memory: string, dir: string, recursive: boolean): BotMemoryNote[] {
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const notes: BotMemoryNote[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name)
    if (entry.isFile() && isNoteFile(entry.name)) notes.push(readNote(memory, full))
    else if (recursive && entry.isDirectory() && !entry.name.startsWith('.')) notes.push(...notesIn(memory, full, true))
  }
  return notes
}

/** Folders that get one index line each: a site, an app, a repository, or any other top-level folder. */
function groupPaths(memory: string): string[] {
  const groups: string[] = []
  for (const top of dirs(memory)) {
    if (top === 'browser' || top === 'projects') groups.push(...dirs(join(memory, top)).map((name) => `${top}/${name}`))
    else if (top === 'computer' || top === 'device') {
      for (const platform of dirs(join(memory, top))) groups.push(...dirs(join(memory, top, platform)).map((app) => `${top}/${platform}/${app}`))
    } else groups.push(top)
  }
  return groups
}

export function scanBotMemory(botHome: string): BotMemoryScan {
  const memory = botMemoryDir(botHome)
  // Entries below are read as plain files and folders; the folder itself must be one too.
  if (!existsSync(memory) || isBotPathLinked(botHome, memory)) return { notes: [], groups: [] }
  return {
    notes: notesIn(memory, memory, false),
    groups: groupPaths(memory).map((path) => ({ path, notes: notesIn(memory, join(memory, ...path.split('/')), true) })),
  }
}

function indexItem(note: BotMemoryNote, base: string): IndexItem {
  const href = base ? note.path.slice(base.length + 1) : note.path
  return { name: note.title, href, description: note.description || '(no description)', deprecated: note.deprecated }
}

function writeIndex(dir: string, text: string): void {
  try {
    const path = join(dir, 'index.md')
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return
    if (existsSync(path) && readFileSync(path, 'utf8') === text) return
    writeFileSync(path, text, 'utf8')
  } catch {
    // The prompt index does not depend on the file; a read-only folder still launches.
  }
}

/**
 * Rebuild every `index.md` and return the capped top-level index: one line per
 * note, one line with a count per folder, deprecated notes left out. Empty when
 * the bot knows nothing yet.
 */
export function buildBotMemoryIndex(botHome: string, cap = BOT_INDEX_CAP): string {
  const scan = scanBotMemory(botHome)
  const memory = botMemoryDir(botHome)
  if (!existsSync(memory) || isBotPathLinked(botHome, memory)) return ''
  for (const group of scan.groups) {
    writeIndex(join(memory, ...group.path.split('/')), renderIndex(group.path, group.notes.map((note) => indexItem(note, group.path))))
  }
  const live = scan.notes.filter((note) => !note.deprecated)
  const groups = scan.groups
    .map((group) => ({ path: group.path, count: group.notes.filter((note) => !note.deprecated).length }))
    .filter((group) => group.count > 0)
  writeIndex(memory, renderIndex('Memory', [
    ...scan.notes.map((note) => indexItem(note, '')),
    ...groups.map((group) => ({ name: group.path, href: `${group.path}/index.md`, description: `${group.count} note${group.count === 1 ? '' : 's'}` })),
  ]))
  const lines = [
    ...live.map((note) => `- ${note.path} — ${note.description || `${note.title} (no description; read the file)`}`),
    ...groups.map((group) => `- ${group.path}/ — ${group.count} note${group.count === 1 ? '' : 's'}; see ${group.path}/index.md`),
  ]
  if (!lines.length) return ''
  const out: string[] = []
  let length = 0
  for (const [index, line] of lines.entries()) {
    const tail = `\n[… ${lines.length - index} more entries not listed; see memory/index.md]`
    if (length + line.length + 1 + tail.length > cap) {
      out.push(tail.trim())
      break
    }
    out.push(line)
    length += line.length + 1
  }
  return out.join('\n')
}
