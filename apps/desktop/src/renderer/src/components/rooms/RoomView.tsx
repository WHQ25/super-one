import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, MoreHorizontal, Pencil, Send, Square, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import type { BotSummary, ForwardableMessage } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { ROOM_MESSAGE_MAX, type RoomMember } from '@superone/shared/bot-rooms'
import { RoomLogPresenter, RoomMemberChip } from '@superone/chat-view/presenters/RoomLog'
import { BotForwardDialog, BotSelectionBar } from '../bots/BotForwardDialog'
import { BotStickerReactions } from '../chat/chat-content/BotStickerReactions'
import { useBotSelectionStore } from '../chat/chat-content/bot-selection-store'
import { useBots } from '../sidebar/use-bots'
import { RoomDeleteDialog, RoomEditorDialog, type RoomDraft } from './RoomDialogs'
import { useRoom } from './use-rooms'

function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const match = /(^|\s)@([\w-]*)$/.exec(before)
  return match ? { start: caret - match[2]!.length - 1, query: match[2]!.toLowerCase() } : null
}

export interface RoomViewProps {
  roomId: string
  api?: BotManagementAPI
  bots?: BotSummary[]
  onClose?: () => void
  renderMarkdown?: (text: string) => React.ReactNode
}

export function RoomView({ roomId, api = window.app.bots, bots: providedBots, onClose, renderMarkdown }: RoomViewProps) {
  const { t } = useTranslation()
  const { messages, summary } = useRoom(roomId, api)
  const loadedBots = useBots(providedBots === undefined, api)
  const bots = providedBots ?? loadedBots
  const [draft, setDraft] = useState('')
  const [caret, setCaret] = useState(0)
  const [sending, setSending] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [editingRoom, setEditingRoom] = useState<RoomDraft | null>(null)
  const [deletingRoom, setDeletingRoom] = useState<boolean>(false)
  const [forwardOpen, setForwardOpen] = useState(false)
  const selectionScope = `room:${roomId}`
  const activeScopeId = useBotSelectionStore((s) => s.activeScopeId)
  const selectedIds = useBotSelectionStore((s) => s.selectedIds)
  const singleForward = useBotSelectionStore((s) => s.singleForward)
  const startSelection = useBotSelectionStore((s) => s.startSelection)
  const toggleSelection = useBotSelectionStore((s) => s.toggleSelection)
  const clearSelection = useBotSelectionStore((s) => s.clearSelection)
  const openSingleForward = useBotSelectionStore((s) => s.openSingleForward)
  const closeSingleForward = useBotSelectionStore((s) => s.closeSingleForward)
  const selectionMode = activeScopeId === selectionScope
  const isSingleForwardOpen = singleForward?.scopeId === selectionScope
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const members = useMemo(() => summary?.members ?? [], [summary])
  const forwardableMessages = useMemo<ForwardableMessage[]>(() => {
    if (!messages) return []
    const activeIds = isSingleForwardOpen && singleForward
      ? new Set([singleForward.messageId])
      : forwardOpen && selectionMode
        ? selectedSet
        : null
    if (!activeIds) return []
    return messages
      .filter((message) => activeIds.has(message.id))
      .map((message) => {
        const sender = message.sender
        const senderName =
          sender.kind === 'user'
            ? t('bots.forward.you')
            : (members.find((m) => m.botId === sender.botId)?.name ?? t('rooms.formerMember'))
        return {
          id: message.id,
          senderName,
          content: message.content,
          createdAt: message.createdAt,
        }
      })
  }, [forwardOpen, selectionMode, isSingleForwardOpen, singleForward, messages, selectedSet, members, t])

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' })
    if (messages && summary?.unread) void api.markRoomRead(roomId)
  }, [messages, summary?.unread, api, roomId])

  const mention = mentionQuery(draft, caret)
  const suggestions = mention ? members.filter((member) => member.slug.startsWith(mention.query) || member.name.toLowerCase().startsWith(mention.query)) : []

  const pick = (member: RoomMember) => {
    if (!mention) return
    const next = `${draft.slice(0, mention.start)}@${member.slug} ${draft.slice(caret)}`
    setDraft(next)
    const position = mention.start + member.slug.length + 2
    requestAnimationFrame(() => { inputRef.current?.setSelectionRange(position, position); setCaret(position) })
  }

  const send = async () => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    try {
      await api.postRoomMessage(roomId, text)
      setDraft('')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlight((index) => (index + (e.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        pick(suggestions[Math.min(highlight, suggestions.length - 1)]!)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }

  return (
    <div className="flex h-full min-w-0 flex-col bg-card" data-room-view={roomId}>
      <header className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{summary?.name ?? t('common.loading')}</h2>
          <div className="mt-0.5 flex min-w-0 flex-wrap gap-x-2 gap-y-0.5">
            {members.map((member) => <RoomMemberChip key={member.botId} member={member} className="font-normal text-muted-foreground" />)}
          </div>
        </div>
        {summary && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton tooltip={t('rooms.actions')} aria-label={t('rooms.actions')}>
                <MoreHorizontal className="size-4" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setEditingRoom({ id: summary.id, name: summary.name, botIds: summary.members.map((member) => member.botId) })}>
                <Pencil className="size-4" />
                {t('rooms.edit')}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => setDeletingRoom(true)}>
                <Trash2 className="size-4" />
                {t('rooms.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {onClose && <IconButton tooltip={t('rooms.close')} aria-label={t('rooms.close')} onClick={onClose}><X className="size-4" /></IconButton>}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 py-4">
          {messages === null
            ? <div className="flex justify-center py-12 text-muted-foreground"><Loader2 className="size-5 animate-spin" /></div>
            : (
              <RoomLogPresenter
                messages={messages}
                members={members}
                replyingBotId={summary?.replyingBotId}
                waitingForUser={summary?.waitingForUser}
                renderBody={renderMarkdown ? (message) => renderMarkdown(message.content) : undefined}
                renderReactions={(message) => (
                  <BotStickerReactions
                    botId={message.sender.kind === 'bot' ? message.sender.botId : (members[0]?.botId ?? roomId)}
                    sessionId={`room:${roomId}`}
                    messageId={message.id}
                    messageExcerpt={message.content}
                    canUserReact={message.sender.kind !== 'user'}
                    disabled={selectionMode}
                  />
                )}
                selectionMode={selectionMode}
                selectedIds={selectedSet}
                onToggleSelect={(id) => toggleSelection(selectionScope, id)}
                onStartSelect={(id) => startSelection(selectionScope, id)}
                onSingleForward={(id) => openSingleForward(selectionScope, id)}
              />
            )}
          <div ref={endRef} />
        </div>
      </div>
      <div className="relative shrink-0 border-t border-border px-4 py-3">
        {selectionMode ? (
          <BotSelectionBar
            count={selectedIds.length}
            onForward={() => setForwardOpen(true)}
            onCancel={clearSelection}
          />
        ) : (
          <>
            {suggestions.length > 0 && (
              <ul role="listbox" aria-label={t('rooms.members')} className="absolute bottom-full left-4 mb-1 min-w-48 overflow-hidden rounded-md border border-border bg-popover py-1 shadow-md">
                {suggestions.map((member, index) => (
                  <li key={member.botId} role="option" aria-selected={index === highlight}>
                    <button
                      type="button"
                      onMouseDown={(e) => { e.preventDefault(); pick(member) }}
                      className={cn('flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm hover:bg-muted', index === highlight && 'bg-muted')}
                    >
                      <RoomMemberChip member={member} />
                      <span className="text-xs text-muted-foreground">@{member.slug}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-2xl border border-border/80 bg-background/90 p-2 shadow-xs focus-within:border-ring">
              <textarea
                ref={inputRef}
                aria-label={t('rooms.composerPlaceholder')}
                placeholder={t('rooms.composerPlaceholder')}
                value={draft}
                maxLength={ROOM_MESSAGE_MAX}
                rows={2}
                onChange={(e) => { setDraft(e.target.value); setCaret(e.target.selectionStart); setHighlight(0) }}
                onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
                onKeyDown={onKeyDown}
                className="min-h-10 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm placeholder:text-muted-foreground/70 focus:outline-none"
              />
              {summary?.replyingBotId
                ? <Button variant="outline" size="sm" className="rounded-xl" onClick={() => void api.stopRoom(roomId)}><Square className="size-3.5" />{t('rooms.stop')}</Button>
                : <Button size="sm" className="rounded-xl" disabled={!draft.trim() || sending} onClick={() => void send()}>{sending ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}{t('rooms.send')}</Button>}
            </div>
          </>
        )}
      </div>
      <BotForwardDialog
        open={forwardOpen || isSingleForwardOpen}
        messages={forwardableMessages}
        api={api}
        bots={bots}
        excludeRoomId={roomId}
        onOpenChange={(open) => {
          if (!open) {
            setForwardOpen(false)
            closeSingleForward()
          }
        }}
        onForwarded={() => {
          clearSelection()
          closeSingleForward()
        }}
      />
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
        onDeleted={onClose}
      />
    </div>
  )
}
