import { useEffect, useMemo, useState } from 'react'
import { Plus, LogIn, LogOut, Star, RefreshCw, Loader2, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { claudeAccountProviderId, type ClaudeAccount } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import { SettingsEmptyState } from '../SettingsEmptyState'
import { ProviderLabel } from '../../ProviderLabel'
import { ProviderAccountCard, ProviderAccountHeader } from './ProviderAccountHeader'
import { AccountRateLimitMeters, type AccountRateLimitMeter } from '../../usage/AccountRateLimitMeters'
import { remoteUsage } from '@/subscriptions/readings'
import { claudeLimitsFromSubscription } from '@/harness-ui/claude/remote-subscription-usage'
import { claude, claudeKey as key } from '@/subscriptions/registry'
import { AccountUsageRefreshButton } from '../../usage/AccountUsageRefreshButton'
import { useProviderAccountMeters } from '../../usage/use-provider-account-meters'
import { useSettingsStore } from '@/stores/settings'

type Meter = AccountRateLimitMeter
export interface ClaudeAccountsPanelProps {
  accounts: ClaudeAccount[]; meters?: Record<string, Meter>; loading?: boolean; busy?: boolean; signingIn?: boolean; error?: string | null
  /** False when these rows belong to another desktop: show them, do not sign this machine in or out. */
  manage?: boolean
  onRefresh: () => void; onRefreshUsage: (dir: string | null) => void; onSignIn: (dir?: string) => void; onSignOut: (dir: string) => void
  onRemove: (dir: string) => void
  onSetDefault: (dir: string | null) => void; onCancel: () => void
}
export function ClaudeAccountsPanel({ accounts, meters = {}, loading, busy, signingIn, error, manage = true, onRefresh, onRefreshUsage, onSignIn, onSignOut, onRemove, onSetDefault, onCancel }: ClaudeAccountsPanelProps) {
  const { t } = useTranslation()
  return <section aria-label={t('resources.providers.claudeAccountsTitle')} className="flex min-w-0 flex-col gap-3">
    <header className="flex items-start justify-between gap-3">
      <ProviderLabel brandKey="claude" combine size={24} />
      <IconButton tooltip={t('settings.harnesses.codexAccount.refresh')} disabled={loading || signingIn || (busy && !error)} onClick={onRefresh}><RefreshCw className={loading ? 'animate-spin' : undefined} /></IconButton>
    </header>
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {loading && !accounts.length && <Skeleton className="h-16 w-full rounded-lg" />}
    {!loading && !accounts.length && <SettingsEmptyState title={t('resources.providers.accountNotSignedIn')} />}
    {accounts.length > 0 && <ul className="flex flex-col gap-2">{accounts.map((account) => {
      const meter = meters[key(account.credentialDir)]
      return <ProviderAccountCard key={key(account.credentialDir)}>
        <ProviderAccountHeader email={account.email || t('resources.providers.claudePendingAccount')} detail={account.orgName}
          plan={account.loggedIn ? account.subscriptionType || meter?.limits?.planType : null}
          isDefault={account.isDefault} defaultLabel={t('settings.harnesses.codexAccount.defaultAccount')}
          state={!account.loggedIn ? t('settings.harnesses.codexAccount.signedOut') : account.identityStatus === 'unavailable' ? t('resources.providers.claudeIdentityUnavailable') : null} />
        {account.loggedIn && <AccountRateLimitMeters {...meter} />}
        {manage && <div className="flex flex-wrap items-center gap-2">
          {account.credentialDir && (account.loggedIn
            ? <Button variant="ghost" size="sm" className="h-7" disabled={busy} onClick={() => onSignOut(account.credentialDir!)}><LogOut data-icon="inline-start" />{t('settings.harnesses.codexAccount.signOut')}</Button>
            : <>
              <Button variant="ghost" size="sm" className="h-7" disabled={busy} onClick={() => onRemove(account.credentialDir!)}><Trash2 data-icon="inline-start" />{t('settings.harnesses.codexAccount.removeAccount')}</Button>
              <Button variant="ghost" size="sm" className="h-7" disabled={busy} onClick={() => onSignIn(account.credentialDir!)}><LogIn data-icon="inline-start" />{t('common.signInAgain')}</Button>
            </>)}
          {account.loggedIn && !account.isDefault && <Button variant="ghost" size="sm" className="h-7" disabled={busy} onClick={() => onSetDefault(account.credentialDir)}><Star data-icon="inline-start" />{t('settings.harnesses.codexAccount.setDefault')}</Button>}
          {account.loggedIn && <AccountUsageRefreshButton loading={meter?.loading} disabled={busy} onClick={() => onRefreshUsage(account.credentialDir)} />}
        </div>}
      </ProviderAccountCard>
    })}</ul>}
    {manage && (signingIn ? <div className="flex items-center gap-2" role="status"><Loader2 className="size-4 animate-spin" /><span className="text-sm">{t('resources.providers.claudeSigningIn')}</span><Button variant="ghost" size="sm" onClick={onCancel}><X data-icon="inline-start" />{t('settings.harnesses.codexAccount.cancel')}</Button></div>
      : <Button variant="ghost" size="sm" className="h-7 self-start" disabled={busy || loading} onClick={() => onSignIn()}><Plus data-icon="inline-start" />{t('resources.providers.claudeAddAccount')}</Button>)}
  </section>
}

export function ClaudeAuthSettings() {
  const providerScope = useSettingsStore((s) => s.providerScope)
  return <ClaudeAccountManager key={providerScope} providerScope={providerScope} />
}

function ClaudeAccountManager({ providerScope }: { providerScope: string }) {
  const remote = providerScope !== 'local'
  const { data, live, loading, error, refresh } = claude.useAccounts(providerScope)
  const ids = useMemo(() => !remote && live ? (data ?? []).filter(a => a.loggedIn).map(a => key(a.credentialDir)) : [], [data, remote, live])
  const { meters: localMeters, load } = useProviderAccountMeters(claude.usage.limits, providerScope, '', ids, { automatic: true })
  const report = remoteUsage.useScope(providerScope)['']
  useEffect(() => {
    if (remote && live && data?.some(row => row.loggedIn)) void remoteUsage.load(providerScope, '', '')
  }, [remote, live, data, providerScope])
  const remoteMeters: Record<string, Meter> = {}
  if (remote && live && report) {
    const rows = report.value?.accounts.filter(row => row.harness === claude.kind)
    for (const account of data ?? []) {
      if (!account.loggedIn) continue
      const id = claudeAccountProviderId(account.credentialDir)
      const row = rows?.find(item => item.apiProviderId === id)
        ?? (account.credentialDir === null ? rows?.find(item => !item.apiProviderId) : undefined)
      remoteMeters[key(account.credentialDir)] = {
        limits: row && claudeLimitsFromSubscription(row, providerScope),
        loading: !!report.loading, error: !!report.error || (!report.loading && !row),
      }
    }
  }
  const [busy, setBusy] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [failure, setError] = useState<string | null>(null)
  const action = async (run: () => Promise<unknown>, signIn = false) => {
    if (busy || !live || remote) return
    setBusy(true)
    setSigningIn(signIn)
    setError(null)
    try {
      await run()
      await refresh()
      claude.notify(providerScope)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
      setSigningIn(false)
    }
  }
  const refreshAll = async () => {
    setError(null)
    // Detach unfinished automatic reads, leaving fresh samples and explicit refreshes intact.
    for (const id of ids) {
      const entry = claude.usage.limits.get(providerScope)[id]
      if (entry?.pending && !entry.forced && !entry.value) claude.invalidate(providerScope, id)
    }
    const rows = await refresh()
    if (!remote) for (const row of rows ?? []) if (row.loggedIn) void load(key(row.credentialDir))
  }
  return <ClaudeAccountsPanel
    accounts={data ?? []} meters={remote ? remoteMeters : localMeters} loading={loading} busy={busy || !live || loading}
    signingIn={signingIn} error={failure ?? error ?? null} manage={!remote}
    onRefreshUsage={dir => { void load(key(dir), true) }}
    onRefresh={() => void refreshAll()}
    onSignIn={dir => { void action(() => claude.actions.signIn(dir), true) }}
    onSignOut={dir => { void action(() => claude.actions.signOut(dir)) }}
    onRemove={dir => { void action(() => claude.actions.remove(dir)) }}
    onSetDefault={dir => { void action(() => claude.actions.setDefault(dir)) }}
    onCancel={() => { void claude.actions.cancel().catch(error => setError(String(error))) }} />
}
