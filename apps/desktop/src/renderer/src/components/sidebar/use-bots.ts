import { useEffect, useState } from 'react'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'

/** The bots list, re-read whenever main says a bot's row changed. Empty while the feature is off. */
export function useBots(enabled: boolean, api: BotManagementAPI | undefined = window.app?.bots): BotSummary[] {
  const [bots, setBots] = useState<BotSummary[]>([])
  useEffect(() => {
    if (!enabled || !api) {
      setBots([])
      return
    }
    let alive = true
    const load = () => {
      void api.list().then((next) => { if (alive) setBots(next) }).catch((err) => console.warn('[bots] list failed', err))
    }
    load()
    const stop = api.onChanged(load)
    return () => {
      alive = false
      stop()
    }
  }, [enabled, api])
  return bots
}
