import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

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
 * Open a bot's Home Thread from a row. Opening can take a while (a node to
 * reach, a sandbox to start), so the row shows it and the view stays put until
 * the thread is ready. Only the newest request switches the view, and only if
 * the user is still where they asked from: a slow open never pulls them away
 * from the session or room they went to meanwhile.
 */
export function useOpenBot({ openHome, onSwitchSession, onClearRoom, location }: OpenBotInput) {
  const { t } = useTranslation()
  const latest = useRef(0)
  const where = useRef(location)
  useLayoutEffect(() => {
    where.current = location
  }, [location])
  const [openingId, setOpeningId] = useState<string | null>(null)
  const open = useCallback(async (bot: { id: string }) => {
    const request = ++latest.current
    const from = where.current
    setOpeningId(bot.id)
    try {
      const home = await openHome(bot.id)
      if (latest.current !== request || where.current !== from) return
      onClearRoom?.()
      await onSwitchSession(home.projectPath, home.sessionId)
    } catch (err) {
      toast.error(t('bots.row.openFailed', { error: err instanceof Error ? err.message : String(err) }))
    } finally {
      if (latest.current === request) setOpeningId(null)
    }
  }, [onClearRoom, onSwitchSession, openHome, t])
  return { open, openingId }
}
