import { useMemo } from 'react'
import type { BotSummary } from '@superone/shared/bot'
import { useAppStore } from '@/stores/app'
import type { SessionScope } from '@/stores/chat'
import { useBots } from '../sidebar/use-bots'

export function isBotDmSession(
  bot: BotSummary | null | undefined,
  sessionId: string | null | undefined,
  scope?: Pick<SessionScope, 'plainSession'> | null,
): boolean {
  if (scope?.plainSession) return false
  return Boolean(bot && (!sessionId || !bot.homeSessionId || sessionId === bot.homeSessionId))
}

export function useBotForProject(projectPath: string | null | undefined): BotSummary | null {
  const botsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const bots = useBots(botsEnabled && Boolean(projectPath))
  return useMemo(
    () => (projectPath ? bots.find((bot) => bot.homePath === projectPath) ?? null : null),
    [bots, projectPath],
  )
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
    return projectPath ? bots.find((bot) => bot.homePath === projectPath) ?? null : null
  }, [bots, projectPath, sessionId])
}

export function useActiveBot(): BotSummary | null {
  const currentFolder = useAppStore((s) => s.currentFolder)
  return useBotForProject(currentFolder)
}
