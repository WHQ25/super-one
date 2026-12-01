import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Pencil, Settings, Trash2, Users } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import { cn } from '@superone/ui/lib/utils'
import { botIsOffline, type BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { BotOfflineBadge } from '@superone/chat-view/presenters/BotChatTranscript'
import { useBots } from '../sidebar/use-bots'
import { RoomDeleteDialog, RoomEditorDialog, type RoomDraft } from './RoomDialogs'
import { useRoom } from './use-rooms'

export interface RoomHomePanelProps {
  roomId: string
  api?: BotManagementAPI
  bots?: BotSummary[]
  onOpenBot?: (botId: string) => void | Promise<void>
  onDeleted?: () => void
  onTitleChange?: (name: string) => void
}

function RoomHomeSection({
  icon,
  title,
  dataAttr,
  defaultOpen = true,
  children,
}: {
  icon: ReactNode
  title: string
  dataAttr: Record<string, string | boolean>
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="space-y-1.5" {...dataAttr}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground/80 transition-transform', !open && '-rotate-90')} />
      </button>
      {open && children}
    </section>
  )
}

export function RoomHomePanel({
  roomId,
  api = window.app.bots,
  bots: providedBots,
  onOpenBot,
  onDeleted,
  onTitleChange,
}: RoomHomePanelProps) {
  const { t } = useTranslation()
  const { messages, summary } = useRoom(roomId, api)
  const loadedBots = useBots(providedBots === undefined, api)
  const bots = providedBots ?? loadedBots
  const [editingRoom, setEditingRoom] = useState<RoomDraft | null>(null)
  const [deletingRoom, setDeletingRoom] = useState(false)

  useEffect(() => {
    if (summary?.name) onTitleChange?.(summary.name)
  }, [summary?.name, onTitleChange])

  return (
    <div className="@container h-full overflow-y-auto" data-room-home={roomId}>
      <div className="mx-auto max-w-2xl space-y-5 p-4">
        {messages === null && !summary ? (
          <div className="space-y-3" aria-label={t('common.loading')}>
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : !summary ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center text-sm text-muted-foreground">
            <Users className="size-8" />
            <p>{t('rooms.home.notFound')}</p>
          </div>
        ) : (
          <>
            <header className="flex items-center gap-3 rounded-xl border border-border/60 bg-muted/20 p-3.5">
              <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground">
                <Users className="size-5" />
              </div>
              <div className="min-w-0 flex-1 space-y-0.5">
                <h2 className="break-words text-base font-semibold leading-tight text-foreground">{summary.name}</h2>
                <p className="text-xs text-muted-foreground">
                  {t('rooms.home.memberCount', { count: summary.members.length })}
                </p>
              </div>
            </header>

            <RoomHomeSection
              icon={<Users className="size-3.5 shrink-0" />}
              title={`${t('rooms.members')} (${summary.members.length})`}
              dataAttr={{ 'data-room-home-members': '' }}
            >
              <ul className="space-y-0.5">
                {summary.members.map((member) => {
                  const live = bots.find((bot) => bot.id === member.botId)
                  const offline = Boolean(live && botIsOffline(live))
                  return (
                  <li key={member.botId}>
                    <button
                      type="button"
                      onClick={() => void onOpenBot?.(member.botId)}
                      className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
                    >
                      <BotMascotAvatar bot={member} state={offline ? 'paused' : undefined} size="sm" interactive={false} />
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span className="min-w-0 truncate text-sm font-medium text-foreground">{member.name}</span>
                        {offline && <BotOfflineBadge label={t('rooms.offline')} />}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">@{member.slug}</span>
                    </button>
                  </li>
                  )
                })}
              </ul>
            </RoomHomeSection>

            <RoomHomeSection
              icon={<Settings className="size-3.5 shrink-0" />}
              title={t('rooms.home.manageTitle')}
              dataAttr={{ 'data-room-home-settings': '' }}
            >
              <div className="flex flex-wrap gap-2 px-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditingRoom({
                    id: summary.id,
                    name: summary.name,
                    botIds: summary.members.map((member) => member.botId),
                    turnLimit: summary.turnLimit ?? null,
                  })}
                >
                  <Pencil className="size-3.5" />
                  {t('rooms.edit')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setDeletingRoom(true)}
                >
                  <Trash2 className="size-3.5" />
                  {t('rooms.delete')}
                </Button>
              </div>
            </RoomHomeSection>
          </>
        )}
      </div>
      <RoomEditorDialog
        draft={editingRoom}
        bots={bots}
        api={api}
        onClose={() => setEditingRoom(null)}
      />
      <RoomDeleteDialog
        room={deletingRoom && summary ? summary : null}
        api={api}
        onClose={() => setDeletingRoom(false)}
        onDeleted={onDeleted}
      />
    </div>
  )
}
