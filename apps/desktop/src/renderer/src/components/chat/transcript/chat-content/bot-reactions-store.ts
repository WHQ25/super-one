import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { BotMessageReaction } from '@superone/shared/bot'

const EMPTY_REACTIONS: BotMessageReaction[] = []

type ReactionsByMessage = Record<string, BotMessageReaction[]>

function indexReactionsByMessage(reactions: readonly BotMessageReaction[]): ReactionsByMessage {
  const byMessage: ReactionsByMessage = {}
  for (const item of reactions) {
    const list = byMessage[item.messageId]
    if (list) list.push(item)
    else byMessage[item.messageId] = [item]
  }
  return byMessage
}

interface BotReactionsState {
  bySession: Record<string, BotMessageReaction[]>
  bySessionMessage: Record<string, ReactionsByMessage>
  loadedSessions: Record<string, boolean>
  loadSession: (sessionId: string, force?: boolean) => Promise<void>
  toggleReaction: (input: {
    botId: string
    sessionId: string
    messageId: string
    emoji: string
    messageExcerpt?: string
    mode?: 'toggle' | 'set'
  }) => Promise<void>
  reset: () => void
}

const inflight = new Set<string>()
let listenerBound = false

function ensureReactionsListener(loadSession: (sessionId: string, force?: boolean) => Promise<void>) {
  if (listenerBound || typeof window === 'undefined') return
  const subscribe = window.app?.bots?.onReactionsChanged
  if (!subscribe) return
  listenerBound = true
  subscribe((sessionId) => {
    void loadSession(sessionId, true)
  })
}

function isUserReaction(item: BotMessageReaction): boolean {
  return (item.reactorKind ?? 'user') === 'user' && (item.reactorId ?? 'user') === 'user'
}

export const useBotReactionsStore = create<BotReactionsState>((set, get) => ({
  bySession: {},
  bySessionMessage: {},
  loadedSessions: {},
  loadSession: async (sessionId, force = false) => {
    if (!sessionId || (!force && get().loadedSessions[sessionId]) || inflight.has(sessionId)) return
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
        bySessionMessage: { ...state.bySessionMessage, [sessionId]: indexReactionsByMessage(reactions) },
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
    const mode = input.mode ?? 'toggle'
    const existing = current.find(
      (item) => item.messageId === input.messageId && isUserReaction(item),
    )
    let optimistic: BotMessageReaction[]
    if (existing && existing.emoji === input.emoji) {
      optimistic = mode === 'set'
        ? current
        : current.filter((item) => item.id !== existing.id)
    } else {
      optimistic = [
        ...current.filter((item) => !(item.messageId === input.messageId && isUserReaction(item))),
        {
          id: `local-${input.messageId}-user`,
          botId: input.botId,
          sessionId: input.sessionId,
          messageId: input.messageId,
          emoji: input.emoji,
          reactorKind: 'user',
          reactorId: 'user',
          ...(input.messageExcerpt ? { messageExcerpt: input.messageExcerpt } : {}),
          createdAt: new Date().toISOString(),
        },
      ]
    }
    set((state) => ({
      bySession: { ...state.bySession, [input.sessionId]: optimistic },
      bySessionMessage: { ...state.bySessionMessage, [input.sessionId]: indexReactionsByMessage(optimistic) },
    }))
    const toggler = window.app?.bots?.toggleReaction
    if (!toggler) return
    try {
      const result = await toggler(input)
      set((state) => ({
        bySession: { ...state.bySession, [input.sessionId]: result.reactions },
        bySessionMessage: { ...state.bySessionMessage, [input.sessionId]: indexReactionsByMessage(result.reactions) },
      }))
    } catch {
      set((state) => ({
        bySession: { ...state.bySession, [input.sessionId]: current },
        bySessionMessage: { ...state.bySessionMessage, [input.sessionId]: indexReactionsByMessage(current) },
      }))
    }
  },
  reset: () => {
    inflight.clear()
    set({ bySession: {}, bySessionMessage: {}, loadedSessions: {} })
  },
}))

export function useBotMessageReactions(
  sessionId: string | null | undefined,
  messageId: string,
  legacyMessageId?: string,
): BotMessageReaction[] {
  const loadSession = useBotReactionsStore((s) => s.loadSession)
  const loaded = useBotReactionsStore((s) => (sessionId ? Boolean(s.loadedSessions[sessionId]) : true))
  const direct = useBotReactionsStore((s) =>
    sessionId ? s.bySessionMessage[sessionId]?.[messageId] ?? EMPTY_REACTIONS : EMPTY_REACTIONS,
  )
  const legacy = useBotReactionsStore((s) =>
    sessionId && legacyMessageId !== undefined && legacyMessageId !== messageId
      ? s.bySessionMessage[sessionId]?.[legacyMessageId] ?? EMPTY_REACTIONS
      : EMPTY_REACTIONS,
  )

  useEffect(() => {
    ensureReactionsListener(loadSession)
    if (sessionId && !loaded) void loadSession(sessionId)
  }, [sessionId, loaded, loadSession])

  return useMemo(() => {
    if (legacy.length === 0) return direct
    if (direct.length === 0) return legacy
    return [...direct, ...legacy]
  }, [direct, legacy])
}
