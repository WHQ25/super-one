import { useMemo } from 'react'
import type { BotSummary } from '@superone/shared/bot'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { useAppStore } from '@/stores/app'
import { useChatStore, type SessionScope } from '@/stores/chat'
import { useBots } from '../sidebar/use-bots'

/**
 * The bot whose home is on screen. A node or sandbox home is a remote project
 * key, not the bot's folder on this machine, so the open session id counts too.
 */
export function findActiveBot<T extends Pick<BotSummary, 'id' | 'homePath' | 'homeSessionId'>>(
  bots: readonly T[],
  projectPath: string | null | undefined,
  sessionId: string | null | undefined,
): T | null {
  if (projectPath) {
    const byPath = bots.find((bot) => bot.homePath === projectPath)
    if (byPath) return byPath
  }
  if (sessionId) {
    const bySession = bots.find((bot) => bot.homeSessionId === sessionId || botHomeIdFor(bot.id) === sessionId)
    if (bySession) return bySession
  }
  return null
}

export interface ViewingBotNav {
  id: string
  homePath: string | null
  homeSessionId?: string | null
}

export interface BotHomeLanding {
  botId: string
  projectPath: string
  sessionId: string
}

/**
 * Stay on the bot the user opened. A folder change is that bot's Home Thread
 * landing, or the user going to another session. The second one leaves.
 */
export function keepViewingBot(input: {
  folderChanged: boolean
  sessionChanged: boolean
  currentFolder: string | null
  currentSessionId: string | null | undefined
  viewing: ViewingBotNav | null
  landing: BotHomeLanding | null
}): boolean {
  const { viewing } = input
  if (!viewing) return false
  if (viewingBotArrived(input)) return true
  const landing = input.landing?.botId === viewing.id ? input.landing : null
  if (landing && input.currentFolder === landing.projectPath) return true
  if (!input.folderChanged && !input.sessionChanged) return true
  // A reload can drop the active session id without the user opening another chat.
  if (!input.folderChanged && !input.currentSessionId) return true
  if (!input.sessionChanged && input.currentFolder && input.currentFolder === viewing.homePath) return true
  return false
}

/**
 * The bot to show after the one on screen leaves the list. The session still
 * parked behind it wins; otherwise the main bot, then whatever remains.
 */
export function replacementForLeftBot<T extends Pick<BotSummary, 'id' | 'homePath' | 'homeSessionId' | 'isMain'>>(
  bots: readonly T[],
  leftId: string,
  current: { folder: string | null; sessionId: string | null | undefined },
): T | null {
  const remaining = bots.filter((bot) => bot.id !== leftId)
  return findActiveBot(remaining, current.folder, current.sessionId)
    ?? remaining.find((bot) => bot.isMain)
    ?? remaining[0]
    ?? null
}

/** The Home Thread this open was heading for is the session now on screen. */
export function viewingBotArrived(input: {
  currentSessionId: string | null | undefined
  viewing: ViewingBotNav | null
  landing: BotHomeLanding | null
}): boolean {
  const { viewing } = input
  if (!viewing || !input.currentSessionId) return false
  if (input.currentSessionId === botHomeIdFor(viewing.id)) return true
  if (viewing.homeSessionId === input.currentSessionId) return true
  return input.landing?.botId === viewing.id && input.landing.sessionId === input.currentSessionId
}

/**
 * The sidebar row of the bot the user is in, including one whose thread has
 * not started. While a bot is explicitly open, the session parked behind it
 * does not keep its own row selected.
 */
export function isAtBotHome(
  bot: Pick<BotSummary, 'id' | 'homePath' | 'homeSessionId'>,
  folder: string | null | undefined,
  sessionId: string | null | undefined,
): boolean {
  if (!sessionId) return false
  return folder === bot.homePath
    || sessionId === botHomeIdFor(bot.id)
    || Boolean(bot.homeSessionId && sessionId === bot.homeSessionId)
}

export function isOpenBotRow(
  bot: Pick<BotSummary, 'id' | 'homePath' | 'homeSessionId'>,
  view: { folder: string | null; sessionId: string | null; roomId: string | null; viewingBotId: string | null },
): boolean {
  if (view.roomId) return false
  if (view.viewingBotId) return view.viewingBotId === bot.id
  if (view.sessionId === botHomeIdFor(bot.id)) return true
  if (bot.homeSessionId && view.sessionId === bot.homeSessionId) return true
  return view.folder === bot.homePath && Boolean(view.sessionId)
}

export function isBotListedHomeSession(
  bot: Pick<BotSummary, 'homeSessionId' | 'homeSessions'> | null | undefined,
  sessionId: string | null | undefined,
): boolean {
  if (!bot || !sessionId) return false
  return bot.homeSessionId === sessionId || Boolean(bot.homeSessions?.some((h) => h.sessionId === sessionId))
}

export function isBotDmSession(
  bot: BotSummary | null | undefined,
  sessionId: string | null | undefined,
  scope?: Pick<SessionScope, 'plainSession'> | null,
): boolean {
  if (scope?.plainSession) return false
  return Boolean(
    bot && (
      !sessionId
      || sessionId === botHomeIdFor(bot.id)
      || !bot.homeSessionId
      || isBotListedHomeSession(bot, sessionId)
    ),
  )
}

export function useBotForProject(projectPath: string | null | undefined): BotSummary | null {
  const botsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const bots = useBots(botsEnabled && Boolean(projectPath))
  return useMemo(() => findActiveBot(bots, projectPath, null), [bots, projectPath])
}

export function useBotForSession(
  projectPath: string | null | undefined,
  sessionId: string | null | undefined,
): BotSummary | null {
  const botsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const bots = useBots(botsEnabled && Boolean(projectPath || sessionId))
  return useMemo(() => {
    if (sessionId) {
      const byWork = bots.find((bot) => bot.workSessions?.some((w) => w.sessionId === sessionId))
      if (byWork) return byWork
    }
    return findActiveBot(bots, projectPath, sessionId)
  }, [bots, projectPath, sessionId])
}

export function useActiveBot(): BotSummary | null {
  const currentFolder = useAppStore((s) => s.currentFolder)
  const sessionId = useChatStore((s) => (
    currentFolder ? s.projectSessions[currentFolder]?._activeSessionId ?? null : null
  ))
  const botsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const bots = useBots(botsEnabled && Boolean(currentFolder || sessionId))
  return useMemo(() => findActiveBot(bots, currentFolder, sessionId), [bots, currentFolder, sessionId])
}
