import { useTranslation } from 'react-i18next'
import { Box, Monitor, Server } from 'lucide-react'
import type { BotSummary } from '@superone/shared/bot'
import { useActiveSession, useChatStore, useSessionScope } from '@/stores/chat'
import { openBotSettingsTab } from '@/components/activity/activity-panel-api'
import { StatusBarMailbox } from '@/components/chat/chat-status-bar/StatusBarMailbox'
import { StatusBarPermission } from '@/components/chat/chat-status-bar/StatusBarPermission'
import { StatusBarPip, useHiddenPipTarget } from '@/components/chat/chat-status-bar/StatusBarPip'
import { StatusBarSandbox } from '@/components/chat/chat-status-bar/StatusBarSandbox'
import { StatusBarSchedules } from '@/components/chat/chat-status-bar/StatusBarSchedules'

export interface BotStatusBarProps {
  bot: BotSummary
  onOpenSettings?: (bot: BotSummary) => void
}

export function BotStatusBar({ bot, onOpenSettings }: BotStatusBarProps) {
  const { t } = useTranslation()
  const scope = useSessionScope()
  const activeSessionId = useActiveSession((s) => scope?.sessionId ?? s._activeSessionId)
  const activeProject = useChatStore((s) => s.activeProject)
  const sessionProject = scope?.projectPath ?? activeProject
  const sessionSchedules = useActiveSession((s) => s.sessionSchedules)
  const sessionProvider = useActiveSession((s) => s.sessionProvider)
  const preferredProvider = useActiveSession((s) => s.preferredProvider)
  const activeProvider = sessionProvider ?? preferredProvider
  const hiddenPipTarget = useHiddenPipTarget(activeSessionId)

  const computerKind = bot.spec.computer.kind
  const ComputerIcon = computerKind === 'sandbox' ? Box : computerKind === 'remote' ? Server : Monitor
  const openSettings = onOpenSettings ?? ((target: BotSummary) => openBotSettingsTab(target.id, target.name))

  return (
    <div
      data-bot-status-bar={bot.id}
      className="relative flex items-center gap-2 whitespace-nowrap px-3 pb-0.5 @lg:px-7 text-xs text-muted-foreground"
    >
      <button
        type="button"
        onClick={() => openSettings(bot)}
        title={t('bots.panel.settings')}
        className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
      >
        <ComputerIcon className="size-3 shrink-0" />
        <span className="truncate">{t(`chat.permission.bot.computer.${computerKind}`)}</span>
      </button>

      <div className="h-3 w-px bg-border" />

      <StatusBarPermission activeProvider={activeProvider} compactIndicators={false} />

      <div className="flex-1" />

      <StatusBarMailbox sessionId={activeSessionId} projectPath={sessionProject} />
      <StatusBarSchedules schedules={sessionSchedules} />

      {hiddenPipTarget && (
        <>
          <div className="h-3 w-px bg-border" />
          <StatusBarPip target={hiddenPipTarget} />
        </>
      )}

      <StatusBarSandbox
        activeProvider={activeProvider}
        compactIndicators={false}
        showDivider={hiddenPipTarget != null}
      />
    </div>
  )
}
