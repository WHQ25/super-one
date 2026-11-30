/**
 * The Bots page's view of a bot's files: its soul, the shared user file and
 * its notes. Plain Markdown the bot edits too; the page writes them as the user.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import { botNoteMachineTarget, type BotFileRef, type BotFilesView } from '@superone/shared/bot-management'
import { BOT_SOUL, botMemoryDir, botUserFile, ensureBotMachine, type BotMachineTarget } from '@superone/runtime/fs/bot-home'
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
