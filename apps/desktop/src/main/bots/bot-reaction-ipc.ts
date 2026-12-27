import type { IpcMain } from 'electron'
import { BOT_CHANNELS } from '@superone/shared/bot-management'
import log from '../logger'

export interface BotUserReactionChange {
  botId: string
  sessionId: string
  messageId: string
  emoji: string
  added: boolean
  previousEmoji?: string
  messageExcerpt?: string
  occurredAt: string
}

export type BotUserReactionListener = (change: BotUserReactionChange) => unknown

let userReactionListener: BotUserReactionListener | null = null

export function setBotUserReactionListener(listener: BotUserReactionListener | null): void {
  userReactionListener = listener
}

export function registerBotReactionIpc(
  ipc: Pick<IpcMain, 'handle'>,
  options: {
    assertEnabled: () => void
    getBotReviewEnabled: (botId: string) => boolean
    onUserReaction?: BotUserReactionListener | null
  },
): void {
  if ('onUserReaction' in options) {
    userReactionListener = options.onUserReaction ?? null
  }
  ipc.handle(BOT_CHANNELS.reactions, async (_event, sessionId: string) => {
    options.assertEnabled()
    if (typeof sessionId !== 'string' || !sessionId) return []
    const { listSessionBotReactions } = await import('../db/db-bot-reactions')
    return listSessionBotReactions(sessionId)
  })
  ipc.handle(
    BOT_CHANNELS.toggleReaction,
    async (
      _event,
      input: { botId: string; sessionId: string; messageId: string; emoji: string; messageExcerpt?: string; mode?: 'toggle' | 'set' },
    ) => {
      options.assertEnabled()
      if (
        !input
        || typeof input.botId !== 'string'
        || !input.botId.trim()
        || typeof input.sessionId !== 'string'
        || !input.sessionId.trim()
        || typeof input.messageId !== 'string'
        || !input.messageId.trim()
        || typeof input.emoji !== 'string'
        || !input.emoji.trim()
      ) {
        throw new Error('Invalid reaction payload')
      }
      const botId = input.botId.trim()
      const sessionId = input.sessionId.trim()
      const messageId = input.messageId.trim()
      const emoji = input.emoji.trim()
      const mode = input.mode === 'set' ? 'set' : 'toggle'
      const messageExcerpt = typeof input.messageExcerpt === 'string' && input.messageExcerpt.trim()
        ? input.messageExcerpt
        : undefined
      const { listSessionBotReactions, toggleBotMessageReaction } = await import('../db/db-bot-reactions')
      const previous = listSessionBotReactions(sessionId).find(
        (item) => item.messageId === messageId && item.reactorKind === 'user' && item.reactorId === 'user',
      )
      const result = toggleBotMessageReaction({
        botId,
        sessionId,
        messageId,
        emoji,
        ...(messageExcerpt ? { messageExcerpt } : {}),
        mode,
        reactorKind: 'user',
        reactorId: 'user',
      })
      const unchanged = mode === 'set' && result.added && previous?.emoji === emoji
      const listener = userReactionListener
      if (listener && !unchanged && options.getBotReviewEnabled(botId)) {
        const payload: BotUserReactionChange = {
          botId,
          sessionId,
          messageId,
          emoji,
          added: result.added,
          ...(previous?.emoji ? { previousEmoji: previous.emoji } : {}),
          ...(messageExcerpt ? { messageExcerpt } : {}),
          occurredAt: new Date().toISOString(),
        }
        try {
          const pending = listener(payload)
          if (pending && typeof (pending as Promise<unknown>).catch === 'function') {
            void (pending as Promise<unknown>).catch((err) =>
              log.warn('[bots] user reaction listener failed for %s: %s', botId, String(err)),
            )
          }
        } catch (err) {
          log.warn('[bots] user reaction listener threw for %s: %s', botId, String(err))
        }
      }
      return result
    },
  )
}
