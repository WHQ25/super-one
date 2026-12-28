import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'

export const EMPTY_BOTS: BotSummary[] = []

export interface BotListStore {
  bots: BotSummary[]
  listeners: Set<() => void>
  stop: (() => void) | null
  request: number
}

const stores = new WeakMap<BotManagementAPI, BotListStore>()

export function botListStoreFor(api: BotManagementAPI): BotListStore {
  let store = stores.get(api)
  if (!store) {
    store = { bots: EMPTY_BOTS, listeners: new Set(), stop: null, request: 0 }
    stores.set(api, store)
  }
  return store
}

export function findCachedBot(
  botId: string,
  api: BotManagementAPI | undefined = window.app?.bots,
): BotSummary | undefined {
  if (!api) return undefined
  return stores.get(api)?.bots.find((bot) => bot.id === botId)
}
