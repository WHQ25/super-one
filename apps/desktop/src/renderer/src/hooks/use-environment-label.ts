import { useEffect, useState } from 'react'
import type { EnvironmentListItem } from '@superone/shared/environment'
import { getCachedEnvironmentItems, loadEnvironmentItems, subscribeEnvironmentList } from '@/lib/environment-list'

/** Paired computers (and this one), kept current with status pushes while `enabled`. */
export function useEnvironmentItems(enabled = true): EnvironmentListItem[] {
  const [items, setItems] = useState<EnvironmentListItem[]>(() => (enabled ? getCachedEnvironmentItems() ?? [] : []))
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const read = () => {
      void loadEnvironmentItems()
        .then((next) => { if (!cancelled) setItems(next) })
        .catch(() => {})
    }
    read()
    const unsubscribe = subscribeEnvironmentList(read)
    return () => { cancelled = true; unsubscribe() }
  }, [enabled])
  return items
}

/** A paired computer's name, read once it is needed; null until known. */
export function useEnvironmentLabel(connectionId: string | null): string | null {
  const items = useEnvironmentItems(connectionId !== null)
  return connectionId ? items.find((item) => item.connectionId === connectionId)?.label ?? null : null
}
