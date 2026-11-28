import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot } from 'lucide-react'
import { toast } from 'sonner'
import type { BotSummary } from '@superone/shared/bot'
import { formatUnreadCount } from '@superone/shared/bot'
import type { RoomSummary } from '@superone/shared/bot-rooms'
import { Loader2, MessagesSquare } from 'lucide-react'
import { SidebarCollapse } from './SidebarCollapse'
import { SidebarSectionLabel } from './SidebarSectionLabel'
import { sidebarSectionPanelId, useSidebarSectionCollapsed } from './sidebar-section-collapse'
import { BotRow } from './BotRow'
import { cn } from '@superone/ui/lib/utils'

export interface BotsSectionProps {
  bots: BotSummary[]
  /** The chat on screen, to mark the bot whose Home Thread it is. */
  activeFolder: string | null
  activeSessionId: string | null
  /** Resolves (creating when needed) the bot's Home Thread. */
  openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>
  onSwitchSession: (folderPath: string, sessionId: string) => void | Promise<void>
  rooms?: RoomSummary[]
  activeRoomId?: string | null
  onOpenRoom?: (roomId: string) => void
}

/** One room: its name, its members' avatars, who is replying and how many bot messages are unread. */
export function RoomRow({ room, isActive, onOpen }: { room: RoomSummary; isActive: boolean; onOpen: (roomId: string) => void }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      data-room-id={room.id}
      onClick={() => onOpen(room.id)}
      className={cn(
        'flex w-full min-w-0 items-center gap-2 rounded-md py-1.5 pl-2.5 pr-2 text-left transition-colors hover:bg-sidebar-hover',
        isActive && 'bg-sidebar-accent sidebar-selected',
      )}
    >
      <MessagesSquare className="size-4 shrink-0 text-sidebar-foreground/60" />
      <span className={cn('min-w-0 flex-1 truncate text-sm', room.unread > 0 && 'font-medium')}>{room.name}</span>
      <span aria-hidden className="shrink-0 text-[11px] tracking-tighter">{room.members.slice(0, 3).map((member) => member.avatar?.emoji ?? '🤖').join('')}</span>
      {room.replyingBotId && <Loader2 aria-label={t('rooms.active')} className="size-3 shrink-0 animate-spin text-sidebar-foreground/60" />}
      {room.unread > 0 && (
        <span aria-label={t('bots.row.unread', { count: room.unread })} className="min-w-4 shrink-0 rounded-full bg-primary px-1.5 py-px text-center text-[10px] font-semibold leading-4 text-primary-foreground">
          {formatUnreadCount(room.unread)}
        </span>
      )}
    </button>
  )
}

/** The Bots group: one row per bot, the main bot first. */
export function BotsSection({ bots, activeFolder, activeSessionId, openHome, onSwitchSession, rooms = [], activeRoomId = null, onOpenRoom }: BotsSectionProps) {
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
          <div key={bot.id} className="min-w-0">
            <BotRow
              bot={bot}
              isActive={activeFolder === bot.homePath && !!bot.homeSessionId && activeSessionId === bot.homeSessionId}
              opening={opening === bot.id}
              onOpen={(target) => void open(target)}
            />
            {bot.workSessions?.length ? (
              <ul className="ml-5 border-l border-sidebar-border/70 pl-1.5" aria-label={t('bots.row.workSessions', { name: bot.name })}>
                {bot.workSessions.map((work) => (
                  <li key={work.sessionId}>
                    <button
                      type="button"
                      onClick={() => void onSwitchSession(bot.homePath, work.sessionId)}
                      className={cn(
                        'flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-sidebar-foreground/80 hover:bg-sidebar-hover',
                        activeFolder === bot.homePath && activeSessionId === work.sessionId && 'bg-sidebar-accent sidebar-selected',
                      )}
                    >
                      <span className="min-w-0 truncate">{work.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
        {rooms.length > 0 && onOpenRoom && (
          <div className="mt-1" aria-label={t('sidebar.rooms')} role="group">
            {rooms.map((room) => <RoomRow key={room.id} room={room} isActive={activeRoomId === room.id} onOpen={onOpenRoom} />)}
          </div>
        )}
      </SidebarCollapse>
    </div>
  )
}
