import { useEffect, useMemo, useState } from 'react'
import { CalendarClock, Loader2, Plus, Search, Server, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, WebhookTarget } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { Button } from '@superone/ui/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { cn } from '@superone/ui/lib/utils'
import { listAutomationsForConnection } from '@/lib/automation-client'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'

interface TargetAutomationOption {
  automation: Automation
  environmentId: string
  connectionId: string
  environmentLabel: string
  isHost: boolean
}

function basename(path: string): string {
  const hostPath = parseRemoteProjectKey(path)?.path ?? path
  const parts = hostPath.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? hostPath
}

function slugifyKey(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'default'
}

function targetIdentity(environmentId: string | undefined, automationId: string): string {
  return `${environmentId ?? ''}\0${automationId}`
}

export function WebhookTargetsSection({
  targets,
  automations,
  hostConnectionId = 'local',
  onChange,
}: {
  targets: WebhookTarget[]
  automations: Automation[]
  hostConnectionId?: string
  onChange: (next: WebhookTarget[]) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [remoteState, setRemoteState] = useState<{
    hostConnectionId: string
    fetchedKey: string
    options: TargetAutomationOption[]
  }>({ hostConnectionId, fetchedKey: '', options: [] })
  const environments = useMultiHostSidebarStore((s) => s.environments)

  const hostBucket = useMemo(
    () => environments.find((env) => env.connectionId === hostConnectionId),
    [environments, hostConnectionId],
  )
  const hostEnvironmentId = hostBucket?.environmentId ?? ''

  const envLabelById = useMemo(
    () => new Map(environments.map((env) => [env.environmentId, env.label])),
    [environments],
  )

  const otherConnectedEnvs = useMemo(
    () =>
      environments.filter(
        (env) => env.connectionId !== hostConnectionId && env.connection === 'connected',
      ),
    [environments, hostConnectionId],
  )

  const referencedEnvIds = useMemo(() => {
    const ids = new Set<string>()
    for (const target of targets) {
      if (target.environmentId && target.environmentId !== hostEnvironmentId) {
        ids.add(target.environmentId)
      }
    }
    return ids
  }, [targets, hostEnvironmentId])

  const envsToFetch = useMemo(
    () => (open ? otherConnectedEnvs : otherConnectedEnvs.filter((env) => referencedEnvIds.has(env.environmentId))),
    [open, otherConnectedEnvs, referencedEnvIds],
  )

  const fetchKey = useMemo(
    () =>
      envsToFetch.length === 0
        ? ''
        : `${hostConnectionId}|${envsToFetch.map((e) => `${e.connectionId}:${e.environmentId}`).join(',')}`,
    [hostConnectionId, envsToFetch],
  )

  const loadingRemote = Boolean(fetchKey) && remoteState.fetchedKey !== fetchKey

  useEffect(() => {
    if (!fetchKey) return
    let cancelled = false
    const requestedConnIds = new Set(
      fetchKey
        .slice(hostConnectionId.length + 1)
        .split(',')
        .map((pair) => pair.split(':')[0] ?? '')
        .filter(Boolean),
    )
    const snapshot = useMultiHostSidebarStore
      .getState()
      .environments.filter((env) => requestedConnIds.has(env.connectionId) && env.connection === 'connected')
    void Promise.all(
      snapshot.map(async (env) => {
        const list = await listAutomationsForConnection(env.connectionId).catch(() => [])
        return list.map(
          (automation): TargetAutomationOption => ({
            automation,
            environmentId: env.environmentId,
            connectionId: env.connectionId,
            environmentLabel: env.label,
            isHost: false,
          }),
        )
      }),
    ).then((groups) => {
      if (cancelled) return
      setRemoteState({
        hostConnectionId,
        fetchedKey: fetchKey,
        options: groups.flat(),
      })
    })
    return () => {
      cancelled = true
    }
  }, [fetchKey, hostConnectionId])

  const remoteOptions = useMemo(() => {
    if (remoteState.hostConnectionId !== hostConnectionId) return []
    const connectedIds = new Set(otherConnectedEnvs.map((e) => e.connectionId))
    return remoteState.options.filter((opt) => connectedIds.has(opt.connectionId))
  }, [remoteState, hostConnectionId, otherConnectedEnvs])

  const allOptions = useMemo<TargetAutomationOption[]>(() => {
    const localOptions = automations.map(
      (automation): TargetAutomationOption => ({
        automation,
        environmentId: hostEnvironmentId,
        connectionId: hostConnectionId,
        environmentLabel: hostBucket?.label ?? '',
        isHost: true,
      }),
    )
    return [...localOptions, ...remoteOptions]
  }, [automations, hostBucket?.label, hostConnectionId, hostEnvironmentId, remoteOptions])

  const optionByIdentity = useMemo(() => {
    const map = new Map<string, TargetAutomationOption>()
    for (const opt of allOptions) {
      map.set(targetIdentity(opt.isHost ? '' : opt.environmentId, opt.automation.id), opt)
      if (opt.isHost && opt.environmentId) {
        map.set(targetIdentity(opt.environmentId, opt.automation.id), opt)
      }
    }
    return map
  }, [allOptions])

  const availableOptions = useMemo(() => {
    const boundIds = new Set(
      targets.map((item) => {
        const normalizedEnv =
          item.environmentId && item.environmentId !== hostEnvironmentId ? item.environmentId : ''
        return targetIdentity(normalizedEnv, item.automationId)
      }),
    )
    const q = search.trim().toLowerCase()
    return allOptions
      .filter((opt) => !boundIds.has(targetIdentity(opt.isHost ? '' : opt.environmentId, opt.automation.id)))
      .filter(
        (opt) =>
          !q
          || opt.automation.name.toLowerCase().includes(q)
          || basename(opt.automation.projectPath).toLowerCase().includes(q)
          || opt.environmentLabel.toLowerCase().includes(q),
      )
      .sort(
        (a, b) =>
          Number(b.isHost) - Number(a.isHost)
          || a.environmentLabel.localeCompare(b.environmentLabel)
          || Number(b.automation.enabled) - Number(a.automation.enabled),
      )
  }, [allOptions, hostEnvironmentId, search, targets])

  const showDeviceGroups = otherConnectedEnvs.length > 0

  const buildUniqueKey = (automation: Automation) => {
    const base = slugifyKey(automation.name)
    const existingKeys = new Set(targets.map((item) => item.key))
    let candidate = base
    let i = 2
    while (existingKeys.has(candidate)) {
      candidate = `${base}-${i++}`
    }
    return candidate
  }

  const handleBind = (option: TargetAutomationOption) => {
    const key = buildUniqueKey(option.automation)
    onChange([
      ...targets,
      {
        key,
        automationId: option.automation.id,
        ...(!option.isHost && option.environmentId ? { environmentId: option.environmentId } : {}),
        concurrency: 'skip',
      },
    ])
    setSearch('')
    setOpen(false)
  }

  const handleRemove = (key: string) => {
    onChange(targets.filter((item) => item.key !== key))
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="flex shrink-0 items-center gap-1.5 pr-1 text-xs font-medium text-muted-foreground">
        <CalendarClock className="size-3.5 shrink-0" />
        <span>{t('webhooks.automationsLabel', { defaultValue: 'Automations' })}</span>
      </div>

      {targets.length === 0 ? (
        <span className="text-[11px] text-muted-foreground/70">
          {t('webhooks.noTargetsShort', { defaultValue: 'None' })}
        </span>
      ) : (
        targets.map((target) => {
          const isRemoteTarget = Boolean(target.environmentId && target.environmentId !== hostEnvironmentId)
          const matched = optionByIdentity.get(
            targetIdentity(isRemoteTarget ? target.environmentId : '', target.automationId),
          )
          const deviceLabel = isRemoteTarget
            ? envLabelById.get(target.environmentId!) ?? target.environmentId!
            : null
          return (
            <div
              key={target.key}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-background/60 pl-2 pr-1 py-0.5 text-xs"
            >
              <span className={cn('truncate font-medium', !matched && !isRemoteTarget && 'text-destructive')}>
                {matched?.automation.name ?? target.automationId}
              </span>
              {deviceLabel ? (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px] font-normal text-muted-foreground">
                  <Server className="size-2.5 shrink-0" />
                  <span className="max-w-24 truncate">{deviceLabel}</span>
                </span>
              ) : null}
              <button
                type="button"
                aria-label={t('webhooks.removeAutomation', { defaultValue: 'Remove automation' })}
                title={t('webhooks.removeAutomation', { defaultValue: 'Remove automation' })}
                onClick={() => handleRemove(target.key)}
                className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
              >
                <X className="size-3" />
              </button>
            </div>
          )
        })
      )}

      <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch('') }}>
        <PopoverTrigger asChild>
          <Button
            size="xs"
            variant="ghost"
            aria-label={t('webhooks.addAutomation', { defaultValue: 'Add automation' })}
            className="ml-auto h-6 px-2 text-[11px]"
          >
            <Plus className="size-3" />
            {t('webhooks.addTargetShort', { defaultValue: 'Add' })}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" side="bottom" sideOffset={4} className="w-72 p-0">
          <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-2">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('webhooks.searchAutomations', { defaultValue: 'Search automations…' })}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
            />
            {loadingRemote ? <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" /> : null}
          </div>
          <div className="max-h-56 overflow-y-auto p-1">
            {availableOptions.length === 0 ? (
              <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                {loadingRemote
                  ? t('common.loading')
                  : t('webhooks.noAvailableAutomations', { defaultValue: 'No available automations.' })}
              </div>
            ) : (
              availableOptions.map((opt) => (
                <button
                  key={`${opt.connectionId}:${opt.automation.id}`}
                  type="button"
                  onClick={() => handleBind(opt)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">{opt.automation.name}</div>
                    <div className="flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                      <span className="truncate">{basename(opt.automation.projectPath)}</span>
                      {showDeviceGroups && opt.environmentLabel ? (
                        <span className="shrink-0">· {opt.environmentLabel}</span>
                      ) : null}
                    </div>
                  </div>
                  {!opt.automation.enabled ? (
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t('settings.skills.disabled', { defaultValue: 'Disabled' })}
                    </span>
                  ) : null}
                </button>
              ))
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
