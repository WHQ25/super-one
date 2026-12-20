import { useCallback, useMemo, useRef } from 'react'
import { ANTIGRAVITY_ACCOUNT_PREFIX, antigravityAccountProviderId } from '@superone/shared/antigravity-auth'
import { codexAccountProviderId } from '@superone/shared/codex-accounts'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { antigravity, claude, claudeKey, codex, grok, isQuotaBearingAntigravityAccount, signedInCodex } from '@/subscriptions/registry'
import { remoteUsage } from '@/subscriptions/readings'
import { antigravityHubKey, claudeHubKey, codexHubKey } from './usage-hub-shared'
import { useProviderAccountMeters } from './use-provider-account-meters'

const claudeHubId = (id: string) => claudeHubKey(id === '__cli__' ? null : id)
const codexHubId = (id: string) => codexHubKey(codexAccountProviderId(id))
const antigravityHubId = (id: string) => antigravityHubKey(id ? antigravityAccountProviderId(id) : null)

export function useSubscriptionHub(activeProject: string | null) {
  const connectionId = activeProject ? parseRemoteProjectKey(activeProject)?.connectionId ?? null : null
  const isRemoteProject = !!connectionId
  const localProjectPath = isRemoteProject ? null : activeProject
  const path = localProjectPath ?? ''
  const local = !isRemoteProject
  const scope = connectionId ?? 'local'
  const claudeState = claude.useAccounts('local', '', local && !!window.app?.claudeListAccounts, 'summary')
  const codexState = codex.useAccounts('local', path, local && !!window.app?.codexListAccounts, 'summary')
  const antigravityState = antigravity.useAccounts('local', '', local && !!window.app?.antigravityAuth, 'summary')
  const claudeAccounts = useMemo(() => (claudeState.data ?? []).filter(a => a.loggedIn), [claudeState.data])
  const codexAccounts = useMemo(() => (codexState.data ?? []).filter(signedInCodex), [codexState.data])
  const antigravityAccounts = useMemo(() => (antigravityState.data?.accounts ?? []).filter(isQuotaBearingAntigravityAccount), [antigravityState.data])
  const { meters: claudeMeters, load: readClaude } = useProviderAccountMeters(
    claude.usage.limits, scope, path, claudeAccounts.map(a => claudeKey(a.credentialDir)), { key: claudeHubId })
  const { meters: codexMeters, load: readCodex } = useProviderAccountMeters(
    codex.usage.limits, scope, path, codexAccounts.map(a => a.id), { totals: codex.usage.totals, key: codexHubId })
  const { meters: antiMeters, load: readAnti } = useProviderAccountMeters(
    antigravity.usage.limits, scope, path, ['', ...antigravityAccounts.map(a => a.id)], { key: antigravityHubId })
  const { meters: grokMeters, load: readGrok } = useProviderAccountMeters(
    grok.usage.limits, scope, path, [''], { key: () => 'acp:grok-build' })
  const report = remoteUsage.useScope(scope)['']
  const nodeUsage = { accounts: report?.value?.accounts ?? [], loading: !!report?.loading, error: !!report?.error }
  const loadNodeSubscriptions = useCallback(async (force: boolean) => {
    if (connectionId) await remoteUsage.load(connectionId, '', '', { force, revalidate: true })
  }, [connectionId])
  const loadClaudeMeter = useCallback(async (dir: string | null, force: boolean, preferCached: boolean) => {
    if (local) await readClaude(claudeKey(dir), force, preferCached)
  }, [local, readClaude])
  const loadCodexMeter = useCallback(async (id: string, force: boolean, preferCached: boolean, totals = false) => {
    if (path) await readCodex(id, force, preferCached, totals)
  }, [path, readCodex])
  const loadAcpMeter = useCallback(async (agent: string, force: boolean, provider?: string | null) => {
    if (!local) return
    if (agent === 'grok-build') await readGrok('', force)
    if (agent === 'antigravity') await readAnti(provider?.slice(ANTIGRAVITY_ACCOUNT_PREFIX.length) ?? '', force)
  }, [local, readAnti, readGrok])

  const prefetched = useRef<string | null | undefined>(undefined)
  const prefetchSubscriptions = useCallback(() => {
    prefetched.current = activeProject
    if (connectionId) { void loadNodeSubscriptions(false); return }
    // Join initial account discovery if the popover opens before its IPC has returned.
    if (typeof window.app?.claudeListAccounts === 'function') void claude.load('local', '', 'summary').then(rows => {
      for (const a of rows ?? []) if (a.loggedIn) void readClaude(claudeKey(a.credentialDir), false, true)
    })
    if (path && typeof window.app?.codexListAccounts === 'function') void codex.load('local', path, 'summary').then(rows => {
      for (const a of rows ?? []) if (signedInCodex(a)) void readCodex(a.id, false, true, false)
    })
    if (typeof window.app?.antigravityAuth === 'function') {
      void antigravity.load('local', '', 'summary').then(snapshot => {
        for (const a of snapshot?.accounts ?? []) if (isQuotaBearingAntigravityAccount(a)) void readAnti(a.id)
      })
    } else void readAnti('')
    void readGrok('')
  }, [activeProject, connectionId, loadNodeSubscriptions, path, readClaude, readCodex, readAnti, readGrok])
  const ensurePrefetched = useCallback(() => {
    if (prefetched.current !== activeProject) prefetchSubscriptions()
  }, [activeProject, prefetchSubscriptions])

  return {
    isRemoteProject, localProjectPath, connectionId, claudeAccounts, claudeMeters, codexAccounts, codexMeters,
    antigravityAccounts, acpMeters: { ...antiMeters, ...grokMeters }, nodeUsage,
    loadNodeSubscriptions, loadClaudeMeter, loadCodexMeter, loadAcpMeter, prefetchSubscriptions, ensurePrefetched,
  }
}
