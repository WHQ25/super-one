import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelOption } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'

/**
 * A node's defaults could not be read. The rows stay disabled rather than
 * showing this desktop's values, which would read as the node's.
 */
export function NodeSettingsLoadError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <div role="alert" className="flex items-center justify-between gap-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
      <p className="text-xs text-destructive">{t('settings.preferences.nodeLoadFailed')}</p>
      <Button size="sm" variant="outline" onClick={onRetry}>{t('common.retry')}</Button>
    </div>
  )
}

/**
 * A node's model catalog for `harness`, read from the node rather than from
 * this desktop's chat store, which holds the local catalog. Idle when
 * `connectionId` is null.
 */
export function useRemoteModels(connectionId: string | null, harness: 'claude' | 'codex', apiProviderId: string | null) {
  const key = connectionId ? `${connectionId}\u0000${harness}\u0000${apiProviderId ?? ''}` : null
  const [result, setResult] = useState<{ key: string; models: ModelOption[] } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const latestKey = useRef(key)

  /** The node's list, or null when the read failed. */
  const read = useCallback(async (force: boolean): Promise<ModelOption[] | null> => {
    if (!connectionId) return null
    return window.environment.listRemoteModels(connectionId, harness, apiProviderId, force)
      .then((list) => list as ModelOption[], () => null)
  }, [connectionId, harness, apiProviderId])

  /** Take an answer for the current node only; a failed read keeps its last list, and the picker offers a refresh. */
  const accept = useCallback((models: ModelOption[] | null) => {
    if (!key || latestKey.current !== key) return
    setResult((prev) => (models ? { key, models } : prev?.key === key ? prev : { key, models: [] }))
  }, [key])

  useEffect(() => {
    latestKey.current = key
    if (key) void read(false).then(accept)
  }, [key, read, accept])

  const current = result?.key === key ? result : null
  return {
    models: current?.models ?? [],
    loading: key !== null && (current === null || refreshing),
    refresh: () => {
      setRefreshing(true)
      void read(true).then(accept).finally(() => setRefreshing(false))
    },
  }
}
