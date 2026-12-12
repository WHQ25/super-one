import { toast } from 'sonner'
import { notifyEnvironmentListChanged } from '@/lib/environment-list'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import type { EnvironmentBucket } from './types'

/** `active` takes `over`'s place; the environments between them shift by one. Null when nothing moves. */
export function moveEnvironment(
  buckets: readonly EnvironmentBucket[],
  activeId: string,
  overId: string,
): EnvironmentBucket[] | null {
  const from = buckets.findIndex((bucket) => bucket.environmentId === activeId)
  const to = buckets.findIndex((bucket) => bucket.environmentId === overId)
  if (from < 0 || to < 0 || from === to) return null
  const next = buckets.slice()
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved!)
  return next
}

/**
 * Show the new order at once, then store it on the host, which lists
 * environments in it for this desktop and the paired phones. The reload that
 * follows reads the stored order back, or restores the old one on failure.
 */
export async function arrangeEnvironment(activeId: string, overId: string): Promise<void> {
  const store = useMultiHostSidebarStore.getState()
  const next = moveEnvironment(store.environments, activeId, overId)
  if (!next) return
  store.replaceEnvironments(next)
  try {
    await window.environment.reorder(next.map((bucket) => bucket.connectionId))
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err))
  } finally {
    notifyEnvironmentListChanged()
  }
}
