import { useEffect, useMemo, useState } from 'react'
import type { TFunction } from 'i18next'
import type { BotAvatar, BotProject, BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI, BotMemoryNoteView } from '@superone/shared/bot-management'
import { matchBuiltinMention, type BuiltinMentionMatchRank } from '@superone/shared/mention-capability-match'
import { useBots } from '@/components/sidebar/use-bots'
import { useAppStore } from '@/stores/app'

export type BotMentionPortalId = 'bot' | 'memory' | 'project'

export type BotMentionFlatItem =
  | {
      kind: 'bot-portal'
      portal: BotMentionPortalId
      displayName: string
      matchIndices: number[]
      keywordMatchIndices: number[]
      matchRank: BuiltinMentionMatchRank
    }
  | {
      kind: 'bot-ref'
      id: string
      slug: string
      name: string
      description: string
      /** It starts no turn now: mentioning it gets no reply. */
      offline?: boolean
      avatar?: BotAvatar
      isMain?: boolean
      /** A room's `@all`: every member, not one bot. */
      everyone?: boolean
      matchIndices: number[]
      keywordMatchIndices?: number[]
    }
  | {
      kind: 'bot-memory'
      path: string
      title: string
      description: string
      matchIndices: number[]
    }
  | {
      kind: 'bot-project'
      name: string
      path: string
      remote: string
      matchIndices: number[]
    }

export const BOT_MENTION_GROUP_ORDER = ['bot-ref', 'bot-memory', 'bot-project'] as const

export function isBotMentionFlatItem(item: { kind: string }): item is BotMentionFlatItem {
  return item.kind === 'bot-portal' || item.kind === 'bot-ref' || item.kind === 'bot-memory' || item.kind === 'bot-project'
}

export function botMentionGroupKey(item: BotMentionFlatItem): string {
  if (item.kind === 'bot-portal') return 'capability'
  return item.kind
}

export interface ParsedBotMentionQuery {
  portal: BotMentionPortalId
  query: string
}

const BOT_MENTION_QUERY_RE = /^(bot|memory|project)(?:\s(.*))?$/i

export function isBotMentionQuery(raw: string): boolean {
  return /^(bot|memory|project)(?:\s|$)/i.test(raw)
}

export function parseBotMentionQuery(raw: string): ParsedBotMentionQuery | null {
  const match = BOT_MENTION_QUERY_RE.exec(raw)
  if (!match) return null
  return {
    portal: match[1]!.toLowerCase() as BotMentionPortalId,
    query: (match[2] ?? '').trim(),
  }
}

export function remainingBotArgumentHint(queryAfterAt: string): string | null {
  const parsed = parseBotMentionQuery(queryAfterAt)
  if (!parsed || parsed.query) return null
  if (parsed.portal === 'bot') return '<bot>'
  if (parsed.portal === 'memory') return '<note>'
  return '<project>'
}

export function botMentionAllowsSpaces(queryAfterAt: string, labels: readonly string[]): boolean {
  if (isBotMentionQuery(queryAfterAt)) return true
  if (!queryAfterAt.includes(' ')) return false
  const typed = queryAfterAt.toLowerCase()
  return labels.some((label) => label.toLowerCase().startsWith(typed))
}

export function fuzzyIndices(target: string, query: string): number[] | null {
  if (!query) return []
  const lower = target.toLowerCase()
  const needle = query.toLowerCase()
  const idx = lower.indexOf(needle)
  if (idx !== -1) {
    return Array.from({ length: needle.length }, (_, i) => idx + i)
  }
  const indices: number[] = []
  let pos = 0
  for (let i = 0; i < needle.length; i++) {
    const found = lower.indexOf(needle[i]!, pos)
    if (found === -1) return null
    indices.push(found)
    pos = found + 1
  }
  return indices
}

function normalizePath(value: string): string {
  return value.replace(/\/+$/, '')
}

export function projectFolderName(projectPath: string): string {
  return normalizePath(projectPath).split('/').pop() || projectPath
}

export interface BotMentionProject {
  name: string
  path: string
  remote: string
}

export interface BotMentionData {
  otherBots: BotSummary[]
  notes: BotMemoryNoteView[]
  projects: BotMentionProject[]
  settled?: boolean
}

export function collectBotMentionProjects(
  boundProjects: readonly BotProject[] | undefined,
  recentFolders: readonly { path: string; name?: string; missing?: boolean }[],
  botHomePaths: readonly string[],
): BotMentionProject[] {
  const botHomes = new Set(botHomePaths.map(normalizePath))
  const seen = new Set<string>()
  const out: BotMentionProject[] = []
  for (const project of boundProjects ?? []) {
    const key = normalizePath(project.path)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      name: projectFolderName(project.path),
      path: project.path,
      remote: project.remote,
    })
  }
  for (const folder of recentFolders) {
    if (folder.missing || folder.path.startsWith('remote:')) continue
    const key = normalizePath(folder.path)
    if (!key || botHomes.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push({
      name: folder.name || projectFolderName(folder.path),
      path: folder.path,
      remote: '',
    })
  }
  return out
}

export function useBotMentionSpaceLabels(
  activeBot: BotSummary | null | undefined,
  api: BotManagementAPI | undefined = window.app?.bots,
): string[] {
  const allBots = useBots(Boolean(activeBot), api)
  const recentFolders = useAppStore((s) => s.recentFolders)
  return useMemo(() => {
    if (!activeBot) return []
    const projects = collectBotMentionProjects(
      activeBot.spec.projects,
      recentFolders,
      allBots.map((row) => row.homePath),
    )
    const labels: string[] = []
    for (const bot of allBots) {
      if (bot.id !== activeBot.id && bot.name.includes(' ')) labels.push(bot.name)
    }
    for (const project of projects) {
      if (project.name.includes(' ')) labels.push(project.name)
    }
    return labels
  }, [activeBot, allBots, recentFolders])
}

// Shared so resetting to empty bails out of a re-render instead of looping when `api` changes identity.
const NO_BOTS: BotSummary[] = []
const NO_NOTES: BotMemoryNoteView[] = []

export function useBotMentionData(
  activeBot: BotSummary | null | undefined,
  api: BotManagementAPI | undefined = window.app?.bots,
): BotMentionData {
  const recentFolders = useAppStore((s) => s.recentFolders)
  const [allBots, setAllBots] = useState<BotSummary[]>(NO_BOTS)
  const [botsSettled, setBotsSettled] = useState(!activeBot || !api)
  const [notes, setNotes] = useState<BotMemoryNoteView[]>(NO_NOTES)
  const [notesSettled, setNotesSettled] = useState(!activeBot || !api)
  const activeBotId = activeBot?.id

  // Another bot (or none) restarts both lists during render; the effects then load them.
  const [dataFor, setDataFor] = useState({ activeBotId, api })
  if (dataFor.activeBotId !== activeBotId || dataFor.api !== api) {
    setDataFor({ activeBotId, api })
    if (activeBotId === undefined || !api) {
      setAllBots(NO_BOTS)
      setBotsSettled(true)
      setNotes(NO_NOTES)
      setNotesSettled(true)
    } else {
      setBotsSettled(false)
      setNotesSettled(false)
    }
  }

  useEffect(() => {
    if (activeBotId === undefined || !api) return
    let alive = true
    const load = () => {
      void api.list()
        .then((next) => {
          if (!alive) return
          setAllBots(next)
          setBotsSettled(true)
        })
        .catch(() => {
          if (!alive) return
          setAllBots(NO_BOTS)
          setBotsSettled(true)
        })
    }
    load()
    const stop = api.onChanged(load)
    return () => {
      alive = false
      stop()
    }
  }, [activeBotId, api])

  useEffect(() => {
    if (activeBotId === undefined || !api) return
    let alive = true
    void api.files(activeBotId)
      .then((view) => {
        if (!alive) return
        const flat = [...view.notes, ...view.groups.flatMap((group) => group.notes)]
        setNotes(flat.filter((note) => !note.deprecated))
        setNotesSettled(true)
      })
      .catch(() => {
        if (!alive) return
        setNotes(NO_NOTES)
        setNotesSettled(true)
      })
    return () => { alive = false }
  }, [activeBotId, api])

  const otherBots = useMemo(
    () => (activeBot ? allBots.filter((row) => row.id !== activeBot.id) : []),
    [allBots, activeBot],
  )
  const projects = useMemo(
    () => (activeBot
      ? collectBotMentionProjects(
          activeBot.spec.projects,
          recentFolders,
          allBots.map((row) => row.homePath),
        )
      : []),
    [activeBot, recentFolders, allBots],
  )

  return { otherBots, notes, projects, settled: botsSettled && notesSettled }
}

export function matchBotMentionPortals(query: string, t: TFunction): Array<Extract<BotMentionFlatItem, { kind: 'bot-portal' }>> {
  const defs: Array<{ portal: BotMentionPortalId; labelKey: string; aliases: string[] }> = [
    { portal: 'bot', labelKey: 'chat.mentionPopup.capabilityBot', aliases: ['Bot', 'Bots'] },
    { portal: 'memory', labelKey: 'chat.mentionPopup.capabilityMemory', aliases: ['Memory', 'Notes'] },
    { portal: 'project', labelKey: 'chat.mentionPopup.capabilityProject', aliases: ['Project', 'Repo', 'Repository'] },
  ]
  const out: Array<Extract<BotMentionFlatItem, { kind: 'bot-portal' }>> = []
  for (const def of defs) {
    const displayName = t(def.labelKey)
    const scored = matchBuiltinMention(def.portal, [displayName, ...def.aliases], query)
    if (!scored) continue
    out.push({
      kind: 'bot-portal',
      portal: def.portal,
      displayName,
      matchIndices: scored.labelIndices,
      keywordMatchIndices: scored.keywordIndices,
      matchRank: scored.rank,
    })
  }
  return out
}

export function matchBotMentionItems(
  portal: BotMentionPortalId,
  query: string,
  data: BotMentionData,
): BotMentionFlatItem[] {
  if (portal === 'bot') {
    const out: BotMentionFlatItem[] = []
    for (const bot of data.otherBots) {
      const nameIdx = fuzzyIndices(bot.name, query)
      const slugIdx = fuzzyIndices(bot.slug, query)
      const descIdx = query ? fuzzyIndices(bot.description, query) : []
      if (nameIdx === null && slugIdx === null && descIdx === null) continue
      out.push({
        kind: 'bot-ref',
        id: bot.id,
        slug: bot.slug,
        name: bot.name,
        description: bot.description,
        avatar: bot.avatar,
        ...(bot.isMain ? { isMain: true } : {}),
        matchIndices: nameIdx ?? [],
        keywordMatchIndices: slugIdx ?? [],
      })
    }
    return out
  }
  if (portal === 'memory') {
    const out: BotMentionFlatItem[] = []
    for (const note of data.notes) {
      const pathIdx = fuzzyIndices(note.path, query)
      const descIdx = query ? fuzzyIndices(note.description, query) : []
      if (pathIdx === null && descIdx === null) continue
      out.push({
        kind: 'bot-memory',
        path: note.path,
        title: note.title,
        description: note.description,
        matchIndices: pathIdx ?? [],
      })
    }
    return out
  }
  const out: BotMentionFlatItem[] = []
  for (const project of data.projects) {
    const nameIdx = fuzzyIndices(project.name, query)
    if (nameIdx === null) continue
    out.push({
      kind: 'bot-project',
      name: project.name,
      path: project.path,
      remote: project.remote,
      matchIndices: nameIdx,
    })
  }
  return out
}

export function matchDirectBotMentions(query: string, data: BotMentionData): BotMentionFlatItem[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  return [
    ...matchBotMentionItems('bot', trimmed, data).slice(0, 3),
    ...matchBotMentionItems('memory', trimmed, data).slice(0, 3),
    ...matchBotMentionItems('project', trimmed, data).slice(0, 3),
  ]
}
