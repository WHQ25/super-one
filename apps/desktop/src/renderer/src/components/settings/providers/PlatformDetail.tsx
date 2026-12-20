import { useCallback, useMemo, useState } from 'react'
import { ChevronDown, Loader2, Pencil, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Input } from '@superone/ui/components/ui/input'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import {
  defaultOverridesForPlan,
  isCustomPlatform,
  type Credential,
  type EndpointOverride,
  type Plan,
  type Platform,
} from '@superone/shared/platform-registry'
import { useSettingsStore } from '@/stores/settings'
import { useIsDark } from '@/hooks/use-is-dark'
import { siteRootOf } from './site-url'
import { ProviderLabel } from '../../ProviderLabel'
import { SettingsSegmentedControl } from '../SettingsSegmentedControl'
import { EndpointConfigSection } from './EndpointConfigSection'
import { OverridesEditor } from './CredentialConfig'
import { CredentialTabs } from './CredentialTabs'
import { PlatformModelsPanel } from './PlatformModelsPanel'
import { ProviderDetailHeader, ProviderDetailTitle } from './ProviderDetailParts'
import { plansByKeyCount } from './plan-order'

function PlanSection({
  platform,
  plan,
  selectedKeyId,
  onSelectKey,
  extraDirty,
  onSaveExtras,
}: {
  platform: Platform
  plan: Plan
  selectedKeyId: string
  onSelectKey: (id: string) => void
  extraDirty?: boolean
  onSaveExtras?: () => Promise<void>
}) {
  const credentials = useSettingsStore((s) => s.credentials)
  const planCreds = useMemo(
    () => credentials.filter((c) => c.platformId === platform.id && c.planId === plan.id),
    [credentials, platform.id, plan.id],
  )
  const takenNames = useMemo(
    () => credentials.filter((c) => c.platformId === platform.id).map((c) => c.name),
    [credentials, platform.id],
  )
  const planDefaults = useMemo(() => defaultOverridesForPlan(plan), [plan])
  const [adding, setAdding] = useState(planCreds.length === 0)
  const [pendingOverrides, setPendingOverrides] = useState<Record<string, EndpointOverride>>(planDefaults)
  const activeKeyId = planCreds.some((c) => c.id === selectedKeyId) ? selectedKeyId : (planCreds[0]?.id ?? '')

  const closeAdd = useCallback(() => {
    setAdding(false)
    setPendingOverrides(planDefaults)
  }, [planDefaults])

  return (
    <>
      <CredentialTabs
        platformId={platform.id}
        platform={platform}
        plan={plan}
        planCreds={planCreds}
        takenNames={takenNames}
        selectedKeyId={activeKeyId}
        onSelectKey={onSelectKey}
        adding={adding}
        onStartAdd={() => setAdding(true)}
        onDoneAdd={closeAdd}
        pendingOverrides={pendingOverrides}
        extraDirty={extraDirty}
        onSaveExtras={onSaveExtras}
      />
      <div className="rounded-lg border border-border p-3">
        <PlatformModelsPanel
          platform={platform}
          plan={plan}
          selectedKeyId={activeKeyId}
        />
      </div>
      <AdvancedConfigSection
        platform={platform}
        plan={plan}
        planCreds={planCreds}
        selectedKeyId={activeKeyId}
        pending={adding || planCreds.length === 0}
        pendingOverrides={pendingOverrides}
        onPendingOverridesChange={setPendingOverrides}
      />
    </>
  )
}

function AdvancedConfigSection({
  platform,
  plan,
  planCreds,
  selectedKeyId,
  pending,
  pendingOverrides,
  onPendingOverridesChange,
}: {
  platform: Platform
  plan: Plan
  planCreds: Credential[]
  selectedKeyId: string
  pending: boolean
  pendingOverrides: Record<string, EndpointOverride>
  onPendingOverridesChange: (v: Record<string, EndpointOverride>) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selected = planCreds.find((c) => c.id === selectedKeyId) ?? planCreds[0]

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-between gap-3 text-left"
      >
        <span className="text-sm font-semibold">{t('resources.providers.advanced')}</span>
        <ChevronDown className={cn('size-4 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      {open &&
        (pending ? (
          <div className="flex flex-col gap-4 rounded-md border border-border bg-muted/30 p-3">
            <OverridesEditor
              platform={platform}
              plan={plan}
              siteRoot={plan.baseUrl}
              value={pendingOverrides}
              onChange={onPendingOverridesChange}
            />
          </div>
        ) : (
          <EndpointConfigSection
            key={`${selected?.id ?? 'no-key'}:${(selected?.endpoints ?? []).map((e) => e.baseUrl).join('|')}`}
            platform={platform}
            plan={plan}
            credential={selected}
          />
        ))}
    </div>
  )
}

export function PlatformDetail({ platform }: { platform: Platform }) {
  const { t } = useTranslation()
  const credentials = useSettingsStore((s) => s.credentials)
  const deleteCustomPlatform = useSettingsStore((s) => s.deleteCustomPlatform)
  const updateCustomPlatform = useSettingsStore((s) => s.updateCustomPlatform)
  const isDark = useIsDark()
  const isCustom = isCustomPlatform(platform)
  const orderedPlans = useMemo(() => plansByKeyCount(platform, credentials), [platform, credentials])
  const [planId, setPlanId] = useState(() => orderedPlans[0]?.id ?? '')
  const selectedPlan = orderedPlans.find((p) => p.id === planId) ?? orderedPlans[0]
  const [selectedKeyId, setSelectedKeyId] = useState('')
  const [editingName, setEditingName] = useState(false)
  const [iconBusy, setIconBusy] = useState(false)
  const [name, setName] = useState(platform.name)
  const [storedName, setStoredName] = useState(platform.name)
  if (platform.name !== storedName) {
    setStoredName(platform.name)
    setName(platform.name)
  }
  const nameDirty = name.trim() !== '' && name.trim() !== platform.name
  const iconSourceUrl = useMemo(() => {
    if (!selectedPlan) return ''
    const cred =
      credentials.find((c) => c.id === selectedKeyId) ??
      credentials.find((c) => c.platformId === platform.id && c.planId === selectedPlan.id)
    return siteRootOf(cred?.baseUrl || selectedPlan.baseUrl)
  }, [credentials, selectedKeyId, platform.id, selectedPlan])

  const commitName = useCallback(async () => {
    const next = name.trim()
    if (!next) {
      setName(platform.name)
      setEditingName(false)
      return
    }
    if (next !== platform.name) {
      await updateCustomPlatform({ ...platform, name: next })
    }
    setEditingName(false)
  }, [name, platform, updateCustomPlatform])

  const startEditName = useCallback(() => {
    setName(platform.name)
    setEditingName(true)
  }, [platform.name])

  const cancelEditName = useCallback(() => {
    setName(platform.name)
    setEditingName(false)
  }, [platform.name])

  const refreshIcon = useCallback(async () => {
    if (!iconSourceUrl || iconBusy) return
    setIconBusy(true)
    try {
      const identity = await window.app.resolveSiteIdentity(iconSourceUrl, isDark, true)
      if (identity.icon && identity.icon !== platform.icon) {
        await updateCustomPlatform({ ...platform, icon: identity.icon })
      }
    } finally {
      setIconBusy(false)
    }
  }, [iconSourceUrl, iconBusy, isDark, platform, updateCustomPlatform])

  const iconButton = (
    <button
      type="button"
      className="shrink-0 cursor-pointer rounded-sm outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
      onClick={() => void refreshIcon()}
      disabled={iconBusy || !iconSourceUrl}
      title={t('resources.providers.refreshIcon')}
      aria-label={t('resources.providers.refreshIcon')}
    >
      {iconBusy ? (
        <Loader2 className="size-8 animate-spin text-muted-foreground" />
      ) : (
        <ProviderLabel brandKey={platform.brand} fallback={platform.name} icon={platform.icon} iconOnly size={32} />
      )}
    </button>
  )

  const planSwitcher = orderedPlans.length > 1 && selectedPlan && (
    <SettingsSegmentedControl
      label={t('resources.providers.accountPlan')}
      value={selectedPlan.id}
      options={orderedPlans.map((plan) => ({ value: plan.id, label: plan.name }))}
      onChange={(id) => {
        setPlanId(id)
        setSelectedKeyId('')
      }}
    />
  )

  return (
    <div className="flex flex-col gap-4">
      <ProviderDetailHeader
        leading={
          isCustom ? (
            <>
              {iconButton}
              {editingName ? (
                <Input
                  className="h-8 min-w-0 flex-1"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') cancelEditName()
                  }}
                  placeholder={t('resources.providers.platformName')}
                  aria-label={t('resources.providers.platformName')}
                  autoFocus
                />
              ) : (
                <ProviderDetailTitle>{platform.name}</ProviderDetailTitle>
              )}
              {!editingName && (
                <IconButton size="sm" tooltip={t('common.edit')} onClick={startEditName}>
                  <Pencil />
                </IconButton>
              )}
            </>
          ) : (
            <>
              <ProviderLabel brandKey={platform.brand} fallback={platform.name} icon={platform.icon} iconOnly size={32} />
              <ProviderDetailTitle>{platform.name}</ProviderDetailTitle>
            </>
          )
        }
        actions={
          (planSwitcher || isCustom) && (
            <>
              {planSwitcher}
              {isCustom && (
                <IconButton size="md" variant="destructive" tooltip={t('common.delete')} onClick={() => void deleteCustomPlatform(platform.id)}>
                  <Trash2 />
                </IconButton>
              )}
            </>
          )
        }
        description={selectedPlan?.description ?? platform.description}
      />

      {selectedPlan && (
        <PlanSection
          key={selectedPlan.id}
          platform={platform}
          plan={selectedPlan}
          selectedKeyId={selectedKeyId}
          onSelectKey={setSelectedKeyId}
          extraDirty={isCustom && nameDirty}
          onSaveExtras={isCustom ? commitName : undefined}
        />
      )}
    </div>
  )
}
