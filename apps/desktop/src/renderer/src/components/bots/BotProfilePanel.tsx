import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, ChevronDown, Download, Loader2, MoreHorizontal, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import { Input } from '@superone/ui/components/ui/input'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import type { PermissionMode, SandboxMode, SessionAgentLaunchSettings, SessionAgentProfile } from '@superone/shared/agent-types'
import { acpAgentIdForHarness, isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { HARNESS_PROFILE_OPTIONS } from '@superone/shared/agent-launch-options'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import {
  BOT_HARNESS_IDS,
  botRuntimeOnHarness,
  type BotAvatar as BotAvatarValue,
  type BotComputer,
  type BotProject,
  type BotSummary,
} from '@superone/shared/bot'
import type { BotNamedRuntimeConfig } from '@superone/shared/bot-program'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { isEnvironment } from '@superone/shared/environment/client-view'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { roomsEndedWithout } from '@superone/shared/bot-rooms'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { BotMascotAvatar, resolveBotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { BotAvatarPicker } from './BotAvatarPicker'
import { BotDeleteDataOption } from './BotDeleteDataOption'
import { botPauseMessage } from './bot-pause'
import { resolveHarnessControls } from '@/harness-ui/controls'
import { LaunchBarDivider, LaunchSettingsBar } from '@/components/chat/launch-settings-bar'
import { BotHarnessSelect } from './BotHarnessSelect'
import { BotDecisionModelAddMenu, BotDecisionModelsPanel, useDecisionProviders } from './BotDecisionModelsPanel'
import { BotSortableRow, useVerticalSortSensors } from './BotSortableRow'
import { BotProjectsEditor } from './BotProjectsEditor'
import { BotAccessPanel } from './BotAccessPanel'
import { BotSandboxPanel } from './BotSandboxPanel'
import { BotToolsPanel } from './BotToolsPanel'

const P = 'settings.bots'
const DEFAULT_RUNTIME_SORT_ID = '__default__'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function mergeFastOption(
  current: BotSummary['spec']['runtime']['options'],
  fastMode: boolean | undefined,
): BotSummary['spec']['runtime']['options'] {
  if (fastMode === undefined) return current
  const next = { ...current }
  if (fastMode) next.fastMode = true
  else delete next.fastMode
  return Object.keys(next).length > 0 ? next : undefined
}

function runtimeFromNamed(entry: BotNamedRuntimeConfig): BotSummary['spec']['runtime'] {
  const nextAcpId = isAcpProtocolHarness(entry.harnessId) ? acpAgentIdForHarness(entry.harnessId) : undefined
  const offeredModes = HARNESS_LAUNCH_OPTIONS[entry.harnessId].permissionModes
  const offeredSandbox = HARNESS_LAUNCH_OPTIONS[entry.harnessId].sandboxModes
  return {
    harnessId: entry.harnessId,
    ...(nextAcpId ? { acpAgentId: nextAcpId } : {}),
    ...(entry.providerId ? { apiProviderId: entry.providerId } : {}),
    ...(entry.model ? { model: entry.model } : {}),
    ...(entry.effort ? { effort: entry.effort } : {}),
    ...(entry.options ? { options: entry.options } : {}),
    ...(entry.serviceTier !== undefined ? { serviceTier: entry.serviceTier } : {}),
    ...(entry.permissionMode && offeredModes.includes(entry.permissionMode as PermissionMode)
      ? { permissionMode: entry.permissionMode as PermissionMode }
      : {}),
    ...(entry.sandboxMode && offeredSandbox.includes(entry.sandboxMode as SandboxMode)
      ? { sandboxMode: entry.sandboxMode as SandboxMode }
      : {}),
  }
}

function namedFromRuntime(runtime: BotSummary['spec']['runtime']): BotNamedRuntimeConfig {
  return {
    id: `rt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    label: HARNESS_CAPABILITIES[runtime.harnessId]?.displayName ?? runtime.harnessId,
    harnessId: runtime.harnessId as BotNamedRuntimeConfig['harnessId'],
    ...(runtime.apiProviderId ? { providerId: runtime.apiProviderId } : {}),
    ...(runtime.model ? { model: runtime.model } : {}),
    ...(runtime.effort ? { effort: runtime.effort } : {}),
    ...(runtime.options ? { options: runtime.options } : {}),
    ...(runtime.serviceTier !== undefined ? { serviceTier: runtime.serviceTier } : {}),
    ...(runtime.permissionMode ? { permissionMode: runtime.permissionMode } : {}),
    ...(runtime.sandboxMode ? { sandboxMode: runtime.sandboxMode } : {}),
    enabled: true,
  }
}

export interface BotProfilePanelProps {
  botId: string
  api?: BotManagementAPI
  onClose?: () => void
  onTitleChange?: (name: string) => void
  onOpenSession?: (projectPath: string, sessionId: string) => void | Promise<void>
}

function DefinitionRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 px-3 py-1.5 text-xs">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 whitespace-pre-line break-words text-right text-foreground">{value}</span>
    </div>
  )
}

function CheckoutsRow({ api, botId, label, empty }: { api: BotManagementAPI; botId: string; label: string; empty: string }) {
  const [paths, setPaths] = useState<string[] | null>(null)
  useEffect(() => {
    let alive = true
    void api.checkouts(botId).then((value) => { if (alive) setPaths(value) }).catch(() => { if (alive) setPaths([]) })
    return () => { alive = false }
  }, [api, botId])
  return <DefinitionRow label={label} value={paths === null ? '…' : paths.length ? paths.join('\n') : empty} />
}

function ProfileSection({
  title,
  description,
  collapsible = false,
  defaultOpen = true,
  action,
  children,
}: {
  title: string
  description?: string
  collapsible?: boolean
  defaultOpen?: boolean
  action?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="overflow-hidden rounded-lg border border-border/60 bg-muted/25">
      {collapsible ? (
        <div className="flex w-full items-center justify-between gap-2 px-3 py-1.5 transition-colors hover:bg-muted/40">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((current) => !current)}
            className="min-w-0 flex-1 py-0.5 text-left"
          >
            <h3 className="text-xs font-semibold text-foreground">{title}</h3>
            {description && open && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{description}</p>}
          </button>
          <div className="flex shrink-0 items-center gap-0.5">
            {action}
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={() => setOpen((current) => !current)}
              className="inline-flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', !open && '-rotate-90')} />
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-foreground">{title}</h3>
            {description && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{description}</p>}
          </div>
          {action && <div className="flex shrink-0 items-center gap-0.5">{action}</div>}
        </div>
      )}
      {(!collapsible || open) && (
        <div className="border-t border-border/60">
          {children}
        </div>
      )}
    </section>
  )
}

function findProfileForHarness(
  profiles: SessionAgentProfile[],
  harnessId: BotSummary['harnessId'],
  acpAgentId?: string | null,
): SessionAgentProfile | undefined {
  return profiles.find((p) => (
    p.harnessId === harnessId && (acpAgentId ? p.acpAgentId === acpAgentId : !p.acpAgentId)
  )) ?? profiles.find((p) => p.harnessId === harnessId)
}

function BotSystemTwoBar({
  harnessId,
  acpAgentId,
  computer,
  profiles,
  apiProviderId,
  model,
  effort,
  options,
  serviceTier,
  permissionMode,
  sandboxMode,
  disabled,
  onHarnessSelect,
  onSettingsChange,
}: {
  harnessId: BotSummary['harnessId']
  acpAgentId?: string | null
  computer: BotComputer
  profiles: SessionAgentProfile[]
  apiProviderId?: string | null
  model?: string
  effort?: string
  options?: BotSummary['spec']['runtime']['options']
  serviceTier?: string | null
  permissionMode?: PermissionMode
  sandboxMode?: SandboxMode
  disabled: boolean
  onHarnessSelect: (next: { harnessId: BotSummary['harnessId']; acpAgentId?: string }) => void
  onSettingsChange: (patch: SessionAgentLaunchSettings) => void
}) {
  const resolved = resolveHarnessControls(harnessId, { acpAgentId })
  const LaunchModelControl = resolved?.controls.LaunchModelControl
  const profile = findProfileForHarness(profiles, harnessId, acpAgentId)

  return (
    <LaunchSettingsBar
      harnessId={harnessId}
      settings={{ permissionMode, sandboxMode }}
      onChange={onSettingsChange}
      offerSandbox={computer.kind === 'host'}
      className="min-w-0 flex-1 border-0 bg-transparent p-0"
    >
      <BotHarnessSelect
        variant="bar"
        harnessId={harnessId}
        acpAgentId={acpAgentId ?? undefined}
        computer={computer}
        disabled={disabled}
        onSelect={onHarnessSelect}
      />
      {LaunchModelControl && (
        <>
          <LaunchBarDivider />
          <LaunchModelControl
            profile={profile}
            catalog={computer.kind === 'host' && typeof window.app?.listPlatforms === 'function' ? 'local' : 'profile'}
            acpAgentId={acpAgentId}
            apiProviderId={apiProviderId}
            model={model}
            effort={effort}
            offerFastMode
            offerPersistentEffort
            fastMode={options?.fastMode}
            serviceTier={serviceTier}
            onChange={onSettingsChange}
          />
        </>
      )}
    </LaunchSettingsBar>
  )
}

export function BotProfilePanel({ botId, api = window.app.bots, onClose, onTitleChange, onOpenSession }: BotProfilePanelProps) {
  const { t } = useTranslation()
  const [bots, setBots] = useState<BotSummary[]>([])
  const [profiles, setProfiles] = useState<SessionAgentProfile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteData, setDeleteData] = useState(false)
  const [endedRooms, setEndedRooms] = useState<string[]>([])
  const [editing, setEditing] = useState<{ name: string; description: string; avatar: BotAvatarValue } | null>(null)
  const [remoteLabels, setRemoteLabels] = useState<Record<string, string>>({})
  const decisionProviders = useDecisionProviders()
  const sortSensors = useVerticalSortSensors()
  const revision = useRef(0)

  const fetchBots = useCallback(async () => {
    const current = ++revision.current
    try {
      const rows = await api.list()
      if (revision.current !== current) return
      setBots(rows)
    } catch (err) {
      if (revision.current === current) setError(message(err))
    } finally {
      if (revision.current === current) setLoading(false)
    }
  }, [api])
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    setError('')
    await fetchBots()
  }, [fetchBots])

  // Another API starts over in the loading state during render; the effect then fetches.
  const [listFor, setListFor] = useState(api)
  if (listFor !== api) {
    setListFor(api)
    setLoading(true)
    setError('')
  }
  useEffect(() => {
    const revisions = revision
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetchBots sets state only after awaiting the list
    void fetchBots()
    const stop = api.onChanged(() => { void load(true) })
    return () => { ++revisions.current; stop() }
  }, [api, fetchBots, load])

  useEffect(() => {
    if (!api.agentProfiles) return
    let alive = true
    void api.agentProfiles()
      .then((list) => { if (alive && Array.isArray(list)) setProfiles(list) })
      .catch(() => {})
    return () => { alive = false }
  }, [api])

  const remoteEnvId = bots.find((row) => row.id === botId)?.spec.computer.kind === 'remote'
    ? (bots.find((row) => row.id === botId)?.spec.computer as { kind: 'remote'; environmentId: string }).environmentId
    : undefined

  useEffect(() => {
    if (!remoteEnvId) return
    let alive = true
    window.environment?.listItems?.()
      .then((items) => {
        if (!alive || !Array.isArray(items)) return
        const match = items.find((item) => isEnvironment(item, remoteEnvId))
        if (match?.label) setRemoteLabels((prev) => ({ ...prev, [remoteEnvId]: match.label }))
      })
      .catch(() => {})
    return () => { alive = false }
  }, [remoteEnvId])

  const bot = bots.find((row) => row.id === botId) ?? null
  const main = bots.find((row) => row.isMain) ?? null

  useEffect(() => {
    if (bot?.name) onTitleChange?.(bot.name)
  }, [bot?.name, onTitleChange])

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } catch (err) {
      toast.error(message(err))
    } finally {
      setBusy(false)
    }
  }

  const save = () => bot && editing && run(async () => {
    await api.update({
      id: bot.id,
      spec: {
        ...bot.spec,
        name: editing.name,
        description: editing.description,
        avatar: editing.avatar,
      },
    })
    setEditing(null)
  })

  /** The Bot Groups deleting this bot ends, for the confirmation; none when they cannot be listed. */
  const loadEndedRooms = async (id: string) => {
    setEndedRooms([])
    const rooms = await api.rooms().catch(() => [])
    setEndedRooms(roomsEndedWithout(rooms, [id]).map((room) => room.name))
  }

  const remove = () => bot && run(async () => {
    await api.delete(bot.id, { deleteData })
    setDeleting(false)
    onClose?.()
  })

  const switchHarness = (next: { harnessId: BotSummary['harnessId']; acpAgentId?: string }) => bot && run(async () => {
    const previousHome = bot.homeSessionId
    const updated = await api.update({
      id: bot.id,
      spec: { ...bot.spec, runtime: botRuntimeOnHarness(bot.spec.runtime, next) },
    })
    if (updated?.homeSessionId && updated.homeSessionId !== previousHome) {
      await onOpenSession?.(updated.homePath, api.homeOpen ? botHomeIdFor(updated.id) : updated.homeSessionId)
    }
  })

  const patchDefaultRuntime = (patch: SessionAgentLaunchSettings) => bot && run(async () => {
    const runtime = { ...bot.spec.runtime }
    const allowedModes = HARNESS_LAUNCH_OPTIONS[runtime.harnessId].permissionModes
    const allowedSandbox = HARNESS_LAUNCH_OPTIONS[runtime.harnessId].sandboxModes
    if ('model' in patch) {
      if (patch.model) runtime.model = patch.model
      else delete runtime.model
    }
    if ('effort' in patch) {
      if (patch.effort) runtime.effort = patch.effort
      else delete runtime.effort
    }
    if ('apiProviderId' in patch) {
      if (patch.apiProviderId !== undefined) runtime.apiProviderId = patch.apiProviderId
      else delete runtime.apiProviderId
    }
    if ('permissionMode' in patch) {
      if (patch.permissionMode && allowedModes.includes(patch.permissionMode)) runtime.permissionMode = patch.permissionMode
      else delete runtime.permissionMode
    }
    if ('sandboxMode' in patch) {
      if (patch.sandboxMode && allowedSandbox.includes(patch.sandboxMode)) runtime.sandboxMode = patch.sandboxMode
      else delete runtime.sandboxMode
    }
    if ('fastMode' in patch) {
      const nextOptions = mergeFastOption(runtime.options, patch.fastMode)
      if (nextOptions) runtime.options = nextOptions
      else delete runtime.options
    }
    if ('serviceTier' in patch) {
      if (HARNESS_PROFILE_OPTIONS[runtime.harnessId].includes('fastMode') && typeof patch.serviceTier === 'string' && patch.serviceTier.trim()) {
        runtime.serviceTier = patch.serviceTier.trim()
      } else {
        delete runtime.serviceTier
      }
    }
    await api.update({ id: bot.id, spec: { ...bot.spec, runtime } })
  })

  const addRuntime = () => bot && run(async () => {
    const existing = bot.spec.runtimes ?? []
    const used = new Set([bot.harnessId, ...existing.map((r) => r.harnessId)])
    const harnessId = BOT_HARNESS_IDS.find((id) => !used.has(id)) ?? bot.harnessId
    const entry: BotNamedRuntimeConfig = {
      id: `rt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label: HARNESS_CAPABILITIES[harnessId]?.displayName ?? harnessId,
      harnessId,
      enabled: true,
    }
    await api.update({ id: bot.id, spec: { ...bot.spec, runtimes: [...existing, entry] } })
  })

  const updateNamedRuntime = (runtimeId: string, patch: Partial<BotNamedRuntimeConfig>) => bot && run(async () => {
    const nextRuntimes = (bot.spec.runtimes ?? []).map((entry) => {
      if (entry.id !== runtimeId) return entry
      const merged: BotNamedRuntimeConfig = { ...entry, ...patch }
      if (!merged.model) delete merged.model
      if (!merged.effort) delete merged.effort
      if (!merged.providerId) delete merged.providerId
      if (!merged.permissionMode) delete merged.permissionMode
      if (!merged.sandboxMode) delete merged.sandboxMode
      if (!merged.options || Object.keys(merged.options).length === 0) delete merged.options
      if (!HARNESS_PROFILE_OPTIONS[merged.harnessId].includes('fastMode') || !merged.serviceTier) delete merged.serviceTier
      return merged
    })
    await api.update({ id: bot.id, spec: { ...bot.spec, runtimes: nextRuntimes } })
  })

  const reorderRuntimes = ({ active, over }: DragEndEvent) => {
    if (!bot || !over || active.id === over.id) return
    const runtimes = bot.spec.runtimes ?? []
    const order = [DEFAULT_RUNTIME_SORT_ID, ...runtimes.map((entry) => entry.id)]
    const oldIndex = order.indexOf(String(active.id))
    const newIndex = order.indexOf(String(over.id))
    if (oldIndex === -1 || newIndex === -1) return
    if (oldIndex > 0 && newIndex > 0) {
      void run(async () => {
        const nextRuntimes = arrayMove(runtimes, oldIndex - 1, newIndex - 1)
        await api.update({ id: bot.id, spec: { ...bot.spec, runtimes: nextRuntimes } })
      })
      return
    }
    void run(async () => {
      const previousHome = bot.homeSessionId
      const [first, ...rest] = arrayMove([namedFromRuntime(bot.spec.runtime), ...runtimes], oldIndex, newIndex)
      if (!first) return
      const spec = { ...bot.spec, runtime: runtimeFromNamed(first) }
      if (rest.length > 0) spec.runtimes = rest
      else delete spec.runtimes
      const updated = await api.update({ id: bot.id, spec })
      if (updated?.homeSessionId && updated.homeSessionId !== previousHome) {
        await onOpenSession?.(updated.homePath, api.homeOpen ? botHomeIdFor(updated.id) : updated.homeSessionId)
      }
    })
  }

  const removeNamedRuntime = (runtimeId: string) => bot && run(async () => {
    const nextRuntimes = (bot.spec.runtimes ?? []).filter((entry) => entry.id !== runtimeId)
    const spec = { ...bot.spec }
    if (nextRuntimes.length > 0) spec.runtimes = nextRuntimes
    else delete spec.runtimes
    await api.update({ id: bot.id, spec })
  })

  const setProjects = (next: BotProject[] | undefined) => bot && run(async () => {
    const spec = { ...bot.spec }
    if (next && next.length > 0) spec.projects = next
    else delete spec.projects
    await api.update({ id: bot.id, spec })
  })

  const setDecisionModels = (next: {
    decisionModel?: BotSummary['spec']['decisionModel']
    decisionModels?: BotSummary['spec']['decisionModels']
  }) => bot && run(async () => {
    const spec = { ...bot.spec }
    if (next.decisionModel) spec.decisionModel = next.decisionModel
    else delete spec.decisionModel
    if (next.decisionModels && next.decisionModels.length > 0) spec.decisionModels = next.decisionModels
    else delete spec.decisionModels
    await api.update({ id: bot.id, spec })
  })

  return (
    <div className="@container h-full overflow-y-auto" data-bot-profile={botId}>
      <div className="mx-auto max-w-2xl space-y-3 p-3">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {error}
              <Button variant="link" onClick={() => void load()}>{t('common.retry')}</Button>
            </AlertDescription>
          </Alert>
        ) : loading ? (
          <div className="space-y-3" aria-label={t('common.loading')}>
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : !bot ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center text-sm text-muted-foreground">
            <Bot className="size-8" />
            <p>{t('bots.panel.notFound')}</p>
          </div>
        ) : (
          <>
            <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/20 p-3" data-bot-detail={bot.id}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <BotMascotAvatar bot={bot} size="md" state={bot.state} className="mt-0.5" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2 className="break-words text-sm font-semibold leading-tight">{bot.name}</h2>
                      <Badge variant="outline" className="h-5 px-1.5 font-normal">{t(`bots.state.${bot.harnessDisabled ? 'harnessDisabled' : bot.state}`)}</Badge>
                    </div>
                    {bot.description && (
                      <p className="line-clamp-2 break-words text-xs leading-snug text-muted-foreground">
                        {bot.description}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    disabled={busy}
                    onClick={() => {
                      const resolved = resolveBotAvatar(bot)
                      setEditing({
                        name: bot.name,
                        description: bot.description,
                        avatar: {
                          preset: resolved.preset,
                          color: resolved.color,
                          ...(bot.avatar?.emoji ? { emoji: bot.avatar.emoji } : {}),
                        },
                      })
                    }}
                  >
                    <Pencil className="size-3" />
                    {t('common.edit')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      const pause = bot.state !== 'paused'
                      const result = await api.setPaused(bot.id, pause)
                      if (result.stoppedWorkSessions > 0) toast.success(botPauseMessage(t, bot.name, pause, result))
                    })}
                  >
                    {bot.state === 'paused' ? <><Play className="size-3" />{t(`${P}.resume`)}</> : <><Pause className="size-3" />{t(`${P}.pause`)}</>}
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="sm" variant="ghost" disabled={busy} aria-label={t(`${P}.moreActions`)} className="size-7 px-0">
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onSelect={() => void run(async () => {
                          const file = await api.exportBot(bot.id)
                          if (file) toast.success(t(`${P}.exported`, { file }))
                        })}
                      >
                        <Download className="size-3.5" />
                        {t(`${P}.export`)}
                      </DropdownMenuItem>
                      {!bot.isMain && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onSelect={() => { setDeleteData(false); setDeleting(true); void loadEndedRooms(bot.id) }}
                          >
                            <Trash2 className="size-3.5" />
                            {t('common.delete')}
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
              {bot.harnessDisabled && (
                <Alert data-testid="bot-harness-disabled-hint">
                  <AlertDescription className="text-xs">
                    {t(`${P}.harnessDisabledHint`, { harness: HARNESS_CAPABILITIES[bot.harnessId]?.displayName ?? bot.harnessId })}
                  </AlertDescription>
                </Alert>
              )}
            </div>

            <ProfileSection
              title={t(`${P}.systemTwoTitle`)}
              collapsible
              defaultOpen
              action={(
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  title={t(`${P}.addRuntime`)}
                  aria-label={t(`${P}.addRuntime`)}
                  onClick={() => void addRuntime()}
                  className="size-6 px-0 text-muted-foreground hover:text-foreground"
                >
                  <Plus className="size-3.5" />
                </Button>
              )}
            >
              {(() => {
                const namedRuntimes = bot.spec.runtimes ?? []
                const runtimeOrder = [DEFAULT_RUNTIME_SORT_ID, ...namedRuntimes.map((entry) => entry.id)]
                const hasMultiple = runtimeOrder.length > 1
                return (
                  <DndContext sensors={sortSensors} collisionDetection={closestCenter} onDragEnd={reorderRuntimes}>
                    <SortableContext items={runtimeOrder} strategy={verticalListSortingStrategy}>
                      <div className="divide-y divide-border/60">
                        <BotSortableRow
                          id={DEFAULT_RUNTIME_SORT_ID}
                          disabled={busy}
                          showHandle={hasMultiple}
                          handleLabel={t('settings.harnesses.dragHandle')}
                          defaultLabel={t(`${P}.defaultRuntime`)}
                          className="gap-1.5 px-2.5 py-1.5"
                          data-runtime-default=""
                        >
                          <BotSystemTwoBar
                            harnessId={bot.harnessId}
                            acpAgentId={bot.acpAgentId}
                            computer={bot.spec.computer}
                            profiles={profiles}
                            apiProviderId={bot.spec.runtime.apiProviderId}
                            model={bot.spec.runtime.model}
                            effort={bot.spec.runtime.effort}
                            options={bot.spec.runtime.options}
                            serviceTier={bot.spec.runtime.serviceTier}
                            permissionMode={bot.spec.runtime.permissionMode}
                            sandboxMode={bot.spec.runtime.sandboxMode}
                            disabled={busy}
                            onHarnessSelect={(next) => void switchHarness(next)}
                            onSettingsChange={(patch) => void patchDefaultRuntime(patch)}
                          />
                        </BotSortableRow>

                        {namedRuntimes.map((entry) => (
                          <BotSortableRow
                            key={entry.id}
                            id={entry.id}
                            disabled={busy}
                            showHandle={hasMultiple}
                            handleLabel={t('settings.harnesses.dragHandle')}
                            className="gap-1.5 px-2.5 py-1.5"
                            data-named-runtime-row={entry.id}
                          >
                            <BotSystemTwoBar
                              harnessId={entry.harnessId}
                              acpAgentId={isAcpProtocolHarness(entry.harnessId) ? acpAgentIdForHarness(entry.harnessId) : undefined}
                              computer={bot.spec.computer}
                              profiles={profiles}
                              apiProviderId={entry.providerId}
                              model={entry.model}
                              effort={entry.effort}
                              options={entry.options}
                              serviceTier={entry.serviceTier}
                              permissionMode={entry.permissionMode as PermissionMode | undefined}
                              sandboxMode={entry.sandboxMode as SandboxMode | undefined}
                              disabled={busy}
                              onHarnessSelect={(next) => void updateNamedRuntime(entry.id, {
                                harnessId: next.harnessId as BotNamedRuntimeConfig['harnessId'],
                                label: HARNESS_CAPABILITIES[next.harnessId]?.displayName ?? next.harnessId,
                                providerId: undefined,
                                model: undefined,
                                effort: undefined,
                                options: undefined,
                                serviceTier: undefined,
                                permissionMode: undefined,
                                sandboxMode: undefined,
                              })}
                              onSettingsChange={(patch) => void updateNamedRuntime(entry.id, {
                                ...('apiProviderId' in patch ? { providerId: patch.apiProviderId ?? undefined } : {}),
                                ...('model' in patch ? { model: patch.model } : {}),
                                ...('effort' in patch ? { effort: patch.effort } : {}),
                                ...('fastMode' in patch ? { options: mergeFastOption(entry.options, patch.fastMode) } : {}),
                                ...('serviceTier' in patch ? { serviceTier: typeof patch.serviceTier === 'string' && patch.serviceTier.trim() ? patch.serviceTier.trim() : undefined } : {}),
                                ...('permissionMode' in patch ? { permissionMode: patch.permissionMode } : {}),
                                ...('sandboxMode' in patch ? { sandboxMode: patch.sandboxMode } : {}),
                              })}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              title={t(`${P}.removeRuntime`)}
                              aria-label={t(`${P}.removeRuntime`)}
                              onClick={() => void removeNamedRuntime(entry.id)}
                              className="size-6 shrink-0 px-0 text-muted-foreground hover:text-destructive"
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </BotSortableRow>
                        ))}
                      </div>
                    </SortableContext>
                  </DndContext>
                )
              })()}
            </ProfileSection>

            <ProfileSection
              title={t(`${P}.systemOneTitle`)}
              collapsible
              defaultOpen
              action={(
                <BotDecisionModelAddMenu
                  primary={bot.spec.decisionModel}
                  extras={bot.spec.decisionModels}
                  providers={decisionProviders}
                  disabled={busy}
                  onChange={(next) => void setDecisionModels(next)}
                />
              )}
            >
              <BotDecisionModelsPanel
                primary={bot.spec.decisionModel}
                extras={bot.spec.decisionModels}
                providers={decisionProviders}
                loading={decisionProviders.loading}
                disabled={busy}
                onChange={(next) => void setDecisionModels(next)}
              />
            </ProfileSection>

            <ProfileSection title={t(`${P}.workspaceTitle`)} collapsible defaultOpen>
              <div className="divide-y divide-border/60">
                <DefinitionRow
                  label={t(`${P}.fields.computer`)}
                  value={
                    bot.spec.computer.kind === 'remote'
                      ? `${t('chat.permission.bot.computer.remote')} · ${remoteLabels[bot.spec.computer.environmentId] ?? bot.spec.computer.environmentId}`
                      : t(`chat.permission.bot.computer.${bot.spec.computer.kind}`)
                  }
                />
                <BotProjectsEditor
                  bot={bot}
                  allBots={bots}
                  api={api}
                  disabled={busy}
                  onChange={(next) => void setProjects(next)}
                />
              </div>
            </ProfileSection>

            {bot.spec.computer.kind === 'sandbox' && (
              <ProfileSection title={t(`${P}.sandbox.title`)} description={t(`${P}.sandbox.description`)} collapsible defaultOpen>
                <BotSandboxPanel bot={bot} api={api} />
              </ProfileSection>
            )}

            <ProfileSection title={t(`${P}.learning`)} collapsible defaultOpen>
              <div className="divide-y divide-border/60">
                <div className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-xs font-medium text-foreground">{t(`${P}.reviewLabel`)}</p>
                    <p className="text-xs leading-snug text-muted-foreground">{t(`${P}.reviewDescription`)}</p>
                  </div>
                  <Switch
                    aria-label={t(`${P}.reviewLabel`)}
                    checked={bot.reviewEnabled}
                    disabled={busy}
                    onCheckedChange={(enabled) => void run(() => api.setReviewEnabled(bot.id, enabled))}
                  />
                </div>
              </div>
            </ProfileSection>

            <ProfileSection title={t(`${P}.access.title`)} description={t(`${P}.access.description`)} collapsible defaultOpen>
              <BotAccessPanel bot={bot} api={api} />
            </ProfileSection>

            <ProfileSection title={t(`${P}.tools.title`)} description={t(`${P}.tools.description`)} collapsible defaultOpen={false}>
              <BotToolsPanel key={bot.id} botId={bot.id} api={api} />
            </ProfileSection>

            <ProfileSection title={t(`${P}.advancedTitle`)} description={t(`${P}.advancedDescription`)} collapsible defaultOpen={false}>
              <div className="divide-y divide-border/60">
                <DefinitionRow label={t(`${P}.fields.home`)} value={bot.homePath} />
                <CheckoutsRow key={bot.id} api={api} botId={bot.id} label={t(`${P}.fields.checkouts`)} empty={t(`${P}.noCheckouts`)} />
              </div>
            </ProfileSection>

            <p className="text-xs leading-relaxed text-muted-foreground">
              {t(`${P}.changeHint`, { name: main?.name ?? 'SuperBot' })}
            </p>
          </>
        )}
      </div>

      <Dialog open={!!editing} onOpenChange={(value) => { if (!value && !busy) setEditing(null) }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{t(`${P}.editTitle`)}</DialogTitle>
            <DialogDescription>{t(`${P}.editHint`)}</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <label className="block space-y-1 text-sm">
                <span>{t(`${P}.fields.name`)}</span>
                <Input value={editing.name} maxLength={60} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </label>
              <div className="space-y-2 text-sm">
                <span>{t(`${P}.fields.avatar`)}</span>
                <BotAvatarPicker
                  name={editing.name}
                  value={editing.avatar}
                  onChange={(avatar) => setEditing({ ...editing, avatar })}
                />
              </div>
              <label className="block space-y-1 text-sm">
                <span>{t(`${P}.fields.description`)}</span>
                <Input value={editing.description} maxLength={500} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
              </label>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)} disabled={busy}>{t('common.cancel')}</Button>
            <Button onClick={() => void save()} disabled={busy || !editing?.name.trim()}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleting} onOpenChange={(value) => { if (!busy) setDeleting(value) }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{t(`${P}.deleteTitle`, { name: bot?.name })}</DialogTitle>
            <DialogDescription className="sr-only">{t(`${P}.deleteData.keep`, { count: 1 })}</DialogDescription>
          </DialogHeader>
          {bot && <BotDeleteDataOption bots={[bot.spec]} rooms={endedRooms} deleteData={deleteData} onDeleteDataChange={setDeleteData} disabled={busy} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(false)} disabled={busy}>{t('common.cancel')}</Button>
            <Button variant="destructive" onClick={() => void remove()} disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {t('common.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
