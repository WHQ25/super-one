import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { arriveAtBotHome, finishBotHomeArrival, noteBotHomeThreadFailure, presentBotPanel } from '@/lib/open-bot-home'

export interface OpenBotInput {
  openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>
  onSwitchSession: (projectPath: string, sessionId: string) => void | Promise<void>
  /** Leaves an open room when the bot's thread is about to show. */
  onClearRoom?: () => void
  /** Where the user is now (`botViewLocation`). An open that finds them elsewhere when it lands does nothing. */
  location?: string | null
}

/** One key for the room or session on screen, so "the user went elsewhere" is a comparison. */
export function botViewLocation(activeRoomId: string | null | undefined, activeSessionId: string | null | undefined): string | null {
  return activeRoomId ? `room:${activeRoomId}` : activeSessionId ?? null
}

/**
 * Open a bot from a row. A Home Thread that starts replaces the chat. Bot Home
 * fills the window only when that thread cannot start. Only the newest request
 * switches the chat, and only if the user is still where they asked from.
 */
export function useOpenBot({ openHome, onSwitchSession, onClearRoom, location }: OpenBotInput) {
  const latest = useRef(0)
  const where = useRef(location)
  useLayoutEffect(() => {
    where.current = location
  }, [location])
  const [openingId, setOpeningId] = useState<string | null>(null)
  const open = useCallback(async (bot: { id: string; name?: string }) => {
    const request = ++latest.current
    const from = where.current
    setOpeningId(bot.id)
    // The panel opens before the thread. A harness that is not enabled on the
    // bot's computer, or a slow sandbox start, does not leave the row dead.
    presentBotPanel(bot.id)
    try {
      const home = await openHome(bot.id)
      if (latest.current !== request || where.current !== from) return
      arriveAtBotHome(bot.id, home)
      onClearRoom?.()
      await onSwitchSession(home.projectPath, home.sessionId)
      finishBotHomeArrival(bot.id)
    } catch (err) {
      if (latest.current !== request || where.current !== from) return
      noteBotHomeThreadFailure(bot.id, err)
    } finally {
      if (latest.current === request) setOpeningId(null)
    }
  }, [onClearRoom, onSwitchSession, openHome])
  return { open, openingId }
}
