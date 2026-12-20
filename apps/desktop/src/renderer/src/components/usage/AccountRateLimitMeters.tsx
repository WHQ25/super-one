import { useTranslation } from 'react-i18next'
import type { ClaudeRateLimits, ProviderRateLimits } from '@superone/shared/agent-types'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import { ExtraUsageBar, GroupedWindowBars, InfoRow, ResetGrantsRow } from './provider-usage'

export interface AccountRateLimitMeter {
  loading?: boolean
  limits?: ClaudeRateLimits | ProviderRateLimits | null
  error?: boolean
}

export function AccountRateLimitMeters({ loading, limits, error }: AccountRateLimitMeter) {
  const { t } = useTranslation()
  const credit = limits && 'creditBalanceDollars' in limits ? limits.creditBalanceDollars : undefined
  if (!loading && !error && !limits) return null
  return <div className="flex flex-col gap-2">
    {loading && !limits && <Skeleton className="h-10 w-full" />}
    {(error || limits?.error) && <span className="text-xs text-muted-foreground">{t('resources.providers.accountUsageUnavailable')}</span>}
    {limits && <GroupedWindowBars windows={limits.windows} />}
    {limits?.extraUsage && <ExtraUsageBar extra={limits.extraUsage} />}
    <ResetGrantsRow grants={limits?.resetGrants} />
    {credit != null && <InfoRow label={t('usageGauge.creditBalance')} value={`$${credit.toFixed(2)}`} />}
  </div>
}
