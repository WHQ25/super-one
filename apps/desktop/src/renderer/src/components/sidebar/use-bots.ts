import { useCallback, useSyncExternalStore } from 'react'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'

const NONE: BotSummary[] = []

/** One list and one change subscription per API, however many components read it. */
interface BotListStore {
  bots: BotSummary[]
  listeners: Set<() => void>
  stop: (() => void) | null
  /** Counts list requests, so an older answer never replaces a newer one. */
  request: number
}

const stores = new WeakMap<BotManagementAPI, BotListStore>()

function storeFor(api: BotManagementAPI): BotListStore {
  let store = stores.get(api)
  if (!store) {
    store = { bots: NONE, listeners: new Set(), stop: null, request: 0 }
    stores.set(api, store)
  }
  return store
}

function subscribe(api: BotManagementAPI, listener: () => void): () => void {
  const store = storeFor(api)
  store.listeners.add(listener)
  if (!store.stop) {
    const load = () => {
      const request = ++store.request
      void api.list().then((next) => {
        if (store.request !== request || !store.stop) return
        store.bots = next
        for (const notify of store.listeners) notify()
      }).catch((err) => console.warn('[bots] list failed', err))
    }
    store.stop = api.onChanged(load)
    load()
  }
  return () => {
    store.listeners.delete(listener)
    if (store.listeners.size === 0) {
      store.stop?.()
      store.stop = null
      // Nobody is listening for changes any more: the next reader starts from a fresh list.
      store.bots = NONE
    }
  }
}

export function findCachedBot(
  botId: string,
  api: BotManagementAPI | undefined = window.app?.bots,
): BotSummary | undefined {
  if (!api) return undefined
  return stores.get(api)?.bots.find((bot) => bot.id === botId)
}

/** The bots list, re-read whenever main says a bot's row changed. Empty while the feature is off. */
export function useBots(enabled: boolean, api: BotManagementAPI | undefined = window.app?.bots): BotSummary[] {
  const active = enabled ? api : undefined
  const subscribeActive = useCallback((listener: () => void) => (active ? subscribe(active, listener) : () => {}), [active])
  return useSyncExternalStore(subscribeActive, () => (active ? storeFor(active).bots : NONE))
}
