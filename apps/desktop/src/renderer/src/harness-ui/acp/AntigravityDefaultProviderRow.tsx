import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import type { AntigravityAccountSummary } from '@superone/shared/antigravity-auth'
import { DefaultProviderRow, ProviderOptionLabel, SubscriptionAccountOptionLabel } from '@/components/settings/providers/DefaultProviderRow'
import { useSettingsStore } from '@/stores/settings'

export function AntigravityDefaultProviderRow() {
  const { t } = useTranslation()
  const [accounts, setAccounts] = useState<AntigravityAccountSummary[]>([])
  const [savingAccount, setSavingAccount] = useState(false)

  useEffect(() => {
    if (typeof window.app?.antigravityAuth !== 'function') return
    let cancelled = false
    const refresh = () => {
      void window.app.antigravityAuth({ action: 'list' })
        .then((snapshot) => {
          if (!cancelled && Array.isArray(snapshot?.accounts)) {
            setAccounts(snapshot.accounts)
          }
        })
        .catch(() => {})
    }
    refresh()
    window.addEventListener('antigravity-accounts-changed', refresh)
    return () => {
      cancelled = true
      window.removeEventListener('antigravity-accounts-changed', refresh)
    }
  }, [])

  const defaultAccount = accounts.find((a) => a.isDefault)
  const accountLabel = (account: AntigravityAccountSummary) =>
    account.label || account.email || (account.isCliDefault ? t('antigravityAuth.cliAccountLabel') : account.id.slice(0, 8))

  const handleAccountSelect = async (accountId: string) => {
    setSavingAccount(true)
    try {
      if (defaultAccount?.id !== accountId) {
        const snapshot = await window.app.antigravityAuth({ action: 'setDefault', accountId })
        if (Array.isArray(snapshot?.accounts)) setAccounts(snapshot.accounts)
        window.dispatchEvent(new Event('antigravity-accounts-changed'))
      }
      const { bindings, clearBinding } = useSettingsStore.getState()
      if (bindings.some((binding) => binding.consumer === 'chat:antigravity')) {
        await clearBinding('chat:antigravity')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSavingAccount(false)
    }
  }

  return (
    <DefaultProviderRow
      consumer="chat:antigravity"
      title={t('settings.preferences.defaultProvider.label')}
      description={t('settings.preferences.defaultProvider.description')}
      fallback={<ProviderOptionLabel brandKey="antigravity" />}
      disabled={savingAccount}
      fallbackChoices={{
        selectedId: defaultAccount?.id,
        onSelect: (id) => { void handleAccountSelect(id) },
        options: accounts.filter((a) => a.signedIn).map((account) => ({
          id: account.id,
          label: <SubscriptionAccountOptionLabel brandKey="antigravity" name={accountLabel(account)} />,
        })),
      }}
    />
  )
}
