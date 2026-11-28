import type { BotSummary } from '@superone/shared/bot'
import type { BotFileRef, BotFilesView, BotManagementAPI, BotMemoryNoteView } from '@superone/shared/bot-management'

export interface BotRoutinesFixture {
  routines?: import('@superone/shared/bot-management').BotRoutineView[]
  checkouts?: string[]
  tools?: import('@superone/shared/bot-management').BotToolsView
}

export interface BotFilesFixture extends BotRoutinesFixture {
  soul?: string
  user?: string
  /** Note path under memory/ → its text. */
  notes?: Record<string, { text: string; view: Omit<BotMemoryNoteView, 'path'> }>
}

/** An in-memory `window.app.bots` for stories and tests: no IPC, no files. */
export function botApiFixture(initial: BotSummary[], files: BotFilesFixture = {}): BotManagementAPI {
  let bots = [...initial]
  let routines = [...(files.routines ?? [])]
  const texts = new Map<string, string>([['soul', files.soul ?? ''], ['user', files.user ?? '']])
  for (const [path, note] of Object.entries(files.notes ?? {})) texts.set(`note:${path}`, note.text)
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach((listener) => listener())
  const key = (file: BotFileRef) => file.kind === 'note' ? `note:${file.path}` : file.kind
  const view = (botId: string): BotFilesView => {
    const all = Object.entries(files.notes ?? {}).map(([path, note]) => ({ path, ...note.view }))
    const top = all.filter((note) => !note.path.includes('/'))
    const groups = new Map<string, BotMemoryNoteView[]>()
    for (const note of all.filter((item) => item.path.includes('/'))) {
      const parts = note.path.split('/')
      const depth = parts[0] === 'computer' || parts[0] === 'device' ? 3 : 2
      const group = parts.slice(0, depth).join('/')
      groups.set(group, [...(groups.get(group) ?? []), note])
    }
    return {
      homePath: `/Users/me/.superone/bots/${botId}`,
      soulPath: `/Users/me/.superone/bots/${botId}/SOUL.md`,
      userPath: '/Users/me/.superone/bots/shared/USER.md',
      notes: top,
      groups: [...groups].map(([path, notes]) => ({ path, notes })),
    }
  }
  return {
    list: async () => bots,
    openHome: async (botId) => ({ botId, sessionId: `home-${botId}`, projectPath: `/bots/${botId}` }),
    rotateHome: async (botId) => ({ botId, sessionId: `home-${botId}-2`, projectPath: `/bots/${botId}` }),
    update: async ({ id, spec }) => {
      bots = bots.map((bot) => bot.id === id ? { ...bot, name: spec.name, description: spec.description, avatar: spec.avatar, spec } : bot)
      changed()
      return bots.find((bot) => bot.id === id)!
    },
    delete: async (botId) => { bots = bots.filter((bot) => bot.id !== botId); changed() },
    setPaused: async (botId, paused) => { bots = bots.map((bot) => bot.id === botId ? { ...bot, state: paused ? 'paused' : 'idle' } : bot); changed() },
    setReviewEnabled: async (botId, enabled) => { bots = bots.map((bot) => bot.id === botId ? { ...bot, reviewEnabled: enabled } : bot); changed() },
    files: async (botId) => view(botId),
    readFile: async (_botId, file) => texts.get(key(file)) ?? '',
    writeFile: async (_botId, file, text) => { texts.set(key(file), text) },
    routines: async () => routines,
    checkouts: async () => files.checkouts ?? [],
    tools: async () => files.tools ?? { support: 'any-cwd', servers: [], skills: [], apps: [] },
    setRoutineEnabled: async (id, enabled) => { routines = routines.map((routine) => routine.id === id ? { ...routine, enabled } : routine) },
    onChanged: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
