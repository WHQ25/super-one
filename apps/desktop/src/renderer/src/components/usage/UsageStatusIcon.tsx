import { useResolvedProviderId } from '../chat/model-selector/useSelectorProviders'
import { ANTIGRAVITY_ACCOUNT_PREFIX, isAntigravityAccountProvider } from '@superone/shared/antigravity-auth'
import { isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getLatestCodexThreadId, useActiveSession, useChatStore } from '@/stores/chat'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { claudeLimitsFromSubscription, claudeSubscriptionFromReport, unavailableNodeLimits } from '@/harness-ui/claude/remote-subscription-usage'
import { claudeAccountCredentialDir, isClaudeAccountProvider } from '@superone/shared/agent-types'
import { claude, claudeKey } from '@/subscriptions/registry'
import { antigravityLimits, claudeLimits, grokLimits, remoteUsage } from '@/subscriptions/readings'
import { acpAgentIdForHarness, isAcpProtocolHarness, isAntigravityAcpAgent, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { ProviderLabel } from '../ProviderLabel'
import { ExtraUsageBar, formatWindowLabel, GroupedWindowBars, ResetGrantsRow, WindowBar as WindowRow } from './provider-usage'
import type { UsageWindow } from '@superone/shared/subscription-usage'
import { useSubscriptionAlert } from './use-subscription-alert'
import { useCodexUsage } from './use-codex-usage'
import {
  FORCE_REFRESH_ON_OPEN_STALE_MS,
  RateLimitTipHost,
  remainingPercent,
  useRateLimitTip,
  type GaugeHighlight,
  type RateLimitTipInfo,
} from './rate-limit-tip'
import {
  AccountUsageSection,
  antigravityHubKey,
  claudeHubKey,
  codexHubKey,
  CreditBalanceRow,
  ResetCreditsRow,
  UNTRACKED_PROVIDER_BRAND,
} from './usage-hub-shared'
import { RateLimitGauge } from './rate-limit-gauge'
import { useRefetchOnTurnEnd, useVersionedProviderLimits } from './use-versioned-provider-limits'

const ACP_BILLING_RETRY_MS = [2_000, 6_000] as const

function CodexRateLimitIcon({ projectPath, apiProviderId, threadId, status, tip: liveTip }: { projectPath: string; apiProviderId: string | null; threadId: string | null; status: string; tip: RateLimitTipInfo | null }) {
  const { t } = useTranslation()
  const { limits, usage, loaded, refreshing, fetchLimits, refresh, identity, present, error } = useCodexUsage(projectPath, apiProviderId, threadId)
  const [accountEmail, setAccountEmail] = useState<string | null>(null)
  const windows: UsageWindow[] = [limits?.primary, limits?.secondary].flatMap((w) => w ? [{ ...w, label: formatWindowLabel(w.windowDurationMins, t) }] : [])
  const tip = useSubscriptionAlert(limits?.quotaKey ?? `codex:${projectPath}:${apiProviderId ?? 'default'}`, windows, liveTip, loaded)
  const highlight: GaugeHighlight = tip ? (tip.severity >= 2 ? 'error' : 'warning') : null

  const refreshIfStale = useCallback(() => {
    const fetchedAt = limits?.fetchedAt
    if (fetchedAt == null || Date.now() - fetchedAt > FORCE_REFRESH_ON_OPEN_STALE_MS) fetchLimits()
  }, [limits?.fetchedAt, fetchLimits])

  // Only for the ChatGPT sign-in. With an apiProviderId the turns bill a third-party key, and
  // naming the OAuth account would point at a subscription this session never touches.
  // Another account drops the last email during render, before it paints.
  const [emailFor, setEmailFor] = useState({ projectPath, apiProviderId, identity })
  if (emailFor.projectPath !== projectPath || emailFor.apiProviderId !== apiProviderId || emailFor.identity !== identity) {
    setEmailFor({ projectPath, apiProviderId, identity })
    setAccountEmail(null)
  }
  useEffect(() => {
    if (apiProviderId && !isCodexAccountProvider(apiProviderId)) return
    let cancelled = false
    window.app.codexGetAccountStatus(projectPath, apiProviderId)
      .then((account) => { if (!cancelled) setAccountEmail(account?.signedIn ? (account.email ?? null) : null) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [projectPath, apiProviderId, identity])

  useRefetchOnTurnEnd(status, fetchLimits, present)

  const badgeWindow = limits?.primary ?? limits?.secondary
  const badgeRemaining = badgeWindow ? remainingPercent(badgeWindow.usedPercent) : null
  const hasUsage = Boolean(limits && (limits.primary || limits.secondary))
  const activeAccountKey = !apiProviderId || isCodexAccountProvider(apiProviderId)
    ? codexHubKey(apiProviderId)
    : 'session:current'

  return (
    <RateLimitTipHost tip={tip}>
      <RateLimitGauge
        title={<ProviderLabel brandKey="openai" size={14} />}
        label={t('usageGauge.codexTitle')}
        subtitle={accountEmail}
        planType={limits?.planType ?? null}
        badgeRemaining={badgeRemaining}
        hasUsage={hasUsage}
        activeAccountKey={activeAccountKey}
        sessionWindows={windows}
        onOpen={refreshIfStale}
        onRefresh={hasUsage ? refresh : undefined}
        refreshing={refreshing}
        fetchedAt={limits?.fetchedAt ?? null}
        highlight={highlight}
      >
        {limits?.primary && (
          <WindowRow {...limits.primary} label={formatWindowLabel(limits.primary.windowDurationMins, t)} />
        )}
        {limits?.secondary && (
          <WindowRow {...limits.secondary} label={formatWindowLabel(limits.secondary.windowDurationMins, t)} />
        )}
        {limits?.resetCredits != null && limits.resetCredits > 0 && (
          <ResetCreditsRow count={limits.resetCredits} credits={limits.resetCreditList} projectPath={projectPath} apiProviderId={apiProviderId} onConsumed={refresh} />
        )}
        {usage && <AccountUsageSection usage={usage} />}
        {(error || limits?.error || usage?.error) && <p className="text-muted-foreground" role="status">{t('settings.harnesses.codexAccount.usageUnavailable')}</p>}
      </RateLimitGauge>
    </RateLimitTipHost>
  )
}

function ClaudeRateLimitIcon({ credentialDir, remoteConnectionId, apiProviderId, status, tip: liveTip }: { credentialDir: string | null; remoteConnectionId: string | null; apiProviderId: string | null; status: string; tip: RateLimitTipInfo | null }) {
  const { t } = useTranslation()
  const scope = remoteConnectionId ?? 'local'
  const id = claudeKey(credentialDir)
  const local = claudeLimits.useScope(scope)[id]
  const remote = remoteUsage.useScope(scope)['']
  const { data: accounts } = claude.useSnapshot(scope)
  const row = remoteConnectionId && remote?.value ? claudeSubscriptionFromReport(remote.value, apiProviderId) : null
  const reading = remoteConnectionId ? remote : local
  const loaded = !!reading && (!reading.loading || !!reading.value)
  const refreshing = !!reading?.loading && !!reading.forced
  const limits = remoteConnectionId
    ? row ? claudeLimitsFromSubscription(row, remoteConnectionId) : loaded ? unavailableNodeLimits(remoteConnectionId) : null
    : local?.value ?? null
  const accountEmail = remoteConnectionId ? row?.account ?? null : accounts?.find(a => a.credentialDir === credentialDir)?.email ?? null
  const tip = useSubscriptionAlert(limits?.quotaKey ?? `claude:${scope}:${id}`, limits?.windows ?? [], liveTip, loaded)
  const highlight: GaugeHighlight = tip ? (tip.severity >= 2 ? 'error' : 'warning') : null
  const requestLimits = useCallback((force: boolean) => {
    const options = { force, revalidate: true }
    return remoteConnectionId ? remoteUsage.load(scope, '', '', options) : claudeLimits.load(scope, id, '', options)
  }, [id, scope, remoteConnectionId])
  const fetchLimits = useCallback(() => { void requestLimits(false) }, [requestLimits])
  const refresh = useCallback(() => { void requestLimits(true) }, [requestLimits])

  const refreshIfStale = useCallback(() => {
    const fetchedAt = limits?.fetchedAt
    if (remoteConnectionId && fetchedAt == null) fetchLimits()
    else if (fetchedAt == null || Date.now() - fetchedAt > FORCE_REFRESH_ON_OPEN_STALE_MS) refresh()
  }, [limits?.fetchedAt, refresh, remoteConnectionId, fetchLimits])

  useRefetchOnTurnEnd(status, fetchLimits, !!reading)

  const badgeWindow = limits?.windows.find((w) => w.label === '5h') ?? limits?.windows[0]
  const badgeRemaining = badgeWindow ? remainingPercent(badgeWindow.usedPercent) : null
  const hasUsage = Boolean(limits && (limits.windows.length > 0 || limits.error))
  const activeAccountKey = claudeHubKey(credentialDir)

  return (
    <RateLimitTipHost tip={tip}>
      <RateLimitGauge
        title={<ProviderLabel brandKey="claude" size={14} />}
        label={t('usageGauge.claudeTitle')}
        subtitle={accountEmail}
        planType={limits?.planType ?? null}
        badgeRemaining={badgeRemaining}
        hasUsage={hasUsage}
        activeAccountKey={activeAccountKey}
        sessionWindows={limits?.windows ?? []}
        onOpen={refreshIfStale}
        onRefresh={hasUsage ? refresh : undefined}
        refreshing={refreshing}
        fetchedAt={limits?.fetchedAt ?? null}
        highlight={highlight}
      >
        {limits?.windows.map((w) => (
          <WindowRow key={w.id ?? w.label} {...w} />
        ))}
        {limits?.extraUsage && <ExtraUsageBar extra={limits.extraUsage} />}
        <ResetGrantsRow grants={limits?.resetGrants} />
        {(reading?.error || limits?.error) && <p className="text-muted-foreground" role="status">{t('settings.harnesses.codexAccount.usageUnavailable')}</p>}
      </RateLimitGauge>
    </RateLimitTipHost>
  )
}

function ProviderRateLimitIcon({ apiProviderId, status, tip, highlight }: { apiProviderId: string; status: string; tip: RateLimitTipInfo | null; highlight: GaugeHighlight }) {
  const { t } = useTranslation()
  const load = useCallback((force: boolean) => window.app.providerGetRateLimits(apiProviderId, force), [apiProviderId])
  const { limits, refreshing, refresh, refreshIfStale } = useVersionedProviderLimits(load, status)

  const hasUsage = Boolean(limits && limits.windows.length > 0)
  const badgeWindow = limits?.windows[0]
  const badgeRemaining = badgeWindow ? remainingPercent(badgeWindow.usedPercent) : null
  const label = limits?.title ?? t('usageGauge.claudeTitle')
  const titleNode = limits?.title ?? <ProviderLabel brandKey="claude" size={14} />

  return (
    <RateLimitTipHost tip={tip}>
      <RateLimitGauge
        title={titleNode}
        label={label}
        subtitle={limits?.email}
        planType={limits?.planType ?? null}
        badgeRemaining={badgeRemaining}
        hasUsage={hasUsage}
        sessionWindows={limits?.windows ?? []}
        onOpen={hasUsage ? refreshIfStale : undefined}
        onRefresh={hasUsage ? refresh : undefined}
        refreshing={refreshing}
        fetchedAt={limits?.fetchedAt ?? null}
        highlight={highlight}
      >
        {limits?.windows.map((w) => (
          <WindowRow key={w.id ?? w.label} {...w} />
        ))}
      </RateLimitGauge>
    </RateLimitTipHost>
  )
}

type AcpHarnessId = 'acp-grok' | 'acp-antigravity'

function resolveAcpHarnessId(activeProvider: string | null | undefined, acpAgentId: string | null | undefined): AcpHarnessId | null {
  const resolved = resolveLegacyHarnessId(activeProvider, { acpAgentId })
  return isAcpProtocolHarness(resolved) ? resolved : null
}

function AcpRateLimitIcon({ projectPath, harnessId, apiProviderId, status, tip, highlight }: { projectPath: string; harnessId: AcpHarnessId; apiProviderId: string | null; status: string; tip: RateLimitTipInfo | null; highlight: GaugeHighlight }) {
  const { t } = useTranslation()
  // Read when a request starts: a path change alone must not drop the meter.
  const projectPathRef = useRef(projectPath)
  useLayoutEffect(() => { projectPathRef.current = projectPath })
  const agentId = acpAgentIdForHarness(harnessId)
  const antigravity = isAntigravityAcpAgent(agentId)
  const source = antigravity ? antigravityLimits : grokLimits
  const id = apiProviderId?.slice(ANTIGRAVITY_ACCOUNT_PREFIX.length) ?? ''
  const entry = source.useScope('local')[id]
  const limits = entry?.value
  const refreshing = !!entry?.loading && !!entry.forced
  const request = useCallback((force: boolean) => {
    void source.load('local', id, projectPathRef.current, { force, revalidate: true })
  }, [source, id])
  const fetchLimits = useCallback(() => request(false), [request])
  const refresh = useCallback(() => request(true), [request])
  const refreshIfStale = useCallback(() => {
    const fetchedAt = limits?.fetchedAt
    if (fetchedAt == null || Date.now() - fetchedAt > FORCE_REFRESH_ON_OPEN_STALE_MS) refresh()
  }, [limits?.fetchedAt, refresh])
  useRefetchOnTurnEnd(status, fetchLimits, !!entry)

  useEffect(() => {
    if (limits) return
    const timers = ACP_BILLING_RETRY_MS.map((ms) => window.setTimeout(fetchLimits, ms))
    return () => { for (const id of timers) window.clearTimeout(id) }
  }, [limits, fetchLimits])

  useEffect(() => {
    if (!antigravity) return
    const handleAccountsChanged = () => { refresh() }
    window.addEventListener('antigravity-accounts-changed', handleAccountsChanged)
    return () => { window.removeEventListener('antigravity-accounts-changed', handleAccountsChanged) }
  }, [antigravity, refresh])

  const hasUsage = Boolean(limits && (limits.windows.length > 0 || limits.extraUsage || limits.creditBalanceDollars != null))
  const badgeWindow = limits?.windows[0]
  const badgeRemaining = badgeWindow ? remainingPercent(badgeWindow.usedPercent) : null
  const label = limits?.title ?? t('usageGauge.windowFallback')

  const titleNode = antigravity
    ? <ProviderLabel brandKey="antigravity" size={14} />
    : <ProviderLabel brandKey="grok" size={14} />

  const activeAccountKey = antigravity ? antigravityHubKey(apiProviderId) : 'acp:grok-build'

  return (
    <RateLimitTipHost tip={tip}>
      <RateLimitGauge
        title={titleNode}
        label={label}
        subtitle={limits ? (limits.account ?? limits.email) : null}
        planType={limits?.planType ?? null}
        badgeRemaining={badgeRemaining}
        hasUsage={hasUsage}
        activeAccountKey={activeAccountKey}
        sessionWindows={limits?.windows ?? []}
        onOpen={hasUsage ? refreshIfStale : undefined}
        onRefresh={hasUsage ? refresh : undefined}
        refreshing={refreshing}
        fetchedAt={limits?.fetchedAt ?? null}
        highlight={highlight}
      >
        {limits && (
          <>
            <GroupedWindowBars windows={limits.windows} />
            {entry?.error && <p className="text-muted-foreground" role="status">{t('settings.harnesses.codexAccount.usageUnavailable')}</p>}
            {limits.extraUsage && <ExtraUsageBar extra={limits.extraUsage} />}
            {limits.creditBalanceDollars != null && (
              <CreditBalanceRow dollars={limits.creditBalanceDollars} />
            )}
          </>
        )}
      </RateLimitGauge>
    </RateLimitTipHost>
  )
}

function UntrackedRateLimitIcon({ providerId, acpAgentId, tip, highlight }: { providerId: string | null; acpAgentId: string | null; tip: RateLimitTipInfo | null; highlight: GaugeHighlight }) {
  const { t } = useTranslation()
  const brand = (acpAgentId && UNTRACKED_PROVIDER_BRAND[acpAgentId]) || (providerId && UNTRACKED_PROVIDER_BRAND[providerId]) || null
  const label = brand?.title ?? acpAgentId ?? t('usageGauge.windowFallback')
  const titleNode = brand?.brandKey
    ? <ProviderLabel brandKey={brand.brandKey} size={14} />
    : label

  return (
    <RateLimitTipHost tip={tip}>
      <RateLimitGauge
        title={titleNode}
        label={label}
        planType={null}
        badgeRemaining={null}
        hasUsage={false}
        activeAccountKey={providerId ?? 'session:current'}
        highlight={highlight}
      />
    </RateLimitTipHost>
  )
}

export function UsageStatusIcon() {
  const activeProject = useChatStore((s) => s.activeProject)
  const sessionId = useActiveSession((s) => s._activeSessionId ?? s.session?.sessionId ?? null)
  const sessionProvider = useActiveSession((s) => s.sessionProvider)
  const preferredProvider = useActiveSession((s) => s.preferredProvider)
  const sessionApiProviderId = useActiveSession((s) => s.apiProviderId)
  const codexThreadId = useActiveSession((s) => getLatestCodexThreadId(s.messages) ?? null)
  const acpAgentId = useActiveSession((s) => s.acpAgentId)
  const status = useActiveSession((s) => s.status)
  const rateLimitInfo = useActiveSession((s) => s.rateLimitInfo)
  const claudeApiProvider = useChatStore((s) => s.harnessResources.claude?.account?.apiProvider)
  const activeProvider = sessionProvider ?? preferredProvider
  const acpHarnessId = resolveAcpHarnessId(activeProvider, acpAgentId)
  const resolvedProviderId = useResolvedProviderId(acpHarnessId ?? activeProvider ?? 'claude')
  const apiProviderId = activeProvider === 'claude' ? resolvedProviderId : sessionApiProviderId

  const tip = useRateLimitTip(sessionId, rateLimitInfo)
  const highlight: GaugeHighlight = tip
    ? (tip.status === 'rejected' ? 'error' : 'warning')
    : null

  if (!activeProject) {
    return <UntrackedRateLimitIcon key={`untracked:${activeProvider ?? 'none'}:${acpAgentId ?? 'none'}`} providerId={activeProvider ?? null} acpAgentId={acpAgentId ?? null} tip={tip} highlight={highlight} />
  }
  const remoteProject = parseRemoteProjectKey(activeProject)

  if (activeProvider === 'codex') {
    return <CodexRateLimitIcon key={`${activeProject}:${apiProviderId ?? 'default'}`} projectPath={activeProject} apiProviderId={apiProviderId ?? null} threadId={codexThreadId} status={status} tip={rateLimitInfo} />
  }

  // A non-default Claude account carries an apiProviderId too, so "has an id" no longer means
  // "third-party gateway". Testing for the account prefix keeps those sessions on the first-party
  // meter instead of sending them down the provider path, which would ask a usage endpoint that
  // does not exist for them and silently drop the gauge.
  const claudeAccountDir = claudeAccountCredentialDir(apiProviderId)
  const thirdPartyClaude = Boolean(apiProviderId) && !isClaudeAccountProvider(apiProviderId)
  // A remote Claude session spends the node's login. The local first-party flag must not hide that
  // gauge, and it must not be what the gauge reads.
  if (activeProvider === 'claude' && !thirdPartyClaude && (remoteProject || isClaudeAccountProvider(apiProviderId) || (!apiProviderId && claudeApiProvider === 'firstParty'))) {
    return (
      <ClaudeRateLimitIcon
        key={remoteProject ? `remote:${remoteProject.connectionId}` : (claudeAccountDir ?? 'default')}
        credentialDir={claudeAccountDir}
        remoteConnectionId={remoteProject?.connectionId ?? null}
        apiProviderId={apiProviderId ?? null}
        status={status}
        tip={rateLimitInfo}
      />
    )
  }

  if (activeProvider === 'claude' && apiProviderId && !isClaudeAccountProvider(apiProviderId)) {
    return <ProviderRateLimitIcon key={apiProviderId} apiProviderId={apiProviderId} status={status} tip={tip} highlight={highlight} />
  }

  if (!remoteProject && acpHarnessId) {
    const isAntigravity = isAntigravityAcpAgent(acpAgentIdForHarness(acpHarnessId))
    const acpApiProviderId = isAntigravity ? (resolvedProviderId ?? null) : null
    if (!isAntigravity || !acpApiProviderId || isAntigravityAccountProvider(acpApiProviderId)) {
      return (
        <AcpRateLimitIcon
          key={`${acpHarnessId}:${acpApiProviderId ?? 'default'}`}
          projectPath={activeProject}
          harnessId={acpHarnessId}
          apiProviderId={acpApiProviderId}
          status={status}
          tip={tip}
          highlight={highlight}
        />
      )
    }
  }

  const untrackedKey = acpHarnessId ?? `${activeProvider ?? 'none'}:${acpAgentId ?? 'none'}`
  return <UntrackedRateLimitIcon key={`untracked:${untrackedKey}`} providerId={acpHarnessId ?? activeProvider ?? null} acpAgentId={acpAgentId ?? null} tip={tip} highlight={highlight} />
}
