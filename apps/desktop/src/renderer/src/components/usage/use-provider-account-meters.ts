import { useCallback, useEffect } from 'react'
import type { CodexAccountUsage } from '@superone/shared/agent-types'
import { createReadings } from '@/subscriptions/readings'

type Resource<T> = ReturnType<typeof createReadings<T>>

const noTotals = createReadings<CodexAccountUsage>(async () => null)

/** Quota and account totals have independent freshness and failure states. */
export function useProviderAccountMeters<T>(
  limits: Resource<T>, scope: string, path: string, ids: readonly string[],
  options: { automatic?: boolean; totals?: Resource<CodexAccountUsage>; key?: (id: string) => string } = {},
) {
  const quota = limits.useScope(scope)
  const totalsSource = options.totals ?? noTotals
  const totals = totalsSource.useScope(scope)
  const load = useCallback(async (id: string, force = false, preferCached = false, withTotals = true) => {
    const request = { force, preferCached }
    await Promise.all([
      limits.load(scope, id, path, request),
      withTotals ? options.totals?.load(scope, id, path, request) : undefined,
    ])
  }, [limits, scope, path, options.totals])
  useEffect(() => {
    if (options.automatic) for (const id of ids) void load(id)
  }, [options.automatic, ids, load])
  const meters: Record<string, { limits?: T; usage?: CodexAccountUsage; loading: boolean; error: boolean }> = {}
  for (const id of ids) {
    const q = quota[id]
    const t = totals[id]
    if (q || t) meters[options.key?.(id) ?? id] = {
      limits: q?.value, usage: t?.value, loading: !!(q?.loading || t?.loading), error: !!(q?.error || t?.error),
    }
  }
  return { meters, load }
}
