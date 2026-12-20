import { antigravity } from '@/subscriptions/registry'
import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import type { AntigravityAccountSummary } from '@superone/shared/antigravity-auth'
import { DefaultProviderRow, ProviderOptionLabel, SubscriptionAccountOptionLabel } from '@/components/settings/providers/DefaultProviderRow'
import { useSettingsStore } from '@/stores/settings'

export function AntigravityDefaultProviderRow() {
  const { t } = useTranslation()
  const { data, live } = antigravity.useAccounts('local', '', true, 'summary')
  const accounts = live ? data?.accounts ?? [] : []
  const [savingAccount, setSavingAccount] = useState(false)

  const defaultAccount = accounts.find((a) => a.isDefault)
  const accountLabel = (account: AntigravityAccountSummary) =>
    account.label || account.email || (account.isCliDefault ? t('antigravityAuth.cliAccountLabel') : account.id.slice(0, 8))

  const handleAccountSelect = async (accountId: string) => {
    setSavingAccount(true)
    try {
      if (defaultAccount?.id !== accountId) {
        const snapshot = await antigravity.actions.auth({ action: 'setDefault', accountId })
        antigravity.publish('local', snapshot)
        antigravity.notify()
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
