import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MessagesSquare, Plus } from 'lucide-react'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { Button } from '@superone/ui/components/ui/button'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI, BotMessageSearchHit } from '@superone/shared/bot-management'
import type { RoomSummary } from '@superone/shared/bot-rooms'
import { formatCompactAge } from '@superone/shared/relative-time'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { isOpenBotRow } from '@/components/bots/use-active-bot'
import { useAppStore } from '@/stores/app'
import { useGlobalSearchStore } from '@/stores/global-search'
import { BotActionsMenu } from './BotActionsMenu'
import { BotRow } from './BotRow'
import { botViewLocation, useOpenBot } from './use-open-bot'
import { RoomRow } from './BotsSection'
import { SIDEBAR_HEADER_BUTTON_CLASS, SidebarSearchHeader } from './SidebarSearchHeader'

export interface BotSidebarSearchBarProps {
  bots: BotSummary[]
  openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>
  onSwitchSession: (folderPath: string, sessionId: string) => void | Promise<void>
  onOpenRoom?: (roomId: string) => void
  onClearRoom?: () => void
  onSearchClick?: () => void
  location?: string | null
  api?: BotManagementAPI
  className?: string
}

export function BotSidebarSearchBar({
  bots,
  openHome,
  onSwitchSession,
  onOpenRoom,
  onClearRoom,
  onSearchClick,
  location,
  api = window.app?.bots,
  className,
}: BotSidebarSearchBarProps) {
  const { t } = useTranslation()
  const isMac = window.app?.platform === 'darwin'
  const handleSearch = onSearchClick ?? (() => useGlobalSearchStore.getState().openSearch({ scope: 'bots' }))

  return (
    <SidebarSearchHeader
      label={t('globalSearch.triggerLabel')}
      ariaLabel={t('bots.sidebar.searchPlaceholder')}
      shortcutHint={isMac ? '⌘K' : 'Ctrl+K'}
      onSearchClick={handleSearch}
      className={className}
      action={api ? (
        <BotActionsMenu
          bots={bots}
          openHome={openHome}
          onSwitchSession={onSwitchSession}
          onOpenRoom={onOpenRoom}
          onClearRoom={onClearRoom}
          location={location}
          api={api}
          trigger={(
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={t('bots.actions.menuLabel')}
              className={SIDEBAR_HEADER_BUTTON_CLASS}
            >
              <Plus className="size-4" />
            </Button>
          )}
        />
      ) : undefined}
    />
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
  const viewingBotId = useAppStore((s) => s.viewingBotId)
  const [messageHits, setMessageHits] = useState<BotMessageSearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const searchGenRef = useRef(0)

  const trimmedQuery = query.trim()
  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots])

  // A new query clears the hits (nothing to search) or shows searching in the same render.
  const canSearch = Boolean(trimmedQuery && api?.searchMessages)
  const [searchFor, setSearchFor] = useState<{ trimmedQuery: string; api: typeof api } | null>(null)
  if (!searchFor || searchFor.trimmedQuery !== trimmedQuery || searchFor.api !== api) {
    setSearchFor({ trimmedQuery, api })
    if (canSearch) {
      setSearching(true)
    } else {
      setMessageHits([])
      setSearching(false)
    }
  }

  useEffect(() => {
    const gen = ++searchGenRef.current
    if (!trimmedQuery || !api?.searchMessages) return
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
      || (room.lastMessagePreview ?? '').toLowerCase().includes(needle)
    ))
  }, [rooms, trimmedQuery])

  const { open: openBot, openingId } = useOpenBot({ openHome, onSwitchSession, onClearRoom, location: botViewLocation(activeRoomId, activeSessionId) })
  const openRoom = (roomId: string) => onOpenRoom?.(roomId)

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
                  isActive={isOpenBotRow(bot, { folder: activeFolder, sessionId: activeSessionId, roomId: activeRoomId ?? null, viewingBotId })}
                  opening={openingId === bot.id}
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
                    onOpen={openRoom}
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
                    isActive={isOpenBotRow(bot, { folder: activeFolder, sessionId: activeSessionId, roomId: activeRoomId ?? null, viewingBotId })}
                    opening={openingId === bot.id}
                    onOpen={(target) => void openBot(target)}
                  />
                ))}
                {matchedRooms.map((room) => (
                  <RoomRow
                    key={room.id}
                    room={room}
                    isActive={activeRoomId === room.id}
                    onOpen={openRoom}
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
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mx-2 mb-1 shrink-0">
        <BotSidebarSearchBar
          bots={props.bots}
          openHome={props.openHome}
          onSwitchSession={props.onSwitchSession}
          onOpenRoom={props.onOpenRoom}
          onClearRoom={props.onClearRoom}
          location={botViewLocation(props.activeRoomId, props.activeSessionId)}
          api={props.api}
        />
      </div>
      <BotSidebarList {...props} query="" />
    </div>
  )
}
