/**
 * A phone keeps one connection, to its entry. Caches and feeds are keyed by
 * that entry and the environment, so two entries with the same session id do
 * not share a cache. The phone does not use forwarding: an unreachable entry
 * offers the other desktops and does not switch by itself.
 */

export interface PhoneEntryMember {
  id: string
  kind: 'desktop' | 'node' | 'phone'
  reachable: boolean
}

export interface PhoneFeed {
  id: string
  entryId: string
  environmentId: string
  sessionId: string
  disposed: boolean
}

export function createPhoneEntry(members: PhoneEntryMember[]) {
  let entryId: string | null = null
  const values = new Map<string, unknown>()
  const feeds: PhoneFeed[] = []
  const cacheKey = (entry: string, environmentId: string, sessionId: string) =>
    `${entry}\0${environmentId}\0${sessionId}`
  return {
    usesForwarding: false as const,
    get current() {
      return entryId
    },
    connect(next: string) {
      if (!members.some((member) => member.id === next)) throw new Error('unknown entry')
      if (entryId && entryId !== next) {
        for (const feed of feeds) {
          if (feed.entryId === entryId) feed.disposed = true
        }
        for (const key of [...values.keys()]) {
          if (key.startsWith(`${entryId}\0`)) values.delete(key)
        }
      }
      entryId = next
    },
    openFeed(environmentId: string, sessionId: string): PhoneFeed {
      if (!entryId) throw new Error('no entry')
      const feed: PhoneFeed = {
        id: `${entryId}:${environmentId}:${sessionId}:${feeds.length}`,
        entryId,
        environmentId,
        sessionId,
        disposed: false,
      }
      feeds.push(feed)
      return feed
    },
    put(environmentId: string, sessionId: string, value: unknown) {
      if (!entryId) throw new Error('no entry')
      values.set(cacheKey(entryId, environmentId, sessionId), value)
    },
    get(environmentId: string, sessionId: string): unknown {
      if (!entryId) return undefined
      return values.get(cacheKey(entryId, environmentId, sessionId))
    },
    /** The entry stays selected. Other reachable desktops are offered. */
    markUnreachable(id: string): { offers: string[]; switched: false; entryId: string | null } {
      const member = members.find((row) => row.id === id)
      if (member) member.reachable = false
      const offers = members
        .filter((row) => row.kind === 'desktop' && row.id !== id && row.reachable)
        .map((row) => row.id)
      return { offers, switched: false, entryId }
    },
    feeds(): PhoneFeed[] {
      return feeds.map((feed) => ({ ...feed }))
    },
  }
}
