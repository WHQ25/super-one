import { useEffect } from 'react'

type ContextConsumedListener = (appIds: string[]) => void
const listeners = new Set<ContextConsumedListener>()

export function subscribeMiniAppContextConsumed(listener: ContextConsumedListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useMiniAppContextConsumedRelay(): void {
  useEffect(() => {
    const handler = (event: Event) => {
      const { appIds } = (event as CustomEvent<{ appIds: string[] }>).detail
      if (!Array.isArray(appIds) || appIds.length === 0) return
      for (const listener of [...listeners]) listener(appIds)
    }
    window.addEventListener('miniapp-context-consumed', handler)
    return () => window.removeEventListener('miniapp-context-consumed', handler)
  }, [])
}
