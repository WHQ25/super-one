/**
 * The Bots page's view of a bot's files: its soul, the shared user file and
 * its notes. Plain Markdown the bot edits too; the page writes them as the user.
 */

import { existsSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import { botNoteMachineTarget, type BotFileRef, type BotFilesView } from '@superone/shared/bot-management'
import { BOT_SOUL, botMemoryDir, botsRoot, botUserFile, ensureBotMachine, isBotPathLinked, readBotText, writeBotText, type BotMachineTarget } from '@superone/runtime/fs/bot-home'
import { scanBotMemory } from '@superone/runtime/fs/bot-memory'
import { InteractionMemoryStore } from '@superone/runtime/fs/interaction-memory'

const MAX_FILE_BYTES = 256 * 1024

export function botFilesView(homePath: string, superoneHome: string, computer?: BotMachineTarget | null): BotFilesView {
  const scan = scanBotMemory(homePath)
  return {
    homePath,
    soulPath: join(homePath, BOT_SOUL),
    userPath: botUserFile(superoneHome),
    machinePath: ensureBotMachine(superoneHome, computer),
    notes: scan.notes,
    groups: scan.groups,
  }
}

/** The file a ref names; a note path must stay inside `memory/` and end in `.md`. */
export function botFilePath(homePath: string, superoneHome: string, file: BotFileRef, computer?: BotMachineTarget | null): string {
  if (file.kind === 'soul') return join(homePath, BOT_SOUL)
  if (file.kind === 'user') return botUserFile(superoneHome)
  if (file.kind === 'machine') return ensureBotMachine(superoneHome, computer)
  const rel = normalize(file.path.replace(/\//g, sep))
  if (!rel.endsWith('.md') || isAbsolute(rel) || rel.split(sep).some((part) => part === '..' || part.startsWith('.'))) {
    throw new Error(`Not a memory note: ${file.path}`)
  }
  return join(botMemoryDir(homePath), rel)
}

/** A file the page shows; empty when it does not exist yet. A file reached through a link is not the bot's and is refused. */
export function readBotFile(superoneHome: string, path: string): string {
  const root = botsRoot(superoneHome)
  if (isBotPathLinked(root, path)) throw new Error('This file is a link to somewhere else and is not shown.')
  if (!existsSync(path)) return ''
  const text = readBotText(root, path)
  if (text === null) throw new Error(`The file could not be read: ${path}`)
  return text
}

export function writeBotFile(superoneHome: string, path: string, text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw new Error('The file is larger than 256 KB.')
  const root = botsRoot(superoneHome)
  if (isBotPathLinked(root, path)) throw new Error('This file is a link to somewhere else and cannot be saved.')
  mkdirSync(dirname(path), { recursive: true })
  writeBotText(root, path, text)
}

/**
 * Copy a bot's experience note into the machine's store as global experience,
 * through the store so the note is re-serialized and the machine's indexes are
 * rebuilt. An existing machine note of the same topic is replaced.
 */
export async function copyBotNoteToMachine(homePath: string, superoneHome: string, path: string): Promise<{ created: boolean }> {
  const target = botNoteMachineTarget(path)
  if (!target) throw new Error('Only a site or app note outside projects/ can be copied to this machine.')
  const { family, topic, ...identity } = target
  const bot = new InteractionMemoryStore(botMemoryDir(homePath), undefined, undefined, { layout: 'bot' })
  const note = await bot.read(family, { ...identity, topic, scope: 'global' } as never) as { title?: string; description?: string; content?: string; status?: string; sources?: unknown }
  if (typeof note.content !== 'string') throw new Error(`Note not found: ${path}`)
  if (!note.description) throw new Error('The note needs a description in its frontmatter before it can be copied.')
  const machine = new InteractionMemoryStore(superoneHome)
  const existing = await machine.read(family, { ...identity, topic, scope: 'global' } as never).catch(() => null) as { revision?: string } | null
  const saved = await machine.write(family, {
    ...identity, topic, scope: 'global', expectedRevision: existing?.revision,
    title: note.title, description: note.description, content: note.content,
    ...(note.status ? { status: note.status } : {}), ...(Array.isArray(note.sources) ? { sources: note.sources } : {}),
  } as never)
  return { created: saved.created }
}
