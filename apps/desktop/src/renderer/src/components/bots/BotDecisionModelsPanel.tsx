import { useEffect, useMemo, useState } from 'react'
import { Check, Plus, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable'
import type { BotDecisionModel } from '@superone/shared/bot'
import type { Credential, Platform } from '@superone/shared/platform-registry'
import { Button } from '@superone/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'
import { ProviderOptionLabel } from '@/components/settings/providers/DefaultProviderRow'
import { decisionModelGroups, providerDisplayForCredential } from '@/lib/provider-resolve'
import { BotSortableRow, useVerticalSortSensors } from './BotSortableRow'

const P = 'settings.bots'

export interface BotDecisionProviderData {
  platforms: Platform[]
  credentials: Credential[]
}

export interface BotDecisionModelsPanelProps {
  primary?: BotDecisionModel
  extras?: BotDecisionModel[]
  providers?: BotDecisionProviderData
  loading?: boolean
  disabled?: boolean
  onChange: (next: { decisionModel?: BotDecisionModel; decisionModels?: BotDecisionModel[] }) => void
}

function modelKey(model: BotDecisionModel): string {
  return `${model.credentialId}:${model.modelId}`
}

export function collectDecisionModels(primary?: BotDecisionModel, extras: BotDecisionModel[] = []): BotDecisionModel[] {
  const list: BotDecisionModel[] = []
  const seen = new Set<string>()
  for (const item of [primary, ...extras]) {
    if (!item) continue
    const key = modelKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    list.push(item)
  }
  return list
}

export function useDecisionProviders(override?: BotDecisionProviderData): BotDecisionProviderData & { loading: boolean } {
  const [loaded, setLoaded] = useState<BotDecisionProviderData>({ platforms: [], credentials: [] })
  const [loading, setLoading] = useState(!override)

  useEffect(() => {
    if (override) return
    let alive = true
    const listPlatforms = window.app?.listPlatforms
    const listCredentials = window.app?.listCredentials
    if (!listPlatforms || !listCredentials) return
    void Promise.all([listPlatforms(), listCredentials()])
      .then(([platforms, credentials]) => {
        if (!alive) return
        setLoaded({
          platforms: Array.isArray(platforms) ? platforms : [],
          credentials: Array.isArray(credentials) ? credentials : [],
        })
      })
      .catch(() => {
        if (!alive) return
        setLoaded({ platforms: [], credentials: [] })
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [override])

  if (override) return { ...override, loading: false }
  if (!window.app?.listPlatforms || !window.app?.listCredentials) return { ...loaded, loading: false }
  return { ...loaded, loading }
}

export function BotDecisionModelAddMenu({
  primary,
  extras = [],
  providers: providerData,
  disabled = false,
  onChange,
}: {
  primary?: BotDecisionModel
  extras?: BotDecisionModel[]
  providers: BotDecisionProviderData
  disabled?: boolean
  onChange: (next: { decisionModel?: BotDecisionModel; decisionModels?: BotDecisionModel[] }) => void
}) {
  const { t } = useTranslation()
  const groups = useMemo(
    () => decisionModelGroups(providerData.platforms, providerData.credentials),
    [providerData.platforms, providerData.credentials],
  )
  const keysPerPlatform = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of groups) {
      counts.set(group.credential.platformId, (counts.get(group.credential.platformId) ?? 0) + 1)
    }
    return counts
  }, [groups])
  const allModels = useMemo(() => collectDecisionModels(primary, extras), [primary, extras])
  const configuredKeys = useMemo(() => new Set(allModels.map(modelKey)), [allModels])

  const addModel = (model: BotDecisionModel) => {
    if (configuredKeys.has(modelKey(model))) return
    if (!primary) {
      onChange({ decisionModel: model, decisionModels: extras.length ? extras : undefined })
    } else {
      onChange({ decisionModel: primary, decisionModels: [...extras, model] })
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          title={t(`${P}.addDecisionModel`)}
          aria-label={t(`${P}.addDecisionModel`)}
          className="size-6 px-0 text-muted-foreground hover:text-foreground"
        >
          <Plus className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 w-64 overflow-y-auto">
        {groups.length === 0 ? (
          <div className="px-2 py-1.5 text-xs leading-snug text-muted-foreground">
            {t(`${P}.fields.decisionModelEmpty`)}
          </div>
        ) : groups.map((group, idx) => {
          const display = providerDisplayForCredential(providerData.platforms, group.credential)
          return (
            <DropdownMenuGroup key={group.credential.id}>
              {idx > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                <ProviderOptionLabel
                  brandKey={display.brand}
                  name={display.name}
                  icon={display.icon}
                  keyName={(keysPerPlatform.get(group.credential.platformId) ?? 0) > 1 ? group.credential.name : undefined}
                />
              </DropdownMenuLabel>
              {group.models.map((model) => {
                const entry = { credentialId: group.credential.id, modelId: model.id }
                const added = configuredKeys.has(modelKey(entry))
                return (
                  <DropdownMenuItem
                    key={model.id}
                    disabled={added}
                    onSelect={() => addModel(entry)}
                  >
                    <span className="flex-1 truncate">{model.name}</span>
                    {added && <Check className="size-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuGroup>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function BotDecisionModelsPanel({
  primary,
  extras = [],
  providers: override,
  loading: loadingOverride,
  disabled = false,
  onChange,
}: BotDecisionModelsPanelProps) {
  const { t } = useTranslation()
  const resolved = useDecisionProviders(override)
  const platforms = override ? override.platforms : resolved.platforms
  const credentials = override ? override.credentials : resolved.credentials
  const loading = loadingOverride ?? resolved.loading
  const sensors = useVerticalSortSensors()
  const groups = useMemo(() => decisionModelGroups(platforms, credentials), [platforms, credentials])
  const allModels = useMemo(() => collectDecisionModels(primary, extras), [primary, extras])
  const sortableIds = useMemo(() => allModels.map(modelKey), [allModels])

  const resolveDisplay = (entry: BotDecisionModel) => {
    for (const group of groups) {
      if (group.credential.id !== entry.credentialId) continue
      const model = group.models.find((item) => item.id === entry.modelId)
      if (model) {
        return {
          name: model.name,
          display: providerDisplayForCredential(platforms, group.credential),
          unavailable: false,
        }
      }
    }
    return {
      name: loading ? entry.modelId : t(`${P}.fields.decisionModelUnavailable`, { model: entry.modelId }),
      display: null,
      unavailable: !loading,
    }
  }

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const oldIndex = sortableIds.indexOf(String(active.id))
    const newIndex = sortableIds.indexOf(String(over.id))
    if (oldIndex === -1 || newIndex === -1) return
    const [nextPrimary, ...nextExtras] = arrayMove(allModels, oldIndex, newIndex)
    onChange({
      decisionModel: nextPrimary,
      decisionModels: nextExtras.length > 0 ? nextExtras : undefined,
    })
  }

  const removeModel = (target: BotDecisionModel) => {
    const targetKey = modelKey(target)
    const remaining = allModels.filter((entry) => modelKey(entry) !== targetKey)
    if (remaining.length === 0) {
      onChange({ decisionModel: undefined, decisionModels: undefined })
      return
    }
    const [nextPrimary, ...nextExtras] = remaining
    onChange({
      decisionModel: nextPrimary,
      decisionModels: nextExtras.length > 0 ? nextExtras : undefined,
    })
  }

  if (allModels.length === 0) {
    return (
      <div className="text-xs">
        <p className="px-3 py-2 text-muted-foreground">{t(`${P}.fields.decisionModelOff`)}</p>
      </div>
    )
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
        <div className="divide-y divide-border/60 text-xs">
          {allModels.map((model, index) => {
            const info = resolveDisplay(model)
            const key = modelKey(model)
            const isDefault = index === 0
            return (
              <BotSortableRow
                key={key}
                id={key}
                disabled={disabled}
                showHandle={allModels.length > 1}
                handleLabel={t('settings.harnesses.dragHandle')}
                defaultLabel={isDefault ? t(`${P}.defaultRuntime`) : undefined}
                className="justify-between gap-1.5 px-2.5 py-1.5"
                data-decision-model-row={key}
                data-decision-default={isDefault ? key : undefined}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {info.display?.icon ? (
                    <img src={info.display.icon} alt="" className="size-3.5 shrink-0 rounded-sm object-contain" />
                  ) : (
                    <span className="size-2 shrink-0 rounded-full bg-muted-foreground/50" />
                  )}
                  <span className={cn('min-w-0 truncate font-medium', info.unavailable ? 'text-muted-foreground' : 'text-foreground')}>
                    {info.name}
                  </span>
                  {info.display && (
                    <span className="shrink-0 truncate text-muted-foreground">{info.display.name}</span>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  title={t('common.remove')}
                  aria-label={t('common.remove')}
                  onClick={() => removeModel(model)}
                  className="size-6 shrink-0 px-0 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </BotSortableRow>
            )
          })}
        </div>
      </SortableContext>
    </DndContext>
  )
}
