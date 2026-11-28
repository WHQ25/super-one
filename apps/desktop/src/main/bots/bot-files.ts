/**
 * The Bots page's view of a bot's files: its soul, the shared user file and
 * its notes. Plain Markdown the bot edits too; the page writes them as the user.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import type { BotFileRef, BotFilesView } from '@superone/shared/bot-management'
import { BOT_SOUL, botMemoryDir, botUserFile } from '@superone/runtime/fs/bot-home'
import { scanBotMemory } from '@superone/runtime/fs/bot-memory'

const MAX_FILE_BYTES = 256 * 1024

export function botFilesView(homePath: string, superoneHome: string): BotFilesView {
  const scan = scanBotMemory(homePath)
  return { homePath, soulPath: join(homePath, BOT_SOUL), userPath: botUserFile(superoneHome), notes: scan.notes, groups: scan.groups }
}

/** The file a ref names; a note path must stay inside `memory/` and end in `.md`. */
export function botFilePath(homePath: string, superoneHome: string, file: BotFileRef): string {
  if (file.kind === 'soul') return join(homePath, BOT_SOUL)
  if (file.kind === 'user') return botUserFile(superoneHome)
  const rel = normalize(file.path.replace(/\//g, sep))
  if (!rel.endsWith('.md') || isAbsolute(rel) || rel.split(sep).some((part) => part === '..' || part.startsWith('.'))) {
    throw new Error(`Not a memory note: ${file.path}`)
  }
  return join(botMemoryDir(homePath), rel)
}

export function readBotFile(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw err
  }
}

export function writeBotFile(path: string, text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw new Error('The file is larger than 256 KB.')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}
