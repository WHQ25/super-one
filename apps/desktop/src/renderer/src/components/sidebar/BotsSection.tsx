import { useTranslation } from 'react-i18next'
import { isOpenBotRow } from '@/components/bots/use-active-bot'
import { useAppStore } from '@/stores/app'
import { Bot, Plus } from 'lucide-react'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import type { RoomSummary } from '@superone/shared/bot-rooms'
import { cn } from '@superone/ui/lib/utils'
import { BotActionsMenu } from './BotActionsMenu'
import { SidebarCollapse } from './SidebarCollapse'
import { SidebarSectionLabel } from './SidebarSectionLabel'
import { sidebarSectionPanelId, useSidebarSectionCollapsed } from './sidebar-section-collapse'
import { BotRow, RoomGroupAvatar, UnreadCountBadge, WorkingCornerBadge } from './BotRow'
import { botViewLocation, useOpenBot } from './use-open-bot'
import { sidebarHoverCardRowClass } from './multi-host/SessionHoverCard'

export interface BotsSectionProps {
  bots: BotSummary[]
  activeFolder: string | null
  activeSessionId: string | null
  openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>
  onSwitchSession: (folderPath: string, sessionId: string) => void | Promise<void>
  rooms?: RoomSummary[]
  activeRoomId?: string | null
  onOpenRoom?: (roomId: string) => void
  api?: BotManagementAPI
}

export function RoomRow({ room, isActive, onOpen }: { room: RoomSummary; isActive: boolean; onOpen: (roomId: string) => void }) {
  const { t } = useTranslation()
  const hasUnread = room.unread > 0
  const subtitle = room.lastMessagePreview || room.members.map((member) => member.name).join(', ')
  return (
    <button
      type="button"
      data-room-id={room.id}
      onClick={() => onOpen(room.id)}
      className={cn(
        'group/bot flex w-full min-w-0 cursor-pointer items-center gap-2.5 overflow-hidden rounded-lg py-1.5 pl-2 pr-2 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring',
        isActive ? 'bg-sidebar-accent sidebar-selected' : sidebarHoverCardRowClass,
      )}
    >
      <div className="relative flex size-8 shrink-0 items-center justify-center" data-room-avatar-slot>
        <RoomGroupAvatar members={room.members} isActive={isActive} />
        {hasUnread && <UnreadCountBadge count={room.unread} label={t('bots.row.unread', { count: room.unread })} />}
        {room.replyingBotIds?.length ? <WorkingCornerBadge label={t('rooms.active')} /> : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={cn('min-w-0 flex-1 truncate text-sm leading-tight', hasUnread ? 'font-semibold' : 'font-medium')}>
            {room.name}
          </span>
        </div>
        <p
          className={cn(
            'mt-0.5 truncate text-xs leading-tight',
            isActive ? 'text-sidebar-accent-foreground/60' : 'text-sidebar-foreground/50',
          )}
          data-room-preview
        >
          {subtitle || '\u00A0'}
        </p>
      </div>
    </button>
  )
}

export function BotsSection({
  bots,
  activeFolder,
  activeSessionId,
  openHome,
  onSwitchSession,
  rooms = [],
  activeRoomId = null,
  onOpenRoom,
  api = window.app?.bots,
}: BotsSectionProps) {
  const { t } = useTranslation()
  const viewingBotId = useAppStore((s) => s.viewingBotId)
  const [collapsed, toggle] = useSidebarSectionCollapsed('bots')
  const location = botViewLocation(activeRoomId, activeSessionId)
  const { open, openingId } = useOpenBot({ openHome, onSwitchSession, location })
  if (bots.length === 0) return null
  const unreadTotal = bots.reduce((sum, bot) => sum + bot.unread, 0)

  const actions = api ? (
    <BotActionsMenu
      bots={bots}
      openHome={openHome}
      onSwitchSession={onSwitchSession}
      onOpenRoom={onOpenRoom}
      location={location}
      api={api}
      trigger={(
        <IconButton size="xs" variant="nested" aria-label={t('bots.actions.menuLabel')}>
          <Plus />
        </IconButton>
      )}
    />
  ) : undefined

  return (
    <div className="flex min-w-0 flex-col px-2 pt-1 pb-1" data-sidebar-bots>
      <SidebarSectionLabel
        section="bots"
        count={unreadTotal || bots.length}
        collapsed={collapsed}
        onToggle={toggle}
        icon={<Bot className="text-sidebar-foreground/45" />}
        actions={actions}
      >
        {t('sidebar.bots')}
      </SidebarSectionLabel>
      <SidebarCollapse id={sidebarSectionPanelId('bots')} open={!collapsed}>
        <div className="space-y-0.5">
          {bots.map((bot) => (
            <BotRow
              key={bot.id}
              bot={bot}
              isActive={isOpenBotRow(bot, { folder: activeFolder, sessionId: activeSessionId, roomId: activeRoomId, viewingBotId })}
              opening={openingId === bot.id}
              onOpen={(target) => void open(target)}
            />
          ))}
        </div>
        {rooms.length > 0 && onOpenRoom && (
          <div className="mt-1" aria-label={t('sidebar.rooms')} role="group">
            {rooms.map((room) => <RoomRow key={room.id} room={room} isActive={activeRoomId === room.id} onOpen={onOpenRoom} />)}
          </div>
        )}
      </SidebarCollapse>
    </div>
  )
}
