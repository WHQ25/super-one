import { useMemo } from 'react'
import type { BotSummary } from '@superone/shared/bot'
import { useAppStore } from '@/stores/app'
import { useBots } from '../sidebar/use-bots'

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
