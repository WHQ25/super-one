import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion } from 'motion/react'
import { Plus, Smile, X } from 'lucide-react'
import {
  DEFAULT_BOT_REACTION_EMOJIS,
  type BotMessageReaction,
} from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'
import { BotEmojiPicker } from './BotEmojiPicker'
import { useBotMessageReactions, useBotReactionsStore } from './bot-reactions-store'

const STICKER_SHADOW =
  'drop-shadow(1px 0 0 #fff) drop-shadow(-1px 0 0 #fff) drop-shadow(0 1px 0 #fff) drop-shadow(0 -1px 0 #fff) drop-shadow(0 1.5px 3px rgba(0,0,0,0.28))'

const RING_SLOTS: ReadonlyArray<{ x: number; y: number; rotate: number }> = [
  { x: -36, y: 28, rotate: -10 },
  { x: -45, y: -10, rotate: -6 },
  { x: -20, y: -42, rotate: -3 },
  { x: 20, y: -42, rotate: 3 },
  { x: 45, y: -10, rotate: 6 },
  { x: 36, y: 28, rotate: 10 },
]

const MORE_SLOT = { x: 0, y: 44 }

/** After a pick, ignore hover-open briefly so the ring doesn't reopen under the cursor. Event-time only. */
function hoverSuppressDeadline(): number {
  return Date.now() + 450
}

function isUserReaction(reaction: BotMessageReaction): boolean {
  return (reaction.reactorKind ?? 'user') === 'user' && (reaction.reactorId ?? 'user') === 'user'
}

export const BotStickerReactions = memo(function BotStickerReactions({
  botId,
  sessionId,
  messageId,
  legacyMessageId,
  messageExcerpt,
  reactions: providedReactions,
  quickEmojis = DEFAULT_BOT_REACTION_EMOJIS,
  canUserReact = true,
  disabled = false,
  placement = 'top-right',
  className,
}: {
  botId: string
  sessionId: string
  messageId: string
  legacyMessageId?: string
  messageExcerpt?: string
  reactions?: readonly BotMessageReaction[]
  quickEmojis?: readonly string[]
  canUserReact?: boolean
  disabled?: boolean
  placement?: 'top-right' | 'bottom-right'
  className?: string
}) {
  const { t } = useTranslation()
  const subscribedReactions = useBotMessageReactions(
    disabled || providedReactions !== undefined ? null : sessionId,
    messageId,
    legacyMessageId,
  )
  const reactions = providedReactions ?? subscribedReactions
  const toggleReaction = useBotReactionsStore((s) => s.toggleReaction)

  const [pickerOpen, setPickerOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [engaged, setEngaged] = useState(false)
  const [hoveredSlot, setHoveredSlot] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [flyingOrigin, setFlyingOrigin] = useState<{ x: number; y: number; emoji: string } | null>(null)
  const suppressUntilRef = useRef(0)

  useEffect(() => {
    if (!moreOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setMoreOpen(false)
        setPickerOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false)
        setPickerOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [moreOpen])

  const userReaction = useMemo(() => reactions.find(isUserReaction) ?? null, [reactions])

  const groupedBotStickers = useMemo(() => {
    const groups = new Map<string, { emoji: string; actors: string[]; count: number; includesUser: boolean }>()
    for (const r of reactions) {
      const actor = isUserReaction(r) ? t('bots.chat.reactedYou') : (r.reactorName || 'Bot')
      const current = groups.get(r.emoji)
      if (current) {
        current.count += 1
        current.actors.push(actor)
        if (isUserReaction(r)) current.includesUser = true
      } else {
        groups.set(r.emoji, {
          emoji: r.emoji,
          actors: [actor],
          count: 1,
          includesUser: isUserReaction(r),
        })
      }
    }
    return Array.from(groups.values())
  }, [reactions, t])

  const userStickerGroup = userReaction
    ? groupedBotStickers.find((g) => g.emoji === userReaction.emoji) ?? null
    : null
  const otherStickerGroups = groupedBotStickers.filter(
    (g) => !userReaction || g.emoji !== userReaction.emoji,
  )

  if (disabled) return null

  const slotLabel = (slot: string | null): string => {
    if (slot === 'more') return t('bots.chat.moreEmojis')
    switch (slot) {
      case '👍': return t('bots.chat.reactionLabels.good')
      case '❤️': return t('bots.chat.reactionLabels.great')
      case '🎉': return t('bots.chat.reactionLabels.perfect')
      case '😕': return t('bots.chat.reactionLabels.off')
      case '👎': return t('bots.chat.reactionLabels.unsatisfied')
      case '❌': return t('bots.chat.reactionLabels.wrong')
      default: return slot ?? t('bots.chat.reactionHint')
    }
  }

  const handleSelectReaction = (emoji: string, origin?: { x: number; y: number }) => {
    suppressUntilRef.current = hoverSuppressDeadline()
    setHoveredSlot(null)
    setPickerOpen(false)
    setMoreOpen(false)
    if (userReaction?.emoji === emoji) return
    setFlyingOrigin(origin ? { x: origin.x, y: origin.y, emoji } : null)
    const run = async () => {
      if (userReaction && userReaction.messageId !== messageId) {
        await toggleReaction({
          botId,
          sessionId,
          messageId: userReaction.messageId,
          emoji: userReaction.emoji,
          mode: 'toggle',
        })
      }
      await toggleReaction({
        botId,
        sessionId,
        messageId,
        emoji,
        messageExcerpt: messageExcerpt || undefined,
        mode: 'set',
      })
    }
    void run()
  }

  const handleClearReaction = () => {
    if (!userReaction) return
    suppressUntilRef.current = hoverSuppressDeadline()
    setHoveredSlot(null)
    setPickerOpen(false)
    setMoreOpen(false)
    setFlyingOrigin(null)
    void toggleReaction({
      botId,
      sessionId,
      messageId: userReaction.messageId,
      emoji: userReaction.emoji,
      messageExcerpt: messageExcerpt || undefined,
      mode: 'toggle',
    })
  }

  const origin = userReaction && flyingOrigin?.emoji === userReaction.emoji
    ? flyingOrigin
    : null

  const mountInteractive = engaged || pickerOpen || moreOpen || userReaction !== null

  const triggerButton = (
    <button
      key="trigger"
      type="button"
      aria-label={t('bots.chat.addReaction')}
      aria-expanded={pickerOpen || moreOpen}
      onClick={(e) => {
        e.stopPropagation()
        setEngaged(true)
        setPickerOpen((open) => !open)
      }}
      className={cn(
        'inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-border/50 bg-card/95 text-muted-foreground shadow-sm transition-all hover:scale-105 hover:text-foreground',
        pickerOpen || moreOpen
          ? 'opacity-100'
          : 'opacity-0 group-hover/bot-msg:opacity-100 group-hover/room-msg:opacity-100 group-hover/bot-segment:opacity-100 group-focus-within/bot-msg:opacity-100 group-focus-within/room-msg:opacity-100 group-focus-within/bot-segment:opacity-100',
      )}
    >
      <Smile className="size-4" />
    </button>
  )

  return (
    <div
      ref={containerRef}
      className={cn(
        'pointer-events-auto absolute z-20 flex items-center gap-1',
        placement === 'top-right' ? '-top-2.5 -right-1.5' : '-bottom-2.5 -right-1.5',
        className,
      )}
    >
      {otherStickerGroups.map((group) => (
        <span
          key={group.emoji}
          data-bot-reactions=""
          title={`${group.emoji} ${group.actors.join(', ')}`}
          style={{ filter: STICKER_SHADOW }}
          className="relative inline-flex size-7 select-none items-center justify-center text-2xl leading-none"
        >
          <span>{group.emoji}</span>
          {group.count > 1 && (
            <span className="text-2xs absolute -right-1 -bottom-1 rounded-full bg-popover px-1 font-semibold leading-tight text-foreground shadow-sm ring-1 ring-border/70">
              {group.count}
            </span>
          )}
        </span>
      ))}

      {canUserReact && (
        <div
          className="relative flex size-7 items-center justify-center"
          onMouseEnter={() => {
            if (!moreOpen && Date.now() >= suppressUntilRef.current) {
              setEngaged(true)
              setPickerOpen(true)
            }
          }}
          onMouseLeave={() => {
            if (!moreOpen) {
              setHoveredSlot(null)
              setPickerOpen(false)
            }
          }}
        >
          {pickerOpen && !moreOpen && <div aria-hidden className="absolute -inset-12 rounded-full" />}

          {mountInteractive && (
            <>
              <AnimatePresence>
                {pickerOpen && !moreOpen && (
                  <div data-bot-reaction-picker="" className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    {quickEmojis.slice(0, 6).map((emoji, index) => {
                      const slot = RING_SLOTS[index] ?? { x: -30, y: 0, rotate: 0 }
                      return (
                        <motion.button
                          key={emoji}
                          type="button"
                          initial={{ x: 0, y: 0, scale: 0.2, opacity: 0, rotate: 0 }}
                          animate={{ x: slot.x, y: slot.y, scale: 1, opacity: 1, rotate: slot.rotate }}
                          exit={{ x: 0, y: 0, scale: 0.2, opacity: 0, rotate: 0 }}
                          transition={{ type: 'spring', stiffness: 520, damping: 24, delay: index * 0.02 }}
                          whileHover={{ scale: 1.32, rotate: 0 }}
                          whileTap={{ scale: 0.9 }}
                          onMouseEnter={() => setHoveredSlot(emoji)}
                          onMouseLeave={() => setHoveredSlot((cur) => (cur === emoji ? null : cur))}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleSelectReaction(emoji, slot)
                          }}
                          style={{ filter: STICKER_SHADOW }}
                          className="pointer-events-auto absolute cursor-pointer select-none bg-transparent p-0 text-2xl leading-none"
                        >
                          {emoji}
                        </motion.button>
                      )
                    })}

                    <motion.button
                      key="more-emojis"
                      type="button"
                      aria-label={t('bots.chat.moreEmojis')}
                      initial={{ x: 0, y: 0, scale: 0.2, opacity: 0 }}
                      animate={{ x: MORE_SLOT.x, y: MORE_SLOT.y, scale: 1, opacity: 1 }}
                      exit={{ x: 0, y: 0, scale: 0.2, opacity: 0 }}
                      transition={{ type: 'spring', stiffness: 520, damping: 24, delay: 0.12 }}
                      whileHover={{ scale: 1.2 }}
                      whileTap={{ scale: 0.9 }}
                      onMouseEnter={() => setHoveredSlot('more')}
                      onMouseLeave={() => setHoveredSlot((cur) => (cur === 'more' ? null : cur))}
                      onClick={(e) => {
                        e.stopPropagation()
                        setEngaged(true)
                        setMoreOpen(true)
                        setPickerOpen(false)
                        setHoveredSlot(null)
                      }}
                      className="pointer-events-auto absolute flex size-7 cursor-pointer items-center justify-center rounded-full border border-border/70 bg-popover text-muted-foreground shadow-sm transition-colors hover:text-foreground"
                    >
                      <Plus className="size-4" />
                    </motion.button>

                    <motion.div
                      initial={{ opacity: 0, y: 64, scale: 0.9 }}
                      animate={{ opacity: 1, y: 74, scale: 1 }}
                      exit={{ opacity: 0, y: 64, scale: 0.9 }}
                      transition={{ duration: 0.16 }}
                      className="pointer-events-none absolute whitespace-nowrap rounded-full border border-border/60 bg-popover/95 px-2 py-0.5 text-xs font-medium text-foreground shadow-sm backdrop-blur-sm"
                    >
                      {slotLabel(hoveredSlot)}
                    </motion.div>
                  </div>
                )}
              </AnimatePresence>

              <AnimatePresence>
                {moreOpen && (
                  <div className="absolute top-8 right-0 z-30">
                    <BotEmojiPicker
                      activeEmoji={userReaction?.emoji}
                      onSelect={(emoji) => handleSelectReaction(emoji, MORE_SLOT)}
                    />
                  </div>
                )}
              </AnimatePresence>
            </>
          )}

          {mountInteractive ? (
            <AnimatePresence mode="popLayout" initial={false}>
              {userReaction && pickerOpen && !moreOpen ? (
                <motion.button
                  key="clear-reaction"
                  type="button"
                  data-bot-reactions=""
                  aria-label={t('common.cancel')}
                  initial={{ scale: 0.5, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.5, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 520, damping: 24 }}
                  whileHover={{ scale: 1.1 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleClearReaction()
                  }}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-border/60 bg-card/95 text-muted-foreground shadow-sm transition-colors hover:text-foreground"
                >
                  <X className="size-4" />
                </motion.button>
              ) : userReaction ? (
                <motion.button
                  key={userReaction.emoji}
                  type="button"
                  data-bot-reactions=""
                  aria-label={t('bots.chat.addReaction')}
                  title={userStickerGroup ? `${userReaction.emoji} ${userStickerGroup.actors.join(', ')}` : userReaction.emoji}
                  initial={
                    origin
                      ? { x: origin.x, y: origin.y, scale: 1.45, opacity: 1, rotate: 0 }
                      : { scale: 0.3, opacity: 0, rotate: -14 }
                  }
                  animate={
                    origin
                      ? {
                          x: [origin.x, origin.x * 0.45, 0],
                          y: [origin.y, origin.y * 0.45, 0],
                          scale: [1.45, 1.65, 1],
                          rotate: [0, -10, -6],
                          opacity: 1,
                        }
                      : { x: 0, y: 0, scale: 1, opacity: 1, rotate: -6 }
                  }
                  exit={{ scale: 0.3, opacity: 0, rotate: 14 }}
                  transition={
                    origin
                      ? { duration: 0.38, times: [0, 0.28, 1], ease: [0.22, 1, 0.36, 1] }
                      : { type: 'spring', stiffness: 520, damping: 20 }
                  }
                  whileHover={{ scale: 1.18, rotate: 0 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleClearReaction()
                  }}
                  style={{ filter: STICKER_SHADOW }}
                  className="relative inline-flex size-7 cursor-pointer select-none items-center justify-center bg-transparent p-0 text-2xl leading-none"
                >
                  <span>{userReaction.emoji}</span>
                  {userStickerGroup && userStickerGroup.count > 1 && (
                    <span className="text-2xs absolute -right-1 -bottom-1 rounded-full bg-popover px-1 font-semibold leading-tight text-foreground shadow-sm ring-1 ring-border/70">
                      {userStickerGroup.count}
                    </span>
                  )}
                </motion.button>
              ) : (
                triggerButton
              )}
            </AnimatePresence>
          ) : (
            triggerButton
          )}
        </div>
      )}
    </div>
  )
})
