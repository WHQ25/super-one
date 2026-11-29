import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, MessagesSquare, Plus, Search, Upload, X } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { cn } from '@superone/ui/lib/utils'
import type { BotSummary } from '@superone/shared/bot'
import type { BotImportPreview, BotManagementAPI, BotMessageSearchHit } from '@superone/shared/bot-management'
import type { RoomSummary } from '@superone/shared/bot-rooms'
import { formatCompactAge } from '@superone/shared/relative-time'
import { BotImportDialog } from '../bots/BotImportDialog'
import { RoomEditorDialog, type RoomDraft } from '../rooms/RoomDialogs'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { BotRow } from './BotRow'
import { RoomRow } from './BotsSection'

export interface BotSidebarSearchBarProps {
  query: string
  onQueryChange: (next: string) => void
  bots: BotSummary[]
  openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>
  onSwitchSession: (folderPath: string, sessionId: string) => void | Promise<void>
  onOpenRoom?: (roomId: string) => void
  onClearRoom?: () => void
  api?: BotManagementAPI
  className?: string
}

export function BotSidebarSearchBar({
  query,
  onQueryChange,
  bots,
  openHome,
  onSwitchSession,
  onOpenRoom,
  onClearRoom,
  api = window.app?.bots,
  className,
}: BotSidebarSearchBarProps) {
  const { t } = useTranslation()
  const [creatingRoom, setCreatingRoom] = useState<RoomDraft | null>(null)
  const [importing, setImporting] = useState<BotImportPreview | null>(null)
  const main = useMemo(() => bots.find((bot) => bot.isMain) ?? null, [bots])

  const openBot = async (bot: BotSummary) => {
    try {
      onClearRoom?.()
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

  return (
    <>
      <div className={cn('mb-1 flex items-center gap-1.5', className)}>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-sidebar-foreground/45" />
          <input
            type="text"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault()
                onQueryChange('')
              }
            }}
            placeholder={t('bots.sidebar.searchPlaceholder')}
            aria-label={t('bots.sidebar.searchPlaceholder')}
            className="h-8 w-full rounded-md border border-sidebar-border bg-sidebar pl-8 pr-7 text-xs text-sidebar-foreground placeholder:text-sidebar-foreground/45 outline-none transition-colors focus:border-sidebar-foreground/25"
          />
          {query && (
            <button
              type="button"
              aria-label={t('bots.sidebar.clearSearch')}
              onClick={() => onQueryChange('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-sidebar-foreground/45 hover:bg-sidebar-hover hover:text-sidebar-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        {api && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('bots.actions.menuLabel')}
                className="flex size-8 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-sidebar text-sidebar-foreground/75 transition-colors hover:border-sidebar-foreground/25 hover:bg-sidebar-hover hover:text-sidebar-foreground"
              >
                <Plus className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {main && (
                <DropdownMenuItem onSelect={() => void openBot(main)}>
                  <Bot className="size-4" />
                  {t('bots.actions.askMain', { name: main.name })}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setCreatingRoom({ name: '', botIds: [] })}>
                <MessagesSquare className="size-4" />
                {t('bots.actions.newRoom')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void startImport()}>
                <Upload className="size-4" />
                {t('bots.actions.importBot')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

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
              await openBot(created)
            } catch (err) {
              toast.error(err instanceof Error ? err.message : String(err))
            }
          }}
        />
      )}
    </>
  )
}

export interface BotSidebarListProps {
  query: string
  bots: BotSummary[]
  activeFolder: string | null
  activeSessionId: string | null
  openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>
  onSwitchSession: (folderPath: string, sessionId: string) => void | Promise<void>
  rooms?: RoomSummary[]
  activeRoomId?: string | null
  onOpenRoom?: (roomId: string) => void
  onClearRoom?: () => void
  api?: BotManagementAPI
}

const SEARCH_DEBOUNCE_MS = 160

export function BotSidebarList({
  query,
  bots,
  activeFolder,
  activeSessionId,
  openHome,
  onSwitchSession,
  rooms = [],
  activeRoomId = null,
  onOpenRoom,
  onClearRoom,
  api = window.app?.bots,
}: BotSidebarListProps) {
  const { t, i18n } = useTranslation()
  const [messageHits, setMessageHits] = useState<BotMessageSearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const searchGenRef = useRef(0)

  const trimmedQuery = query.trim()
  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots])

  useEffect(() => {
    const gen = ++searchGenRef.current
    if (!trimmedQuery || !api?.searchMessages) {
      setMessageHits([])
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = setTimeout(() => {
      void api.searchMessages!(trimmedQuery, 20)
        .then((hits) => {
          if (gen !== searchGenRef.current) return
          setMessageHits(hits)
          setSearching(false)
        })
        .catch(() => {
          if (gen !== searchGenRef.current) return
          setMessageHits([])
          setSearching(false)
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [trimmedQuery, api])

  const matchedBots = useMemo(() => {
    if (!trimmedQuery) return bots
    const needle = trimmedQuery.toLowerCase()
    return bots.filter((bot) => (
      bot.name.toLowerCase().includes(needle)
      || bot.slug.toLowerCase().includes(needle)
      || bot.description.toLowerCase().includes(needle)
      || (bot.lastReplyPreview ?? '').toLowerCase().includes(needle)
    ))
  }, [bots, trimmedQuery])

  const matchedRooms = useMemo(() => {
    if (!trimmedQuery) return rooms
    const needle = trimmedQuery.toLowerCase()
    return rooms.filter((room) => (
      room.name.toLowerCase().includes(needle)
      || room.members.some((member) => member.name.toLowerCase().includes(needle))
    ))
  }, [rooms, trimmedQuery])

  const openBot = async (bot: BotSummary) => {
    setOpening(bot.id)
    try {
      onClearRoom?.()
      const home = await openHome(bot.id)
      await onSwitchSession(home.projectPath, home.sessionId)
    } catch (err) {
      toast.error(t('bots.row.openFailed', { error: err instanceof Error ? err.message : String(err) }))
    } finally {
      setOpening(null)
    }
  }

  const openHit = async (hit: BotMessageSearchHit) => {
    if (hit.kind === 'room' && hit.roomId) {
      onOpenRoom?.(hit.roomId)
      return
    }
    if (hit.kind === 'bot' && hit.projectPath && hit.sessionId) {
      onClearRoom?.()
      await onSwitchSession(hit.projectPath, hit.sessionId)
    }
  }

  const hasContactMatches = matchedBots.length > 0 || matchedRooms.length > 0

  return (
    <ScrollArea type="scroll" edgeFade className="sidebar-scroll min-h-0 flex-1" data-bot-sidebar>
      <div className="flex w-0 min-w-full flex-col p-2 [&>*]:min-w-0">
        {!trimmedQuery ? (
          <>
            <div className="space-y-0.5">
              {bots.map((bot) => (
                <BotRow
                  key={bot.id}
                  bot={bot}
                  isActive={!activeRoomId && activeFolder === bot.homePath && Boolean(activeSessionId)}
                  opening={opening === bot.id}
                  onOpen={(target) => void openBot(target)}
                />
              ))}
            </div>
            {rooms.length > 0 && (
              <div className="mt-3 space-y-0.5">
                <div className="px-2 py-1 text-xs font-medium text-sidebar-foreground/50">
                  {t('bots.sidebar.roomsSection')}
                </div>
                {rooms.map((room) => (
                  <RoomRow
                    key={room.id}
                    room={room}
                    isActive={activeRoomId === room.id}
                    onOpen={(roomId) => onOpenRoom?.(roomId)}
                  />
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="space-y-3">
            {hasContactMatches && (
              <div className="space-y-0.5">
                <div className="px-2 py-1 text-xs font-medium text-sidebar-foreground/50">
                  {t('bots.sidebar.searchContacts')}
                </div>
                {matchedBots.map((bot) => (
                  <BotRow
                    key={bot.id}
                    bot={bot}
                    isActive={!activeRoomId && activeFolder === bot.homePath && Boolean(activeSessionId)}
                    opening={opening === bot.id}
                    onOpen={(target) => void openBot(target)}
                  />
                ))}
                {matchedRooms.map((room) => (
                  <RoomRow
                    key={room.id}
                    room={room}
                    isActive={activeRoomId === room.id}
                    onOpen={(roomId) => onOpenRoom?.(roomId)}
                  />
                ))}
              </div>
            )}

            {(messageHits.length > 0 || searching) && (
              <div className="space-y-0.5">
                <div className="px-2 py-1 text-xs font-medium text-sidebar-foreground/50">
                  {t('bots.sidebar.searchMessages')}
                </div>
                {searching && messageHits.length === 0 ? (
                  <p className="px-2 py-1.5 text-xs text-sidebar-foreground/50">{t('common.loading')}</p>
                ) : (
                  messageHits.map((hit, idx) => {
                    const bot = hit.botId ? botsById.get(hit.botId) : undefined
                    const title = hit.kind === 'room' ? (hit.roomName ?? '') : (hit.botName ?? bot?.name ?? '')
                    const age = formatCompactAge(hit.createdAt, { locale: i18n.language })
                    return (
                      <button
                        key={`${hit.kind}-${hit.sessionId ?? hit.roomId}-${idx}`}
                        type="button"
                        onClick={() => void openHit(hit)}
                        className="flex w-full min-w-0 items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-sidebar-hover"
                      >
                        {hit.kind === 'room' ? (
                          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-sidebar-accent/70 text-sidebar-foreground/70">
                            <MessagesSquare className="size-3.5" />
                          </span>
                        ) : (
                          <BotMascotAvatar bot={{ name: title, avatar: bot?.avatar, isMain: bot?.isMain }} size="md" state={bot?.state} className="mt-0.5 size-7 rounded-md" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-sidebar-foreground">{title}</span>
                            {age && <span className="shrink-0 text-[10px] text-sidebar-foreground/45">{age}</span>}
                          </span>
                          <span className="mt-0.5 block line-clamp-2 text-[11px] leading-4 text-sidebar-foreground/65">
                            {hit.snippet}
                          </span>
                        </span>
                      </button>
                    )
                  })
                )}
              </div>
            )}

            {!searching && !hasContactMatches && messageHits.length === 0 && (
              <div className="px-2 py-6 text-center text-xs text-sidebar-foreground/50">
                {t('bots.sidebar.searchEmpty')}
              </div>
            )}
          </div>
        )}
      </div>
    </ScrollArea>
  )
}

export type BotSidebarViewProps = Omit<BotSidebarListProps, 'query'>

export function BotSidebarView(props: BotSidebarViewProps) {
  const [query, setQuery] = useState('')
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mx-2 mb-1 shrink-0">
        <BotSidebarSearchBar
          query={query}
          onQueryChange={setQuery}
          bots={props.bots}
          openHome={props.openHome}
          onSwitchSession={props.onSwitchSession}
          onOpenRoom={props.onOpenRoom}
          onClearRoom={props.onClearRoom}
          api={props.api}
        />
      </div>
      <BotSidebarList {...props} query={query} />
    </div>
  )
}
