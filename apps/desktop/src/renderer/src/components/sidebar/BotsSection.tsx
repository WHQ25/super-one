import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot } from 'lucide-react'
import { toast } from 'sonner'
import type { BotSummary } from '@superone/shared/bot'
import { SidebarCollapse } from './SidebarCollapse'
import { SidebarSectionLabel } from './SidebarSectionLabel'
import { sidebarSectionPanelId, useSidebarSectionCollapsed } from './sidebar-section-collapse'
import { BotRow } from './BotRow'

export interface BotsSectionProps {
  bots: BotSummary[]
  /** The chat on screen, to mark the bot whose Home Thread it is. */
  activeFolder: string | null
  activeSessionId: string | null
  /** Resolves (creating when needed) the bot's Home Thread. */
  openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>
  onSwitchSession: (folderPath: string, sessionId: string) => void | Promise<void>
}

/** The Bots group: one row per bot, the main bot first. */
export function BotsSection({ bots, activeFolder, activeSessionId, openHome, onSwitchSession }: BotsSectionProps) {
  const { t } = useTranslation()
  const [collapsed, toggle] = useSidebarSectionCollapsed('bots')
  const [opening, setOpening] = useState<string | null>(null)
  if (bots.length === 0) return null
  const unreadTotal = bots.reduce((sum, bot) => sum + bot.unread, 0)

  const open = async (bot: BotSummary) => {
    setOpening(bot.id)
    try {
      const home = await openHome(bot.id)
      await onSwitchSession(home.projectPath, home.sessionId)
    } catch (err) {
      toast.error(t('bots.row.openFailed', { error: err instanceof Error ? err.message : String(err) }))
    } finally {
      setOpening(null)
    }
  }

  return (
    <div className="flex min-w-0 flex-col px-2 pt-1 pb-1" data-sidebar-bots>
      <SidebarSectionLabel
        section="bots"
        count={unreadTotal || bots.length}
        collapsed={collapsed}
        onToggle={toggle}
        icon={<Bot className="text-sidebar-foreground/45" />}
      >
        {t('sidebar.bots')}
      </SidebarSectionLabel>
      <SidebarCollapse id={sidebarSectionPanelId('bots')} open={!collapsed}>
        {bots.map((bot) => (
          <BotRow
            key={bot.id}
            bot={bot}
            isActive={activeFolder === bot.homePath && !!bot.homeSessionId && activeSessionId === bot.homeSessionId}
            opening={opening === bot.id}
            onOpen={(target) => void open(target)}
          />
        ))}
      </SidebarCollapse>
    </div>
  )
}
