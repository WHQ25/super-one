import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, MessageSquare, MessagesSquare, Plus, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import type { BotSummary } from '@superone/shared/bot'
import type { BotImportPreview, BotManagementAPI } from '@superone/shared/bot-management'
import type { RoomSummary } from '@superone/shared/bot-rooms'
import { cn } from '@superone/ui/lib/utils'
import { BotImportDialog } from '../bots/BotImportDialog'
import { RoomEditorDialog, type RoomDraft } from '../rooms/RoomDialogs'
import { SidebarCollapse } from './SidebarCollapse'
import { SidebarSectionLabel } from './SidebarSectionLabel'
import { sidebarSectionPanelId, useSidebarSectionCollapsed } from './sidebar-section-collapse'
import { BotRow, RoomGroupAvatar, UnreadCountBadge, WorkingCornerBadge } from './BotRow'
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
        {room.replyingBotId && <WorkingCornerBadge label={t('rooms.active')} />}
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
  const [collapsed, toggle] = useSidebarSectionCollapsed('bots')
  const [creatingRoom, setCreatingRoom] = useState<RoomDraft | null>(null)
  const [importing, setImporting] = useState<BotImportPreview | null>(null)
  if (bots.length === 0) return null
  const unreadTotal = bots.reduce((sum, bot) => sum + bot.unread, 0)
  const main = bots.find((bot) => bot.isMain) ?? null

  const open = async (bot: BotSummary) => {
    try {
      const home = await openHome(bot.id)
      await onSwitchSession(home.projectPath, home.sessionId)
    } catch (err) {
      toast.error(t('bots.row.openFailed', { error: err instanceof Error ? err.message : String(err) }))
    }
  }

  const startImport = async () => {
    if (!api) return
    try {
      const preview = await api.importPreview()
      if (preview) setImporting(preview)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const actions = api ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton size="xs" variant="nested" aria-label={t('bots.actions.menuLabel')}>
          <Plus />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => setCreatingRoom({ name: '', botIds: [] })}>
          <MessagesSquare className="size-4" />
          {t('bots.actions.newRoom')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void startImport()}>
          <Upload className="size-4" />
          {t('bots.actions.importBot')}
        </DropdownMenuItem>
        {main && (
          <DropdownMenuItem onSelect={() => void open(main)}>
            <MessageSquare className="size-4" />
            {t('bots.actions.askMain', { name: main.name })}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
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
              isActive={activeFolder === bot.homePath && Boolean(activeSessionId)}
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
      {api && (
        <RoomEditorDialog
          draft={creatingRoom}
          bots={bots}
          api={api}
          onClose={() => setCreatingRoom(null)}
          onSaved={(room) => onOpenRoom?.(room.id)}
        />
      )}
      {api && importing && (
        <BotImportDialog
          preview={importing}
          onCancel={() => { void api.importCancel(importing.token); setImporting(null) }}
          onImport={async (spec) => {
            try {
              const created = await api.importBot({ token: importing.token, spec })
              setImporting(null)
              toast.success(t('settings.bots.import.done', { name: created.name }))
              await open(created)
            } catch (err) {
              toast.error(err instanceof Error ? err.message : String(err))
            }
          }}
        />
      )}
    </div>
  )
}
