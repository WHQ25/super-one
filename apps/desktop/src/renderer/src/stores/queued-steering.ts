import { create } from 'zustand'

/**
 * Queued messages whose steer is in flight, keyed by client message id.
 *
 * A steer round-trip is visible on a remote node, so the queued card shows
 * "Steering…" from the moment the user asks until the host drops the message
 * from the queue. Ids are unique per message, so this lives outside the
 * per-session state that remote hydration rebuilds. An id outlives its card
 * only until the next steer prunes it against the live queue.
 */
interface QueuedSteeringStore {
  ids: ReadonlySet<string>
  /** Marks `id`; passing the live queue also drops ids whose card is gone. */
  mark: (id: string, queuedIds?: readonly string[]) => void
  clear: (id: string) => void
}

export const useQueuedSteeringStore = create<QueuedSteeringStore>((set) => ({
  ids: new Set(),
  mark: (id, queuedIds) => set((s) => {
    if (s.ids.has(id) && !queuedIds) return s
    const live = queuedIds && new Set(queuedIds)
    return { ids: new Set([...(live ? [...s.ids].filter((held) => live.has(held)) : s.ids), id]) }
  }),
  clear: (id) => set((s) => {
    if (!s.ids.has(id)) return s
    const ids = new Set(s.ids)
    ids.delete(id)
    return { ids }
  }),
}))
