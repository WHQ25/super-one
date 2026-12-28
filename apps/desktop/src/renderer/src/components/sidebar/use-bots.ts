import { useCallback, useSyncExternalStore } from 'react'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { EMPTY_BOTS, botListStoreFor, findCachedBot } from '@/lib/bots-cache'

export { findCachedBot }

function subscribe(api: BotManagementAPI, listener: () => void): () => void {
  const store = botListStoreFor(api)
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
      store.bots = EMPTY_BOTS
    }
  }
}

export function useBots(enabled: boolean, api: BotManagementAPI | undefined = window.app?.bots): BotSummary[] {
  const active = enabled ? api : undefined
  const subscribeActive = useCallback((listener: () => void) => (active ? subscribe(active, listener) : () => {}), [active])
  return useSyncExternalStore(subscribeActive, () => (active ? botListStoreFor(active).bots : EMPTY_BOTS))
}
