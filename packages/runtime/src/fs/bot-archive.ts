/**
 * Moving a bot (docs/features/bots.md §Moving a bot). `BOT_HOME` is the bot:
 * an export is a gzipped tar of it without its checkouts, and an import reads
 * `bot.json` from the archive so the bot can be recreated on another machine.
 */

import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import * as tar from 'tar'
import { BOT_JSON, BOT_PROJECTS_DIRNAME } from './bot-home'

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

/**
 * Copy an unpacked export into a new bot's home; its checkouts are never part
 * of it. No link is copied: the home has the host's own (`.claude/skills`),
 * and one from an archive would point into the folder it was unpacked in.
 */
export function installBotArchive(dir: string, botHome: string): void {
  cpSync(dir, botHome, {
    recursive: true,
    force: true,
    filter: (source) => {
      const rel = relative(dir, source)
      return !rel || (rel.split(sep)[0] !== BOT_PROJECTS_DIRNAME && rel !== BOT_JSON && !lstatSync(source).isSymbolicLink())
    },
  })
}

export function discardBotArchive(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}
