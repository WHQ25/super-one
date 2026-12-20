import { useEffect } from 'react'
import { codexProjectForScope } from '@/lib/provider-host'
import { selectSettingsProjectPath, useAppStore } from '@/stores/app'
import { useSettingsStore } from '@/stores/settings'
import { useCatalogVersion } from '@/subscriptions/accounts'
import { subscriptions } from '@/subscriptions/registry'

export function useSubscriptionStatus(): Record<string, number> {
  const scope = useSettingsStore(s => s.providerScope)
  const path = codexProjectForScope(useAppStore(selectSettingsProjectPath), scope)
  useCatalogVersion()
  useEffect(() => {
    const observers = subscriptions.map(source => source.projectScoped && !path
      ? undefined : source.observe(scope, path ?? '', 'summary'))
    return () => observers.forEach(dispose => dispose?.())
  }, [path, scope])
  return Object.fromEntries(subscriptions.map(source => [source.platformId, source.accountCount(scope)]))
}
