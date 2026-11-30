import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Loader2, Square } from 'lucide-react'
import { toast } from 'sonner'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import type { BotSummary, ForwardableMessage } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { ROOM_MESSAGE_MAX, type RoomMember } from '@superone/shared/bot-rooms'
import { RoomLogPresenter, RoomMemberChip } from '@superone/chat-view/presenters/RoomLog'
import { tryCopy } from '@/lib/clipboard'
import { BotForwardDialog, BotSelectionBar } from '../bots/BotForwardDialog'
import { SpeakReplyButton } from '../chat/SpeakReplyButton'
import { BotStickerReactions } from '../chat/chat-content/BotStickerReactions'
import { useBotSelectionStore } from '../chat/chat-content/bot-selection-store'
import { useChatDensityScale } from '../chat/chat-content/use-chat-density-scale'
import { useBots } from '../sidebar/use-bots'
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
  renderMarkdown?: (text: string) => React.ReactNode
}

export function RoomView({ roomId, api = window.app.bots, bots: providedBots, renderMarkdown }: RoomViewProps) {
  const { t } = useTranslation()
  const { messages, summary } = useRoom(roomId, api)
  const loadedBots = useBots(providedBots === undefined, api)
  const bots = providedBots ?? loadedBots
  const [draft, setDraft] = useState('')
  const [caret, setCaret] = useState(0)
  const [sending, setSending] = useState(false)
  const [highlight, setHighlight] = useState(0)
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
  const containerRef = useRef<HTMLDivElement>(null)
  const densityStyle = useChatDensityScale(containerRef)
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

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`
  }, [draft])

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
    <div ref={containerRef} className="@container flex h-full min-w-0 flex-col" style={densityStyle} data-room-view={roomId}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-4 py-4">
          {messages === null
            ? <div className="flex justify-center py-12 text-muted-foreground"><Loader2 className="size-5 animate-spin" /></div>
            : (
              <RoomLogPresenter
                messages={messages}
                members={members}
                replyingBotId={summary?.replyingBotId}
                waitingForUser={summary?.waitingForUser}
                renderMarkdown={renderMarkdown}
                renderReactions={(message) => (
                  <BotStickerReactions
                    botId={message.sender.kind === 'bot' ? message.sender.botId : (members[0]?.botId ?? roomId)}
                    sessionId={`room:${roomId}`}
                    messageId={message.id}
                    messageExcerpt={message.content}
                    canUserReact={message.sender.kind !== 'user'}
                    disabled={selectionMode}
                    placement={message.sender.kind === 'user' ? 'top-right' : 'bottom-right'}
                  />
                )}
                renderSpeakButton={(message) => <SpeakReplyButton messageId={message.id} text={message.content} />}
                onCopy={tryCopy}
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
      <div className="shrink-0 px-3 pb-2 pt-1">
        <div className="mx-auto w-full max-w-4xl">
          {selectionMode ? (
            <BotSelectionBar
              count={selectedIds.length}
              onForward={() => setForwardOpen(true)}
              onCancel={clearSelection}
            />
          ) : (
            <div className="relative rounded-xl border border-border px-3 py-2" data-room-composer="">
              {suggestions.length > 0 && (
                <ul role="listbox" aria-label={t('rooms.members')} className="absolute bottom-full left-0 z-10 mb-1 min-w-52 overflow-hidden rounded-xl border border-border bg-popover p-1">
                  {suggestions.map((member, index) => (
                    <li key={member.botId} role="none">
                      <button
                        type="button"
                        role="option"
                        aria-selected={index === highlight}
                        onMouseDown={(e) => { e.preventDefault(); pick(member) }}
                        className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-muted', index === highlight && 'bg-muted')}
                      >
                        <RoomMemberChip member={member} />
                        <span className="text-xs text-muted-foreground">@{member.slug}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <textarea
                ref={inputRef}
                aria-label={t('rooms.composerPlaceholder')}
                placeholder={t('rooms.composerPlaceholder')}
                value={draft}
                maxLength={ROOM_MESSAGE_MAX}
                rows={1}
                onChange={(e) => { setDraft(e.target.value); setCaret(e.target.selectionStart); setHighlight(0) }}
                onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
                onKeyDown={onKeyDown}
                className="min-h-9 max-h-30 w-full resize-none overflow-y-auto bg-transparent text-sm leading-6 text-foreground placeholder:text-muted-foreground/70 outline-none"
              />
              <div className="mt-1.5 flex items-center justify-end gap-1.5">
                {summary?.replyingBotId ? (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    aria-label={t('rooms.stop')}
                    tooltip={t('rooms.stop')}
                    className="size-7 rounded-full border border-border"
                    onClick={() => void api.stopRoom(roomId)}
                  >
                    <Square className="size-3" />
                  </IconButton>
                ) : (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    aria-label={t('rooms.send')}
                    tooltip={t('rooms.send')}
                    disabled={!draft.trim() || sending}
                    className="size-7 rounded-full border border-foreground bg-foreground text-background hover:bg-foreground/90 hover:text-background disabled:border-border disabled:bg-transparent disabled:text-muted-foreground disabled:opacity-30"
                    onClick={() => void send()}
                  >
                    {sending ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowUp className="size-3.5" />}
                  </IconButton>
                )}
              </div>
            </div>
          )}
        </div>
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
    </div>
  )
}
