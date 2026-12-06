import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Forward, Loader2, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { Input } from '@superone/ui/components/ui/input'
import { cn } from '@superone/ui/lib/utils'
import {
  formatForwardedTranscript,
  type BotSummary,
  type ForwardableMessage,
} from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import type { RoomSummary } from '@superone/shared/bot-rooms'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'

export function BotSelectionBar({
  count,
  onForward,
  onCancel,
  className,
}: {
  count: number
  onForward: () => void
  onCancel: () => void
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <div
      data-bot-selection-bar=""
      className={cn(
        'mx-auto flex w-fit max-w-md items-center justify-center gap-4 rounded-full border border-border/80 bg-background/95 px-4 py-1.5 shadow-sm backdrop-blur-sm',
        className,
      )}
    >
      <span className="whitespace-nowrap text-xs font-medium text-foreground">
        {t('bots.forward.selectedCount', { count })}
      </span>
      <div className="h-3.5 w-px bg-border/70" />
      <div className="flex items-center gap-1.5">
        <Button type="button" variant="ghost" size="sm" className="h-7 rounded-full px-2.5 text-xs" onClick={onCancel}>
          <X className="size-3.5" />
          {t('bots.forward.cancel')}
        </Button>
        <Button type="button" size="sm" className="h-7 rounded-full px-3 text-xs" disabled={count === 0} onClick={onForward}>
          <Forward className="size-3.5" />
          {t('bots.forward.forward')}
        </Button>
      </div>
    </div>
  )
}

type ForwardTarget =
  | { kind: 'bot'; id: string; name: string }
  | { kind: 'room'; id: string; name: string }

export function BotForwardDialog({
  open,
  messages,
  api = window.app?.bots,
  bots: providedBots,
  rooms: providedRooms,
  excludeBotId,
  excludeRoomId,
  onOpenChange,
  onForwarded,
}: {
  open: boolean
  messages: readonly ForwardableMessage[]
  api?: BotManagementAPI
  bots?: readonly BotSummary[]
  rooms?: readonly RoomSummary[]
  excludeBotId?: string
  excludeRoomId?: string
  onOpenChange: (open: boolean) => void
  onForwarded: () => void
}) {
  const { t } = useTranslation()
  const [bots, setBots] = useState<readonly BotSummary[]>(providedBots ?? [])
  const [rooms, setRooms] = useState<readonly RoomSummary[]>(providedRooms ?? [])
  const [query, setQuery] = useState('')
  const [note, setNote] = useState('')
  const [selected, setSelected] = useState<ForwardTarget | null>(null)
  const [sending, setSending] = useState(false)

  // What the user typed and picked is cleared when the dialog opens, never when the lists refresh under it.
  // Done during render: opening clears the form, and an open dialog adopts provided lists.
  const [openedFor, setOpenedFor] = useState(open)
  if (openedFor !== open) {
    setOpenedFor(open)
    if (open) {
      setQuery('')
      setNote('')
      setSelected(null)
    }
  }
  const [listsFor, setListsFor] = useState({ open, api, providedBots, providedRooms })
  if (listsFor.open !== open || listsFor.api !== api || listsFor.providedBots !== providedBots || listsFor.providedRooms !== providedRooms) {
    setListsFor({ open, api, providedBots, providedRooms })
    if (open && providedBots) setBots(providedBots)
    if (open && providedRooms) setRooms(providedRooms)
  }

  useEffect(() => {
    if (!open || !api) return
    if (!providedBots) void api.list().then(setBots).catch(() => {})
    if (!providedRooms) void api.rooms().then(setRooms).catch(() => {})
  }, [open, api, providedBots, providedRooms])

  const normalized = query.trim().toLowerCase()
  const filteredBots = useMemo(
    () =>
      bots.filter(
        (bot) =>
          (!excludeBotId || bot.id !== excludeBotId) &&
          (!normalized ||
            bot.name.toLowerCase().includes(normalized) ||
            bot.description.toLowerCase().includes(normalized)),
      ),
    [bots, excludeBotId, normalized],
  )
  const filteredRooms = useMemo(
    () =>
      rooms.filter(
        (room) =>
          !room.needsMembers &&
          (!excludeRoomId || room.id !== excludeRoomId) &&
          (!normalized ||
            room.name.toLowerCase().includes(normalized) ||
            room.members.some((m) => m.name.toLowerCase().includes(normalized))),
      ),
    [rooms, excludeRoomId, normalized],
  )

  const handleSend = async () => {
    if (!selected || !api || sending || messages.length === 0) return
    setSending(true)
    try {
      if (selected.kind === 'room') {
        // A room keeps the note and the forwarded messages apart: only the note is the user speaking.
        await api.postRoomMessage(selected.id, note.trim(), {
          forwarded: messages.map(({ senderName, content, createdAt }) => ({ senderName, content, ...(createdAt ? { createdAt } : {}) })),
        })
      } else {
        if (!api.forwardToBot) throw new Error('Bot forwarding is not available')
        await api.forwardToBot(selected.id, formatForwardedTranscript(messages, note))
      }
      toast.success(t('bots.forward.sent', { target: selected.name }))
      onOpenChange(false)
      onForwarded()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-bot-forward-dialog="">
        <DialogHeader>
          <DialogTitle>{t('bots.forward.title')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('bots.forward.searchPlaceholder')}
              className="pl-8"
            />
          </div>
          <div className="max-h-60 space-y-3 overflow-y-auto pr-1">
            {filteredBots.length > 0 && (
              <div className="space-y-1">
                <p className="px-1 text-[11px] font-medium text-muted-foreground">
                  {t('bots.forward.botsSection')}
                </p>
                {filteredBots.map((bot) => {
                  const active = selected?.kind === 'bot' && selected.id === bot.id
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => setSelected({ kind: 'bot', id: bot.id, name: bot.name })}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-muted',
                        active && 'bg-primary/10 text-foreground ring-1 ring-primary/40',
                      )}
                    >
                      <BotMascotAvatar bot={bot} size="xs" interactive={false} />
                      <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                    </button>
                  )
                })}
              </div>
            )}
            {filteredRooms.length > 0 && (
              <div className="space-y-1">
                <p className="px-1 text-[11px] font-medium text-muted-foreground">
                  {t('bots.forward.roomsSection')}
                </p>
                {filteredRooms.map((room) => {
                  const active = selected?.kind === 'room' && selected.id === room.id
                  return (
                    <button
                      key={room.id}
                      type="button"
                      onClick={() => setSelected({ kind: 'room', id: room.id, name: room.name })}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-muted',
                        active && 'bg-primary/10 text-foreground ring-1 ring-primary/40',
                      )}
                    >
                      <span className="flex shrink-0 -space-x-1.5">
                        {room.members.slice(0, 3).map((member) => (
                          <BotMascotAvatar key={member.botId} bot={member} size="xs" interactive={false} />
                        ))}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">{room.name}</span>
                    </button>
                  )
                })}
              </div>
            )}
            {filteredBots.length === 0 && filteredRooms.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {t('bots.forward.emptyTargets')}
              </p>
            )}
          </div>
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('bots.forward.notePlaceholder')}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('bots.forward.cancel')}
          </Button>
          <Button
            type="button"
            disabled={!selected || sending || messages.length === 0}
            onClick={() => void handleSend()}
          >
            {sending && <Loader2 className="size-3.5 animate-spin" />}
            {t('bots.forward.send')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
