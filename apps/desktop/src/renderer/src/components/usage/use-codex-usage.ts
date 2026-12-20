import { useCallback, useEffect, useRef, useState } from 'react'
import type { CodexAccountUsage } from '@superone/shared/agent-types'
import { CODEX_ACCOUNT_PREFIX, isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { codex } from '@/subscriptions/registry'
import { codexLimits, codexTotals } from '@/subscriptions/readings'

export function useCodexUsage(projectPath: string, apiProviderId: string | null, threadId: string | null) {
  const scope = parseRemoteProjectKey(projectPath)?.connectionId ?? 'local'
  const external = !!apiProviderId && !isCodexAccountProvider(apiProviderId)
  const accounts = codex.useSnapshot(scope)
  const requested = external ? 'external:' + apiProviderId : apiProviderId?.slice(CODEX_ACCOUNT_PREFIX.length)
  const account = accounts.live ? accounts.data?.find(a => requested ? a.id === requested : a.isDefault) : undefined
  const id = requested ?? account?.id ?? ''
  const identity = JSON.stringify([account?.id, account?.authGeneration, account?.email, account?.signedIn])
  const quota = codexLimits.useScope(scope)[id]
  const totals = codexTotals.useScope(scope)[id]
  // A thread estimate must never be published into account-wide totals.
  const [estimate, setEstimate] = useState<{ key: string; usage: CodexAccountUsage | null }>()
  const key = JSON.stringify([projectPath, apiProviderId, threadId, identity])
  const version = useRef(0)
  useEffect(() => {
    const current = version
    return () => { current.current++ }
  }, [key])
  const request = useCallback((force: boolean) => {
    const options = { force, revalidate: true }
    void codexLimits.load(scope, id, projectPath, options)
    if (!threadId && !external) {
      void codexTotals.load(scope, id, projectPath, options)
      return
    }
    const current = ++version.current
    void window.app.codexGetAccountUsage(projectPath, apiProviderId, threadId, force)
      .then(usage => { if (version.current === current) setEstimate({ key, usage }) })
      .catch(() => {})
  }, [projectPath, apiProviderId, scope, id, threadId, external, key, setEstimate])
  const fetchLimits = useCallback(() => request(false), [request])
  const refresh = useCallback(() => request(true), [request])
  return {
    identity, present: !!quota, error: !!(quota?.error || !threadId && totals?.error),
    limits: quota?.value ?? null,
    usage: threadId || external ? (estimate?.key === key ? estimate.usage : null) : totals?.value ?? null,
    loaded: !!quota && (!quota.loading || !!quota.value),
    refreshing: !!(quota?.loading && quota.forced || !threadId && totals?.loading && totals.forced),
    fetchLimits, refresh,
  }
}
