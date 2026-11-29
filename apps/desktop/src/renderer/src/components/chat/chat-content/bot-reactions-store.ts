import { useEffect } from 'react'
import { create } from 'zustand'
import type { BotMessageReaction } from '@superone/shared/bot'

const EMPTY_REACTIONS: BotMessageReaction[] = []

interface BotReactionsState {
  bySession: Record<string, BotMessageReaction[]>
  loadedSessions: Record<string, boolean>
  loadSession: (sessionId: string) => Promise<void>
  toggleReaction: (input: {
    botId: string
    sessionId: string
    messageId: string
    emoji: string
    messageExcerpt?: string
  }) => Promise<void>
  reset: () => void
}

const inflight = new Set<string>()

export const useBotReactionsStore = create<BotReactionsState>((set, get) => ({
  bySession: {},
  loadedSessions: {},
  loadSession: async (sessionId) => {
    if (!sessionId || get().loadedSessions[sessionId] || inflight.has(sessionId)) return
    const loader = window.app?.bots?.reactions
    if (!loader) {
      set((state) => ({ loadedSessions: { ...state.loadedSessions, [sessionId]: true } }))
      return
    }
    inflight.add(sessionId)
    try {
      const reactions = await loader(sessionId)
      set((state) => ({
        bySession: { ...state.bySession, [sessionId]: reactions },
        loadedSessions: { ...state.loadedSessions, [sessionId]: true },
      }))
    } catch {
      set((state) => ({ loadedSessions: { ...state.loadedSessions, [sessionId]: true } }))
    } finally {
      inflight.delete(sessionId)
    }
  },
  toggleReaction: async (input) => {
    const current = get().bySession[input.sessionId] ?? EMPTY_REACTIONS
    const exists = current.some(
      (item) => item.messageId === input.messageId && item.emoji === input.emoji,
    )
    const optimistic = exists
      ? current.filter(
          (item) => !(item.messageId === input.messageId && item.emoji === input.emoji),
        )
      : [
          ...current.filter((item) => item.messageId !== input.messageId),
          {
            id: `local-${input.messageId}-${input.emoji}`,
            botId: input.botId,
            sessionId: input.sessionId,
            messageId: input.messageId,
            emoji: input.emoji,
            ...(input.messageExcerpt ? { messageExcerpt: input.messageExcerpt } : {}),
            createdAt: new Date().toISOString(),
          },
        ]
    set((state) => ({
      bySession: { ...state.bySession, [input.sessionId]: optimistic },
    }))
    const toggler = window.app?.bots?.toggleReaction
    if (!toggler) return
    try {
      const result = await toggler(input)
      set((state) => ({
        bySession: { ...state.bySession, [input.sessionId]: result.reactions },
      }))
    } catch {
      set((state) => ({
        bySession: { ...state.bySession, [input.sessionId]: current },
      }))
    }
  },
  reset: () => {
    inflight.clear()
    set({ bySession: {}, loadedSessions: {} })
  },
}))

export function useBotMessageReactions(
  sessionId: string | null | undefined,
  messageId: string,
): BotMessageReaction[] {
  const loadSession = useBotReactionsStore((s) => s.loadSession)
  const sessionReactions = useBotReactionsStore((s) =>
    sessionId ? s.bySession[sessionId] ?? EMPTY_REACTIONS : EMPTY_REACTIONS,
  )
  useEffect(() => {
    if (sessionId) void loadSession(sessionId)
  }, [sessionId, loadSession])
  return sessionReactions.filter((reaction) => reaction.messageId === messageId)
}
