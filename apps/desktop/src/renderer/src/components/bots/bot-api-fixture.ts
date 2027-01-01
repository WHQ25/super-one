import type { SessionAgentProfile } from '@superone/shared/agent-types'
import type { BotSessionListEntry, BotSummary } from '@superone/shared/bot'
import type { BotAccessChange, BotAccessDevice, BotAccessView, BotFileRef, BotFilesView, BotManagementAPI, BotMemoryNoteView } from '@superone/shared/bot-management'
import { parseRoomMentions, type RoomMessage } from '@superone/shared/bot-rooms'
import { botFixture } from '../sidebar/bot-fixtures'

export interface BotRoutinesFixture {
  routines?: import('@superone/shared/bot-management').BotRoutineView[]
  checkouts?: string[]
  tools?: import('@superone/shared/bot-management').BotToolsView
  rooms?: import('@superone/shared/bot-rooms').RoomSummary[]
  roomMessages?: Record<string, import('@superone/shared/bot-rooms').RoomMessage[]>
  /** What `importPreview` reads from the picked archive. */
  importSpec?: import('@superone/shared/bot').BotSpec
  importContents?: import('@superone/shared/bot-management').BotImportContents
  /** `startSandbox` fails with this message (the bot's sandbox shows the error). */
  sandboxError?: string
  /** Running work sessions a pause stops. */
  stoppedOnPause?: number
  /** What the bot may reach of the user's, as its Bot Info tab loads it. */
  access?: Partial<BotAccessView>
  /** The devices on this machine the Add Device list offers. */
  devices?: BotAccessDevice[]
  /** `accessDevices` fails with this message. */
  devicesError?: string
  /** `access` fails with this message. */
  accessError?: string
  /** Bots deleted earlier, for the Deleted bots list. */
  deleted?: import('@superone/shared/bot').DeletedBotSummary[]
  /** `deleted`, `restore` and `purge` fail with this message. */
  deletedError?: string
  /** Available local runnable agent profiles for manual bot creation. */
  agentProfiles?: SessionAgentProfile[]
  /** `create` fails with this message. */
  createError?: string
}

export interface BotFilesFixture extends BotRoutinesFixture {
  soul?: string
  user?: string
  machine?: string
  /** Note path under memory/ → its text. */
  notes?: Record<string, { text: string; view: Omit<BotMemoryNoteView, 'path'> }>
}

/** A bot that was given nothing: a profile of its own, no Chrome, no app and no device. */
export function accessFixture(view: Partial<BotAccessView> = {}): BotAccessView {
  return {
    browserProfiles: [{ id: 'default', name: 'Default' }, { id: 'a1b2c3d4', name: 'Work' }],
    userChrome: false,
    userChromeAvailable: true,
    computerApps: [],
    computerAvailable: true,
    devices: [],
    deviceAsks: true,
    runsElsewhere: false,
    sessionRecords: false,
    mediaGeneration: false,
    ...view,
  }
}

/** What the main process answers a change with, for a view kept in memory. */
export function changedAccess(view: BotAccessView, change: BotAccessChange, offered: BotAccessDevice[] = []): BotAccessView {
  if (change.kind === 'user-chrome') return { ...view, userChrome: change.allowed }
  if (change.kind === 'browser-profile') return { ...view, browserProfileId: change.profileId ?? undefined }
  if (change.kind === 'computer-app') return { ...view, computerApps: view.computerApps.filter((app) => app.bundleId !== change.bundleId) }
  if (change.kind === 'session-records') return { ...view, sessionRecords: change.allowed }
  if (change.kind === 'media-generation') return { ...view, mediaGeneration: change.allowed }
  const rest = view.devices.filter((device) => device.deviceId !== change.deviceId)
  const added = change.allowed ? offered.find((device) => device.deviceId === change.deviceId) : undefined
  return { ...view, devices: added ? [...rest, added] : rest }
}

/** An in-memory `window.app.bots` for stories and tests: no IPC, no files. */
export function botApiFixture(initial: BotSummary[], files: BotFilesFixture = {}): BotManagementAPI {
  let bots = [...initial]
  let access = accessFixture(files.access)
  let deleted = [...(files.deleted ?? [])]
  let routines = [...(files.routines ?? [])]
  let rooms = [...(files.rooms ?? [])]
  const roomMembersOf = (botIds: readonly string[]) => bots
    .filter((bot) => botIds.includes(bot.id))
    .map((bot) => ({ botId: bot.id, name: bot.name, slug: bot.slug, ...(bot.avatar ? { avatar: bot.avatar } : {}), ...(bot.isMain ? { isMain: true } : {}) }))
  const logs: Record<string, import('@superone/shared/bot-rooms').RoomMessage[]> = { ...files.roomMessages }
  const roomListeners = new Set<(roomId: string) => void>()
  const texts = new Map<string, string>([['soul', files.soul ?? ''], ['user', files.user ?? ''], ['machine', files.machine ?? '']])
  let toolsState: import('@superone/shared/bot-management').BotToolsView = files.tools
    ? {
        ...files.tools,
        servers: files.tools.servers.map((server) => ({ ...server })),
        skills: [...files.tools.skills],
        apps: [...files.tools.apps],
        cliTools: [...(files.tools.cliTools ?? [])],
        secrets: [...(files.tools.secrets ?? [])],
      }
    : { support: 'any-cwd', servers: [], skills: [], apps: [], cliTools: [], secrets: [] }
  for (const [path, note] of Object.entries(files.notes ?? {})) texts.set(`note:${path}`, note.text)
  const listeners = new Set<() => void>()
  const reactionsBySession = new Map<string, import('@superone/shared/bot').BotMessageReaction[]>()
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
      machinePath: '/Users/me/.superone/bots/machines/host/MACHINE.md',
      notes: top,
      groups: [...groups].map(([path, notes]) => ({ path, notes })),
    }
  }
  return {
    list: async () => bots,
    sessionPage: async ({ botId, role = 'all', settled, limit, offset, parentSessionId }) => {
      const bot = bots.find((item) => item.id === botId)
      if (!bot) return { sessions: [], total: 0, hasMore: false }
      const homes = bot.homeSessions ?? []
      const works = bot.workSessions ?? []
      const homeIds = new Set(homes.map((session) => session.sessionId))
      const fallbackParent = homes.length === 1
        ? homes[0]?.sessionId
        : bot.homeSessionId && homeIds.has(bot.homeSessionId)
          ? bot.homeSessionId
          : undefined
      const parentOf = (worker: BotSessionListEntry) => worker.parentSessionId && homeIds.has(worker.parentSessionId)
        ? worker.parentSessionId
        : !worker.parentSessionId
          ? fallbackParent
          : undefined
      let list: BotSessionListEntry[]
      if (parentSessionId) {
        list = settled ? [] : works.filter((worker) => parentOf(worker) === parentSessionId).map((worker) => ({ ...worker, role: 'work' as const }))
      } else if (settled) {
        list = []
      } else if (role === 'home') {
        list = homes.map((home) => ({ ...home, role: 'home' as const }))
      } else if (role === 'work') {
        list = works.map((worker) => ({ ...worker, role: 'work' as const }))
      } else {
        const counts = new Map<string, number>()
        const orphans: BotSessionListEntry[] = []
        for (const worker of works) {
          const parent = parentOf(worker)
          if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1)
          else orphans.push({ ...worker, role: 'work' })
        }
        list = [
          ...homes.map((home) => ({
            ...home,
            role: 'home' as const,
            ...(counts.get(home.sessionId) ? { childCount: counts.get(home.sessionId) } : {}),
          })),
          ...orphans,
        ]
      }
      const sessions = list.slice(offset, offset + limit)
      return { sessions, total: list.length, hasMore: offset + sessions.length < list.length }
    },
    agentProfiles: async () => files.agentProfiles ?? [],
    create: async ({ spec }) => {
      if (files.createError) throw new Error(files.createError)
      const created: BotSummary = {
        id: `bot-${bots.length + 1}`,
        slug: spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || `bot-${bots.length + 1}`,
        name: spec.name,
        description: spec.description,
        ...(spec.avatar ? { avatar: spec.avatar } : {}),
        isMain: false,
        harnessId: spec.runtime.harnessId,
        ...(spec.runtime.acpAgentId ? { acpAgentId: spec.runtime.acpAgentId } : {}),
        homePath: `/Users/me/.superone/bots/bot-${bots.length + 1}`,
        state: 'idle',
        unread: 0,
        spec,
      }
      bots = [...bots, created]
      changed()
      return created
    },
    openHome: async (botId) => ({ botId, sessionId: `home-${botId}`, projectPath: `/bots/${botId}` }),
    rotateHome: async (botId) => ({ botId, sessionId: `home-${botId}-2`, projectPath: `/bots/${botId}` }),
    update: async ({ id, spec }) => {
      bots = bots.map((bot) => bot.id === id
        ? {
            ...bot,
            name: spec.name,
            description: spec.description,
            avatar: spec.avatar,
            harnessId: spec.runtime.harnessId,
            acpAgentId: spec.runtime.acpAgentId,
            spec,
          }
        : bot)
      changed()
      return bots.find((bot) => bot.id === id)!
    },
    delete: async (botId, options) => {
      const bot = bots.find((item) => item.id === botId)
      bots = bots.filter((item) => item.id !== botId)
      if (bot && !options?.deleteData) {
        deleted = [{ id: bot.id, name: bot.name, description: bot.description, ...(bot.avatar ? { avatar: bot.avatar } : {}), computer: bot.spec.computer.kind, deletedAt: new Date().toISOString(), restorable: true }, ...deleted]
      }
      changed()
    },
    deleted: async () => {
      if (files.deletedError) throw new Error(files.deletedError)
      return deleted
    },
    restore: async (botId) => {
      if (files.deletedError) throw new Error(files.deletedError)
      const gone = deleted.find((item) => item.id === botId)
      if (!gone) throw new Error(`Deleted bot not found: ${botId}`)
      deleted = deleted.filter((item) => item.id !== botId)
      const restored = botFixture({ id: gone.id, slug: gone.name.toLowerCase(), name: gone.name, description: gone.description, ...(gone.avatar ? { avatar: gone.avatar } : {}), homeSessionId: `home-${gone.id}` })
      bots = [...bots, restored]
      changed()
      return restored
    },
    purge: async (botId) => {
      if (files.deletedError) throw new Error(files.deletedError)
      deleted = deleted.filter((item) => item.id !== botId)
      changed()
    },
    setPaused: async (botId, paused) => {
      bots = bots.map((bot) => bot.id === botId ? { ...bot, state: paused ? 'paused' : 'idle' } : bot)
      changed()
      return { stoppedWorkSessions: paused ? files.stoppedOnPause ?? 0 : 0 }
    },
    access: async () => {
      if (files.accessError) throw new Error(files.accessError)
      return access
    },
    setAccess: async (_botId, change) => {
      access = changedAccess(access, change, files.devices)
      return access
    },
    accessDevices: async () => {
      if (files.devicesError) throw new Error(files.devicesError)
      return files.devices ?? []
    },
    files: async (botId) => view(botId),
    readFile: async (_botId, file) => texts.get(key(file)) ?? '',
    writeFile: async (_botId, file, text) => { texts.set(key(file), text) },
    routines: async () => routines,
    checkouts: async () => files.checkouts ?? [],
    tools: async () => toolsState,
    reloadTools: async () => toolsState,
    removeTool: async (_botId, kind, name) => {
      if (kind === 'mcp') toolsState = { ...toolsState, servers: toolsState.servers.filter((s) => s.name !== name) }
      else if (kind === 'skill') toolsState = { ...toolsState, skills: toolsState.skills.filter((s) => s !== name) }
      else if (kind === 'miniapp') toolsState = { ...toolsState, apps: toolsState.apps.filter((a) => a !== name) }
      else if (kind === 'cli') toolsState = { ...toolsState, cliTools: (toolsState.cliTools ?? []).filter((c) => c !== name) }
      return toolsState
    },
    toggleMcpServer: async (_botId, name, disabled) => {
      toolsState = {
        ...toolsState,
        servers: toolsState.servers.map((s) =>
          s.name === name ? { ...s, disabled, status: disabled ? 'disabled' : 'connected' } : s,
        ),
      }
      return toolsState
    },
    deleteSecret: async (_botId, name) => {
      toolsState = { ...toolsState, secrets: (toolsState.secrets ?? []).filter((s) => s.name !== name) }
      return toolsState
    },
    setRoutineEnabled: async (id, enabled) => { routines = routines.map((routine) => routine.id === id ? { ...routine, enabled } : routine) },
    onChanged: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    rooms: async () => rooms,
    createRoom: async ({ name, botIds, turnLimit }) => {
      const room = { id: `room-${rooms.length + 1}`, name, members: roomMembersOf(botIds), unread: 0, waitingForUser: false, ...(turnLimit ? { turnLimit } : {}) }
      rooms = [...rooms, room]
      roomListeners.forEach((listener) => listener(room.id))
      return room
    },
    updateRoom: async ({ id, name, botIds, turnLimit }) => {
      rooms = rooms.map((room) => {
        if (room.id !== id) return room
        const { turnLimit: kept, ...rest } = room
        const limit = turnLimit === undefined ? kept : turnLimit ?? undefined
        return { ...rest, name, members: roomMembersOf(botIds), ...(limit ? { turnLimit: limit } : {}) }
      })
      roomListeners.forEach((listener) => listener(id))
      return rooms.find((room) => room.id === id)!
    },
    deleteRoom: async (roomId) => { rooms = rooms.filter((room) => room.id !== roomId); roomListeners.forEach((listener) => listener(roomId)) },
    roomMessages: async (roomId) => logs[roomId] ?? [],
    postRoomMessage: async (roomId, text, options) => {
      const log = logs[roomId] ?? []
      const room = rooms.find((item) => item.id === roomId)
      const mentions = room ? parseRoomMentions(text, room.members, undefined, options?.mentions) : []
      const message: RoomMessage = {
        id: `m${log.length + 1}`,
        roomId,
        seq: log.length + 1,
        sender: { kind: 'user' as const },
        content: text,
        mentions,
        ...(options?.mentions?.length ? { structuredMentions: [...options.mentions] } : {}),
        ...(options?.forwarded?.length ? { forwarded: [...options.forwarded] } : {}),
        createdAt: new Date(0).toISOString(),
      }
      logs[roomId] = [...log, message]
      roomListeners.forEach((listener) => listener(roomId))
      return message
    },
    stopRoom: async () => {},
    markRoomRead: async (roomId) => { rooms = rooms.map((room) => room.id === roomId ? { ...room, unread: 0 } : room) },
    onRoomsChanged: (listener) => { roomListeners.add(listener); return () => { roomListeners.delete(listener) } },
    exportBot: async (botId) => `/Users/me/Downloads/${botId}.superone-bot.tar.gz`,
    importPreview: async () => (files.importSpec ? { token: 'import-1', spec: files.importSpec, ...(files.importContents ? { contents: files.importContents } : {}) } : null),
    importBot: async ({ spec }) => {
      const bot = { ...bots[0]!, id: `bot-${bots.length + 1}`, name: spec.name, description: spec.description, spec, isMain: false }
      bots = [...bots, bot]
      changed()
      return bot
    },
    importCancel: async () => {},
    startSandbox: async (botId) => {
      const sandbox = (state: import('@superone/shared/bot-sandbox').BotSandboxView) => {
        bots = bots.map((bot) => bot.id === botId ? { ...bot, sandbox: { ...bot.sandbox, ...state } } : bot)
        changed()
      }
      if (files.sandboxError) {
        sandbox({ state: 'error', error: files.sandboxError })
        throw new Error(files.sandboxError)
      }
      sandbox({ state: 'running', backend: 'docker', port: 49_200 })
    },
    stopSandbox: async (botId) => {
      bots = bots.map((bot) => bot.id === botId ? { ...bot, sandbox: { ...bot.sandbox, state: 'stopped', guiUrl: undefined } } : bot)
      changed()
    },
    reactions: async (sessionId) => reactionsBySession.get(sessionId) ?? [],
    toggleReaction: async ({ botId, sessionId, messageId, emoji, messageExcerpt }) => {
      const current = reactionsBySession.get(sessionId) ?? []
      const exists = current.some((r) => r.messageId === messageId && r.emoji === emoji)
      const next = exists
        ? current.filter((r) => !(r.messageId === messageId && r.emoji === emoji))
        : [
            ...current,
            {
              id: `reaction-${current.length + 1}`,
              botId,
              sessionId,
              messageId,
              emoji,
              ...(messageExcerpt ? { messageExcerpt } : {}),
              createdAt: new Date().toISOString(),
            },
          ]
      reactionsBySession.set(sessionId, next)
      return { added: !exists, reactions: next }
    },
    forwardToBot: async (botId) => ({ botId, sessionId: `home-${botId}`, projectPath: `/bots/${botId}` }),
  }
}
