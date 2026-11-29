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

export function useActiveBot(): BotSummary | null {
  const currentFolder = useAppStore((s) => s.currentFolder)
  return useBotForProject(currentFolder)
}
