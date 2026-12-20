import { Plus, Copy, ExternalLink, Loader2, LogIn, LogOut, RefreshCw, Star, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ProviderAccountCard, ProviderAccountHeader } from './ProviderAccountHeader'
import { SettingsCard } from '../SettingsSection'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import type { CodexAccount, CodexManagedLoginStart } from '@superone/shared/codex-accounts'
import { SettingsEmptyState } from '../SettingsEmptyState'

import { ProviderLabel } from '../../ProviderLabel'
import { CodexAccountMeters } from '../../usage/CodexAccountMeters'
import { AccountUsageRefreshButton } from '../../usage/AccountUsageRefreshButton'

export interface CodexAccountsPanelProps {
  accounts: CodexAccount[]
  meters?: Record<string, CodexAccountMeters>
  loading?: boolean
  busy?: boolean
  disabled?: boolean
  error?: string | null
  pending?: CodexManagedLoginStart | null
  onRefresh: () => void
  verified?: boolean
  onRefreshUsage: (id: string) => void
  onSignIn: (id?: string) => void
  onSignOut: (id: string) => void
  onRemove: (id: string) => void
  onSetDefault: (id: string) => void
  onCancel: () => void
  onOpenLogin: () => void
  onCopyCode: () => void
}

export function CodexAccountsPanel({ accounts, meters = {}, loading, busy, disabled, error, pending, verified = true, onRefresh, onRefreshUsage, onSignIn, onSignOut, onRemove, onSetDefault, onCancel, onOpenLogin, onCopyCode }: CodexAccountsPanelProps) {
  const { t } = useTranslation()
  const blocked = !!(busy || disabled || pending || !verified)
  const pendingId = pending?.accountId
  const pendingNew = pendingId != null && !accounts.some((account) => account.id === pendingId)
  const loginPanel = pending ? <div className="flex flex-col gap-3" role="status">
        <p className="flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" />{t('settings.harnesses.codexAccount.signingIn')}</p>
        {pending.userCode && <div className="flex flex-wrap items-center gap-2">
          <code className="rounded-md bg-background px-3 py-1.5 text-lg">{pending.userCode}</code>
          <Button variant="ghost" size="sm" className="h-7" onClick={onCopyCode}><Copy data-icon="inline-start" />{t('settings.harnesses.codexAccount.copyCode')}</Button>
        </div>}
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" className="h-7" onClick={onOpenLogin}><ExternalLink data-icon="inline-start" />{t('settings.harnesses.codexAccount.openPage')}</Button>
          <Button variant="ghost" size="sm" className="h-7" onClick={onCancel}><X data-icon="inline-start" />{t('settings.harnesses.codexAccount.cancel')}</Button>
        </div>
      </div> : null
  return (
    <section aria-label={t('settings.harnesses.codexAccount.title')} className="flex min-w-0 flex-col gap-3">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <ProviderLabel brandKey="openai" combine size={24} />
          <p className="text-xs text-muted-foreground">{t('settings.harnesses.codexAccount.multiDescription')}</p>
        </div>
        <IconButton tooltip={t('settings.harnesses.codexAccount.refresh')} disabled={loading || busy || disabled} onClick={onRefresh}>
          <RefreshCw className={loading ? 'animate-spin' : undefined} />
        </IconButton>
      </header>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {loading && accounts.length === 0 ? <Skeleton className="h-16 w-full rounded-lg" /> : null}
      {!loading && !pending && accounts.length === 0 && <SettingsEmptyState title={t('settings.harnesses.codexAccount.empty')} />}
      {accounts.length > 0 && <ul className="flex flex-col gap-2">
        {accounts.map((account) => (
          <ProviderAccountCard key={account.id}>
            <ProviderAccountHeader
              email={account.email || t('settings.harnesses.codexAccount.pendingAccount')}
              isDefault={account.isDefault} defaultLabel={t('settings.harnesses.codexAccount.defaultAccount')}
              plan={account.signedIn ? account.planType || meters[account.id]?.limits?.planType || 'ChatGPT' : null}
              state={account.unavailable || (!account.signedIn && pending?.accountId !== account.id)
                ? t(account.unavailable ? 'settings.harnesses.codexAccount.unavailable' : 'settings.harnesses.codexAccount.signedOut') : null}
            />
            {account.signedIn && !account.unavailable && <CodexAccountMeters {...meters[account.id]} />}
            {pending?.accountId === account.id && loginPanel}
            {pending?.accountId !== account.id && <div className="flex flex-wrap items-center gap-2">
              {account.signedIn ? <>
                <Button variant="ghost" size="sm" className="h-7" disabled={blocked} onClick={() => onSignOut(account.id)}><LogOut data-icon="inline-start" />{t('settings.harnesses.codexAccount.signOut')}</Button>
                {account.unavailable && <Button variant="ghost" size="sm" className="h-7" disabled={blocked} onClick={() => onRemove(account.id)}><Trash2 data-icon="inline-start" />{t('settings.harnesses.codexAccount.removeAccount')}</Button>}
                {!account.isDefault && <Button variant="ghost" size="sm" className="h-7" disabled={blocked || account.unavailable} onClick={() => onSetDefault(account.id)}>
                  <Star data-icon="inline-start" />{t('settings.harnesses.codexAccount.setDefault')}
                </Button>}
                <AccountUsageRefreshButton loading={meters[account.id]?.loading} disabled={blocked || account.unavailable} onClick={() => onRefreshUsage(account.id)} />
              </> : <>
                <Button variant="ghost" size="sm" className="h-7" disabled={blocked} onClick={() => onRemove(account.id)}><Trash2 data-icon="inline-start" />{t('settings.harnesses.codexAccount.removeAccount')}</Button>
                <Button variant="ghost" size="sm" className="h-7" disabled={blocked} onClick={() => onSignIn(account.id)}><LogIn data-icon="inline-start" />{t('common.signInAgain')}</Button>
              </>}
            </div>}
          </ProviderAccountCard>
        ))}
      </ul>}
      {pendingNew && <SettingsCard className="flex min-w-0 flex-col gap-3 px-3 py-2.5">{loginPanel}</SettingsCard>}
      {!pending && <Button variant="ghost" className="h-7 self-start" size="sm" disabled={blocked || loading} onClick={() => onSignIn()}>
        {busy ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Plus data-icon="inline-start" />}
        {t('settings.harnesses.codexAccount.addAccount')}
      </Button>}
    </section>
  )
}
