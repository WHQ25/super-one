import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@superone/ui/components/ui/badge'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { isCustomPlatform, type Platform } from '@superone/shared/platform-registry'
import { useSettingsStore } from '@/stores/settings'
import { useAppStore } from '@/stores/app'
import { platformsByBrand } from '@/lib/provider-resolve'
import { OfficialProviderPanel } from '../providers/OfficialProviderPanel'
import { PlatformDetail } from '../providers/PlatformDetail'
import { subscriptionsByPlatform } from '@/subscriptions/registry'
import { useSubscriptionStatus } from '../providers/useSubscriptionStatus'
import { ProviderLabel } from '../../ProviderLabel'
import { SettingsNavGroup, SettingsNavItem } from '../SettingsNav'
import { CustomPlatformForm } from '../providers/CustomPlatformForm'

const BRAND_POPULARITY = [
  'anthropic',
  'openai',
  'gemini',
  'elevenlabs',
  'deepseek',
  'zhipu',
  'zai',
  'kimi',
  'moonshot',
  'openrouter',
  'bedrock',
  'vertexai',
  'minimax',
  'bailian',
  'volcengine',
  'siliconcloud',
  'modelscope',
  'xiaomimimo',
  'nvidia',
  'kwaikat',
  'longcat',
]

function brandRank(brand: string): number {
  const i = BRAND_POPULARITY.indexOf(brand)
  return i === -1 ? BRAND_POPULARITY.length : i
}

function platformVariantLabel(platform: Platform, all: Platform[]): string | null {
  if (isCustomPlatform(platform)) return null
  return all.filter((p) => p.brand === platform.brand).length > 1 ? platform.name : null
}

function isOfficial(platform: Platform): boolean {
  return subscriptionsByPlatform.has(platform.id)
}

export function ProvidersPage() {
  const { t } = useTranslation()
  const platforms = useSettingsStore((s) => s.platforms)
  const credentials = useSettingsStore((s) => s.credentials)
  const fetchProviderData = useSettingsStore((s) => s.fetchProviderData)
  const providerScope = useSettingsStore((s) => s.providerScope)
  const providersFocusId = useAppStore((s) => s.providersFocusId)
  const [selectedId, setSelectedId] = useState<string | null>(() => useAppStore.getState().providersFocusId)
  const [adding, setAdding] = useState(false)

  const [appliedFocusId, setAppliedFocusId] = useState<string | null>(providersFocusId)
  if (appliedFocusId !== providersFocusId) {
    setAppliedFocusId(providersFocusId)
    if (providersFocusId) {
      setSelectedId(providersFocusId)
      setAdding(false)
    }
  }
  useEffect(() => {
    if (providersFocusId) useAppStore.setState({ providersFocusId: null })
  }, [providersFocusId])

  useEffect(() => { void fetchProviderData() }, [fetchProviderData, providerScope])

  const selectPlatform = useCallback((id: string) => {
    setSelectedId(id)
    setAdding(false)
  }, [])

  const subscriptionCounts = useSubscriptionStatus()
  const visiblePlatforms = useMemo(
    () => platforms.filter(p => subscriptionsByPlatform.get(p.id)?.supported(providerScope) ?? true),
    [platforms, providerScope],
  )
  const officials = visiblePlatforms.filter(isOfficial)
  const rest = visiblePlatforms.filter((p) => !isOfficial(p))
  const brandGroups = useMemo(
    () => [...platformsByBrand(rest)].sort((a, b) => brandRank(a.brand) - brandRank(b.brand)),
    [rest],
  )
  const credCount = useCallback(
    (platformId: string) => credentials.filter((c) => c.platformId === platformId).length,
    [credentials],
  )

  const isEnabled = useCallback(
    (p: Platform): boolean => {
      if (isOfficial(p)) return (subscriptionCounts[p.id] ?? 0) > 0
      return credCount(p.id) > 0
    },
    [subscriptionCounts, credCount],
  )
  const orderedApiPlatforms = useMemo(
    () => brandGroups.flatMap((g) => g.platforms),
    [brandGroups],
  )
  const enabledSubscriptions = officials.filter(isEnabled)
  const enabledApiPlatforms = orderedApiPlatforms.filter(isEnabled)
  const disabledPlatforms = [...officials, ...orderedApiPlatforms].filter((p) => !isEnabled(p))

  const selected = visiblePlatforms.find((p) => p.id === selectedId) ?? null

  const renderRow = (p: Platform, dimmed: boolean) => {
    const official = isOfficial(p)
    const count = official ? (subscriptionCounts[p.id] ?? 0) : credCount(p.id)
    const variantLabel = platformVariantLabel(p, visiblePlatforms)
    const trailing = count > 0
      ? t(official ? 'resources.providers.accountCount' : 'resources.providers.keyCount', { count })
      : undefined
    return (
      <SettingsNavItem
        key={p.id}
        size="lg"
        selected={selectedId === p.id}
        dimmed={dimmed}
        title={p.name}
        onClick={() => selectPlatform(p.id)}
        trailing={trailing}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="flex min-w-0 items-center overflow-hidden">
            <ProviderLabel brandKey={p.brand} fallback={p.name} icon={p.icon} combine size={24} />
          </span>
          {variantLabel && (
            <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[9px] font-normal">
              {variantLabel}
            </Badge>
          )}
        </span>
      </SettingsNavItem>
    )
  }

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-72 shrink-0 flex-col overflow-y-auto border-r border-border px-2.5 py-3">
        <div className="flex min-h-7 items-center justify-between gap-2 pr-0.5 pl-2">
          <h2 className="text-lg font-semibold">{t('resources.providers.title')}</h2>
          <IconButton
            size="sm"
            tooltip={t('resources.providers.addCustom')}
            onClick={() => { setAdding(true); setSelectedId(null) }}
          >
            <Plus />
          </IconButton>
        </div>

        {enabledSubscriptions.length > 0 && (
          <SettingsNavGroup label={t('resources.providers.subscriptions')}>
            {enabledSubscriptions.map((p) => renderRow(p, false))}
          </SettingsNavGroup>
        )}

        {enabledApiPlatforms.length > 0 && (
          <SettingsNavGroup label={t('resources.providers.apiPlatforms')}>
            {enabledApiPlatforms.map((p) => renderRow(p, false))}
          </SettingsNavGroup>
        )}

        {disabledPlatforms.length > 0 && (
          <SettingsNavGroup label={t('resources.providers.disabled')}>
            {disabledPlatforms.map((p) => renderRow(p, true))}
          </SettingsNavGroup>
        )}
      </div>

      <div className="min-w-0 flex-1 overflow-y-auto">
        {adding || selected ? (
          <div className="px-7 pt-5 pb-8">
            <div className="mx-auto max-w-3xl">
              {adding ? (
                <CustomPlatformForm onDone={(id) => { setAdding(false); if (id) setSelectedId(id) }} />
              ) : selected && isOfficial(selected) ? (
                <OfficialProviderPanel platformId={selected.id} />
              ) : selected ? (
                <PlatformDetail key={selected.id} platform={selected} />
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center px-7">
            <p className="text-sm text-muted-foreground">{t('resources.providers.selectHint')}</p>
          </div>
        )}
      </div>
    </div>
  )
}
