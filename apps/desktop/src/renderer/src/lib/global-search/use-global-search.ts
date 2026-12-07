import { useEffect, useEffectEvent, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import type { BotSummary } from '@superone/shared/bot'
import type { BotMessageSearchHit } from '@superone/shared/bot-management'
import type { RoomSummary } from '@superone/shared/bot-rooms'
import { isComputerUseSupportedPlatform } from '@superone/shared/mention-capabilities'
import { scoreTextMatch, stripMarkdownForSearch, tokenizeSearchQuery } from '@superone/shared/search-match'
import { useAppStore } from '@/stores/app'
import { searchSettingsCatalog } from './settings-catalog'
import {
  computeNameMatchIndices,
  meetsContentQueryThreshold,
  resolveTargetFileProjects,
  resolveTargetSessionEnvs,
  splitFilePath,
  writeLru,
} from './search-scope-helpers'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  GlobalSearchResultItem,
  GlobalSearchScope,
  ProjectFilterValue,
} from './types'

const TITLE_DEBOUNCE_LOCAL_MS = 70
const TITLE_DEBOUNCE_REMOTE_MS = 180
const FILE_DEBOUNCE_LOCAL_MS = 90
const FILE_DEBOUNCE_REMOTE_MS = 200
const CONTENT_DEBOUNCE_LOCAL_MS = 180
const CONTENT_DEBOUNCE_REMOTE_MS = 300
const SESSION_TITLE_LIMIT_PER_ENV = 12
const SESSION_CONTENT_LIMIT_PER_ENV = 12
const FILE_LIMIT_PER_PROJECT = 15

type SessionTitleItem = Extract<GlobalSearchResultItem, { kind: 'session-title' }>
type SessionContentItem = Extract<GlobalSearchResultItem, { kind: 'session-content' }>
type FileItem = Extract<GlobalSearchResultItem, { kind: 'file' }>
type BotMessageItem = Extract<GlobalSearchResultItem, { kind: 'bot-message' }>

interface AsyncSlice<T> {
  items: T[]
  loading: boolean
}

const EMPTY_SLICE: AsyncSlice<never> = { items: [], loading: false }

/**
 * Starts a slice's search in the render whose inputs changed (`inputsKey`): an
 * inactive search (`cacheKey` null) clears, a cached one shows its hits, and any
 * other marks loading while the slice's effect fetches.
 */
function useSliceStart<T>(
  inputsKey: string,
  cacheKey: string | null,
  cache: ReadonlyMap<string, T[]>,
  setSlice: Dispatch<SetStateAction<AsyncSlice<T>>>,
): void {
  const [startedFor, setStartedFor] = useState<string | null>(null)
  if (startedFor === inputsKey) return
  setStartedFor(inputsKey)
  const cached = cacheKey === null ? undefined : cache.get(cacheKey)
  if (cacheKey === null) setSlice((prev) => (prev.items.length === 0 && !prev.loading ? prev : EMPTY_SLICE))
  else if (cached) setSlice({ items: cached, loading: false })
  else setSlice((prev) => (prev.loading ? prev : { ...prev, loading: true }))
}

export interface GlobalSearchResults {
  settings: Array<Extract<GlobalSearchResultItem, { kind: 'setting' }>>
  sessionTitles: SessionTitleItem[]
  sessionContents: SessionContentItem[]
  files: FileItem[]
  bots: Array<Extract<GlobalSearchResultItem, { kind: 'bot' | 'bot-room' }>>
  botMessages: BotMessageItem[]
  loadingSessions: boolean
  loadingSessionContent: boolean
  loadingFiles: boolean
  loadingBotMessages: boolean
}

export interface UseGlobalSearchParams {
  open: boolean
  query: string
  scope: GlobalSearchScope
  environmentId: EnvironmentFilterValue
  projectPath: ProjectFilterValue
  filterUnmatched?: boolean
  environments: GlobalSearchEnvironmentOption[]
  projects: GlobalSearchProjectOption[]
  currentProject: GlobalSearchProjectOption | null
}

export function useGlobalSearch({
  open,
  query,
  scope,
  environmentId,
  projectPath,
  filterUnmatched = false,
  environments,
  projects,
  currentProject,
}: UseGlobalSearchParams): GlobalSearchResults {
  const { t } = useTranslation()
  const botsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const computerUseSupported = isComputerUseSupportedPlatform(window.app?.platform ?? 'darwin')
  const trimmed = query.trim()

  const [botList, setBotList] = useState<BotSummary[]>([])
  const [roomList, setRoomList] = useState<RoomSummary[]>([])
  const [sessionTitleSlice, setSessionTitleSlice] = useState<AsyncSlice<SessionTitleItem>>({ items: [], loading: false })
  const [sessionContentSlice, setSessionContentSlice] = useState<AsyncSlice<SessionContentItem>>({ items: [], loading: false })
  const [fileSlice, setFileSlice] = useState<AsyncSlice<FileItem>>({ items: [], loading: false })
  const [botMessageSlice, setBotMessageSlice] = useState<AsyncSlice<BotMessageItem>>({ items: [], loading: false })

  const sessionGenRef = useRef(0)
  const contentGenRef = useRef(0)
  const fileGenRef = useRef(0)
  const botMsgGenRef = useRef(0)

  // Hits per query for this palette opening; read while rendering, written by the fetches.
  const [caches] = useState(() => ({
    title: new Map<string, SessionTitleItem[]>(),
    content: new Map<string, SessionContentItem[]>(),
    file: new Map<string, FileItem[]>(),
    botMsg: new Map<string, BotMessageItem[]>(),
  }))

  useEffect(() => {
    if (open) return
    caches.title.clear()
    caches.content.clear()
    caches.file.clear()
    caches.botMsg.clear()
  }, [open, caches])

  const prewarmPathKey = currentProject && !currentProject.missing ? currentProject.pathKey : null
  useEffect(() => {
    if (!open || prewarmPathKey === null) return
    void window.environment?.searchFiles?.(prewarmPathKey, '').catch(() => {})
  }, [open, prewarmPathKey])

  // Closing the palette or turning bots off drops their lists during render.
  const botsListed = open && botsEnabled && !!window.app?.bots
  const [botsWereListed, setBotsWereListed] = useState(botsListed)
  if (botsWereListed !== botsListed) {
    setBotsWereListed(botsListed)
    if (!botsListed) {
      setBotList([])
      setRoomList([])
    }
  }

  useEffect(() => {
    if (!open || !botsEnabled || !window.app?.bots) return
    let cancelled = false
    void Promise.allSettled([
      window.app.bots.list(),
      window.app.bots.rooms?.() ?? Promise.resolve([]),
    ]).then(([botsRes, roomsRes]) => {
      if (cancelled) return
      setBotList(botsRes.status === 'fulfilled' ? botsRes.value : [])
      setRoomList(roomsRes.status === 'fulfilled' ? roomsRes.value : [])
    })
    return () => {
      cancelled = true
    }
  }, [open, botsEnabled])

  const includeSettings = scope === 'all' || scope === 'settings'
  const includeSessions = scope === 'all' || scope === 'sessions'
  const includeFiles = scope === 'all' || scope === 'files'
  const includeBots = botsEnabled && (scope === 'all' || scope === 'bots')

  const settings = useMemo(() => {
    if (!open || !includeSettings || !trimmed) return []
    const limit = scope === 'settings' ? 40 : 6
    return searchSettingsCatalog(trimmed, t, { botsEnabled, computerUseSupported, limit })
  }, [open, includeSettings, scope, trimmed, t, botsEnabled, computerUseSupported])

  const botsById = useMemo(() => new Map(botList.map((b) => [b.id, b])), [botList])
  const readBotsById = useEffectEvent(() => botsById)

  const bots = useMemo<Array<Extract<GlobalSearchResultItem, { kind: 'bot' | 'bot-room' }>>>(() => {
    if (!open || !includeBots || !trimmed) return []
    const needle = trimmed.toLowerCase()
    const matchedBots = botList
      .filter((bot) => (
        !needle
        || bot.name.toLowerCase().includes(needle)
        || bot.slug.toLowerCase().includes(needle)
        || bot.description.toLowerCase().includes(needle)
        || (bot.lastReplyPreview ?? '').toLowerCase().includes(needle)
      ))
      .map<Extract<GlobalSearchResultItem, { kind: 'bot' }>>((bot) => ({
        kind: 'bot',
        key: `bot:${bot.id}`,
        botId: bot.id,
        name: bot.name,
        description: bot.description,
        avatar: bot.avatar,
        isMain: bot.isMain,
        state: bot.state,
      }))
    const matchedRooms = roomList
      .filter((room) => (
        !needle
        || room.name.toLowerCase().includes(needle)
        || room.members.some((m) => m.name.toLowerCase().includes(needle))
        || (room.lastMessagePreview ?? '').toLowerCase().includes(needle)
      ))
      .map<Extract<GlobalSearchResultItem, { kind: 'bot-room' }>>((room) => ({
        kind: 'bot-room',
        key: `bot-room:${room.id}`,
        roomId: room.id,
        name: room.name,
        memberNames: room.members.map((m) => m.name),
        lastMessagePreview: room.lastMessagePreview,
      }))
    const limit = scope === 'bots' ? 30 : 6
    return [...matchedBots, ...matchedRooms].slice(0, limit)
  }, [open, includeBots, trimmed, botList, roomList, scope])

  const targetSessionEnvs = useMemo(
    () => resolveTargetSessionEnvs(environments, environmentId, projectPath, currentProject, filterUnmatched),
    [environments, environmentId, projectPath, currentProject, filterUnmatched],
  )

  const targetSessionEnvsKey = useMemo(
    () => targetSessionEnvs.map(({ env, hostPaths }) => `${env.connectionId}:${hostPaths?.join(',') ?? '*'}`).join('|'),
    [targetSessionEnvs],
  )
  const readTargetSessionEnvs = useEffectEvent(() => targetSessionEnvs)

  const targetFileProjects = useMemo(
    () => resolveTargetFileProjects(environments, projects, environmentId, projectPath, currentProject, filterUnmatched),
    [environments, projects, environmentId, projectPath, currentProject, filterUnmatched],
  )

  const targetFileProjectsKey = useMemo(
    () => targetFileProjects.map((p) => p.pathKey).join('|'),
    [targetFileProjects],
  )
  const readTargetFileProjects = useEffectEvent(() => targetFileProjects)

  const titleCacheKey = open && includeSessions && trimmed && targetSessionEnvs.length > 0
    ? `${scope}\0${targetSessionEnvsKey}\0${trimmed}`
    : null
  useSliceStart(
    [open, includeSessions, trimmed, scope, targetSessionEnvsKey].join('\0'),
    titleCacheKey,
    caches.title,
    setSessionTitleSlice,
  )

  useEffect(() => {
    const gen = ++sessionGenRef.current
    const targets = readTargetSessionEnvs()
    if (!open || !includeSessions || !trimmed || targets.length === 0) return
    const cacheKey = `${scope}\0${targetSessionEnvsKey}\0${trimmed}`
    if (caches.title.has(cacheKey)) return
    const hasRemote = targets.some((t) => t.env.connectionId !== 'local')
    const delay = !trimmed ? 0 : hasRemote ? TITLE_DEBOUNCE_REMOTE_MS : TITLE_DEBOUNCE_LOCAL_MS
    const timer = setTimeout(() => {
      const limit = scope === 'sessions' ? 24 : trimmed ? SESSION_TITLE_LIMIT_PER_ENV : 6
      void Promise.allSettled(
        targets.map(async ({ env, hostPaths }) => {
          const rows = await window.environment.searchSessionsByTitle(
            env.connectionId,
            trimmed,
            limit,
            hostPaths,
            { matchTags: true },
          )
          return rows.map<SessionTitleItem>((row) => ({
            kind: 'session-title',
            key: `session-title:${env.connectionId}:${row.folderPath}:${row.sessionId}`,
            sessionId: row.sessionId,
            title: row.title,
            folderPath: row.folderPath,
            folderName: row.folderName,
            connectionId: env.connectionId,
            environmentLabel: env.label,
            environmentKind: env.kind,
            ...(env.path ? { environmentPath: env.path } : {}),
            provider: row.provider ?? 'claude',
            acpAgentId: row.acpAgentId ?? undefined,
            lastActiveAt: row.lastActiveAt,
            isPinned: row.isPinned,
            isSettled: row.isSettled,
            ...(row.tags?.length ? { tags: row.tags } : {}),
          }))
        }),
      ).then((results) => {
        if (gen !== sessionGenRef.current) return
        const merged = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
        if (!trimmed) {
          merged.sort((a, b) => (Date.parse(b.lastActiveAt) || 0) - (Date.parse(a.lastActiveAt) || 0))
        }
        const sliced = merged.slice(0, scope === 'sessions' ? 30 : 12)
        writeLru(caches.title, cacheKey, sliced)
        setSessionTitleSlice({ items: sliced, loading: false })
      })
    }, delay)
    return () => clearTimeout(timer)
  }, [open, includeSessions, trimmed, scope, targetSessionEnvsKey, caches])

  const contentSearchable = open
    && includeSessions
    && meetsContentQueryThreshold(trimmed)
    && targetSessionEnvs.length > 0
    && !!window.environment?.searchSessionContent
  useSliceStart(
    [open, includeSessions, trimmed, scope, targetSessionEnvsKey].join('\0'),
    contentSearchable ? `${scope}\0${targetSessionEnvsKey}\0${trimmed}` : null,
    caches.content,
    setSessionContentSlice,
  )

  useEffect(() => {
    const gen = ++contentGenRef.current
    const targets = readTargetSessionEnvs()
    if (
      !open
      || !includeSessions
      || !meetsContentQueryThreshold(trimmed)
      || targets.length === 0
      || !window.environment?.searchSessionContent
    ) return
    const cacheKey = `${scope}\0${targetSessionEnvsKey}\0${trimmed}`
    if (caches.content.has(cacheKey)) return
    const hasRemote = targets.some((t) => t.env.connectionId !== 'local')
    const delay = hasRemote ? CONTENT_DEBOUNCE_REMOTE_MS : CONTENT_DEBOUNCE_LOCAL_MS
    const timer = setTimeout(() => {
      const limit = scope === 'sessions' ? 24 : SESSION_CONTENT_LIMIT_PER_ENV
      void Promise.allSettled(
        targets.map(async ({ env, hostPaths }) => {
          const rows = await window.environment.searchSessionContent(
            env.connectionId,
            trimmed,
            limit,
            hostPaths,
          )
          return rows.map<SessionContentItem>((row) => ({
            kind: 'session-content',
            key: `session-content:${env.connectionId}:${row.sessionId}:${row.messageId}`,
            sessionId: row.sessionId,
            title: row.title,
            folderPath: row.folderPath,
            folderName: row.folderName,
            connectionId: env.connectionId,
            environmentLabel: env.label,
            provider: row.provider ?? 'claude',
            acpAgentId: row.acpAgentId ?? undefined,
            messageId: row.messageId,
            role: row.role,
            snippet: row.snippet,
            createdAt: row.createdAt,
            score: row.score,
          }))
        }),
      ).then((results) => {
        if (gen !== contentGenRef.current) return
        const terms = tokenizeSearchQuery(trimmed)
        const merged = results
          .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
          .map((item) => ({
            ...item,
            score: item.score ?? scoreTextMatch(stripMarkdownForSearch(item.snippet), terms, trimmed)?.score ?? 0,
          }))
          .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.createdAt.localeCompare(a.createdAt))
        const sliced = merged.slice(0, scope === 'sessions' ? 24 : 10)
        writeLru(caches.content, cacheKey, sliced)
        setSessionContentSlice({ items: sliced, loading: false })
      })
    }, delay)
    return () => clearTimeout(timer)
  }, [open, includeSessions, trimmed, scope, targetSessionEnvsKey, caches])

  useSliceStart(
    [open, includeFiles, trimmed, scope, targetFileProjectsKey].join('\0'),
    open && includeFiles && trimmed && targetFileProjects.length > 0
      ? `${scope}\0${targetFileProjectsKey}\0${trimmed}`
      : null,
    caches.file,
    setFileSlice,
  )

  useEffect(() => {
    const gen = ++fileGenRef.current
    const targets = readTargetFileProjects()
    if (!open || !includeFiles || !trimmed || targets.length === 0) return
    const cacheKey = `${scope}\0${targetFileProjectsKey}\0${trimmed}`
    if (caches.file.has(cacheKey)) return
    const hasRemote = targets.some((p) => p.connectionId !== 'local')
    const delay = hasRemote ? FILE_DEBOUNCE_REMOTE_MS : FILE_DEBOUNCE_LOCAL_MS
    const timer = setTimeout(() => {
      const perProjectCap = scope === 'files' ? 20 : FILE_LIMIT_PER_PROJECT
      void Promise.allSettled(
        targets.map(async (project) => {
          const matched = await window.environment.searchFiles(project.pathKey, trimmed)
          return matched.slice(0, perProjectCap).map((hit) => {
            const { name, parentDir } = splitFilePath(hit.path)
            return {
              score: hit.score,
              item: {
                kind: 'file' as const,
                key: `file:${project.pathKey}:${hit.path}:${hit.isDirectory ? 'd' : 'f'}`,
                path: hit.path,
                name,
                parentDir,
                isDirectory: hit.isDirectory,
                matchIndices: computeNameMatchIndices(hit.path, hit.matchIndices),
                projectPath: project.pathKey,
                projectName: project.name,
                connectionId: project.connectionId,
                environmentLabel: project.environmentLabel,
                projectId: project.projectId,
              },
            }
          })
        }),
      ).then((results) => {
        if (gen !== fileGenRef.current) return
        const merged = results
          .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
          .sort((a, b) => b.score - a.score)
          .map((entry) => entry.item)
        const sliced = merged.slice(0, scope === 'files' ? 40 : 12)
        writeLru(caches.file, cacheKey, sliced)
        setFileSlice({ items: sliced, loading: false })
      })
    }, delay)
    return () => clearTimeout(timer)
  }, [open, includeFiles, trimmed, scope, targetFileProjectsKey, caches])

  useSliceStart(
    [open, includeBots, trimmed, scope].join('\0'),
    open && includeBots && meetsContentQueryThreshold(trimmed) && window.app?.bots?.searchMessages
      ? `${scope}\0${trimmed}`
      : null,
    caches.botMsg,
    setBotMessageSlice,
  )

  useEffect(() => {
    const gen = ++botMsgGenRef.current
    if (!open || !includeBots || !meetsContentQueryThreshold(trimmed) || !window.app?.bots?.searchMessages) return
    const cacheKey = `${scope}\0${trimmed}`
    if (caches.botMsg.has(cacheKey)) return
    const timer = setTimeout(() => {
      const limit = scope === 'bots' ? 24 : 8
      void window.app.bots.searchMessages!(trimmed, limit)
        .then((hits: BotMessageSearchHit[]) => {
          if (gen !== botMsgGenRef.current) return
          const botsById = readBotsById()
          const mapped = hits.map<BotMessageItem>((hit, idx) => {
            const bot = hit.botId ? botsById.get(hit.botId) : undefined
            return {
              kind: 'bot-message',
              key: `bot-msg:${hit.kind}:${hit.sessionId ?? hit.roomId ?? idx}:${hit.messageId ?? idx}`,
              targetKind: hit.kind,
              messageId: hit.messageId,
              botId: hit.botId,
              botName: hit.botName ?? bot?.name,
              botAvatar: bot?.avatar,
              botIsMain: bot?.isMain,
              botState: bot?.state,
              sessionId: hit.sessionId,
              projectPath: hit.projectPath,
              roomId: hit.roomId,
              roomName: hit.roomName,
              snippet: hit.snippet,
              createdAt: hit.createdAt,
              score: hit.score,
            }
          })
          writeLru(caches.botMsg, cacheKey, mapped)
          setBotMessageSlice({ items: mapped, loading: false })
        })
        .catch(() => {
          if (gen !== botMsgGenRef.current) return
          setBotMessageSlice({ items: [], loading: false })
        })
    }, CONTENT_DEBOUNCE_LOCAL_MS)
    return () => clearTimeout(timer)
  }, [open, includeBots, trimmed, scope, caches])

  return {
    settings,
    sessionTitles: sessionTitleSlice.items,
    sessionContents: sessionContentSlice.items,
    files: fileSlice.items,
    bots,
    botMessages: botMessageSlice.items,
    loadingSessions: sessionTitleSlice.loading,
    loadingSessionContent: sessionContentSlice.loading,
    loadingFiles: fileSlice.loading,
    loadingBotMessages: botMessageSlice.loading,
  }
}
