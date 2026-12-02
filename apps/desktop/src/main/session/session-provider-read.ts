import { createSessionProviderStore, type SessionProviderStore } from '@superone/runtime/session'
import { getDb } from '../db/database'
import type { HarnessId, SessionProvider } from './types'

const stores = new WeakMap<object, SessionProviderStore>()

/**
 * Reads of this desktop's session_providers. A read never checks a row against
 * its harness schema, so this module stays clear of the harness registry and of
 * every backend the registry imports. Writes go through session-provider-repo,
 * which validates them.
 */
function readStore(): SessionProviderStore {
  const db = getDb()
  let store = stores.get(db)
  if (!store) {
    store = createSessionProviderStore(db)
    stores.set(db, store)
  }
  return store
}

export function getBaseProvider(harnessId: HarnessId): SessionProvider {
  return readStore().getBase(harnessId)
}
