import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Check, Container, Laptop, Loader2, Monitor, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { acpAgentIdForHarness, isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { HARNESS_PROFILE_OPTIONS, type AgentProfileOptions } from '@superone/shared/agent-launch-options'
import type { HarnessId, SessionAgentProfile } from '@superone/shared/agent-types'
import {
  BOT_AVATAR_COLORS,
  BOT_HARNESS_IDS,
  BOT_NAME_MAX,
  BOT_SPEC_VERSION,
  type BotAvatar as BotAvatarValue,
  type BotComputer,
  type BotConfirmEnvironmentOption,
  type BotRuntime,
  type BotSpec,
  type BotSummary,
} from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { newSandboxName } from '@superone/shared/bot-sandbox'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import type { SuggestedTaskLaunchChoice } from '@superone/shared/suggested-task'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { Button } from '@superone/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Input } from '@superone/ui/components/ui/input'
import { cn } from '@superone/ui/lib/utils'
import { SuggestedTaskLaunchControls, type LaunchOptionsState } from '../chat/tool-blocks/SuggestedTaskToolBlock'
import { useRemoteAgentCatalogs } from '../chat/model-selector/useRemoteAgentCatalogs'
import { BotAvatarPicker } from './BotAvatarPicker'

const P = 'bots.create'
const STEP_KEYS = ['identity', 'runtime', 'computer'] as const

/** A fresh sandbox name for each opening of the dialog. */
function freshSandboxName(): string {
  return newSandboxName(Math.random().toString(36).slice(2) + Date.now().toString(36))
}

function fallbackBotProfiles(): SessionAgentProfile[] {
  return BOT_HARNESS_IDS.map((harnessId) => ({
    id: baseSessionProviderId(harnessId),
    name: HARNESS_CAPABILITIES[harnessId]?.displayName ?? harnessId,
    harnessId,
    ...(isAcpProtocolHarness(harnessId) ? { acpAgentId: acpAgentIdForHarness(harnessId) } : {}),
    followsDefaults: true,
    defaultConfig: {},
    models: [],
    efforts: [],
    apiProviders: [],
  }))
}

export function botRuntimeFromLaunchChoice(
  profile: SessionAgentProfile | undefined,
  choice: SuggestedTaskLaunchChoice | undefined,
): BotRuntime {
  const harnessId: HarnessId = profile?.harnessId ?? 'claude'
  const acpAgentId = profile?.acpAgentId ?? (isAcpProtocolHarness(harnessId) ? acpAgentIdForHarness(harnessId) : undefined)
  const settings = choice?.settings ?? {}
  const defaults = profile?.followsDefaults === false ? profile.defaultConfig : undefined
  const model = settings.model ?? defaults?.model
  const effort = settings.effort ?? defaults?.effort
  const apiProviderId = settings.apiProviderId !== undefined ? settings.apiProviderId : defaults?.apiProviderId
  const permissionMode = settings.permissionMode ?? defaults?.permissionMode
  const sandboxMode = settings.sandboxMode ?? defaults?.sandboxMode
  const allowedPermission = permissionMode && HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes.includes(permissionMode)
    ? permissionMode
    : undefined
  const allowedSandbox = sandboxMode && HARNESS_LAUNCH_OPTIONS[harnessId].sandboxModes.includes(sandboxMode)
    ? sandboxMode
    : undefined
  const options: AgentProfileOptions = {}
  if (settings.fastMode !== undefined && HARNESS_PROFILE_OPTIONS[harnessId].includes('fastMode')) {
    options.fastMode = settings.fastMode
  }
  const serviceTier = HARNESS_PROFILE_OPTIONS[harnessId].includes('fastMode') && settings.serviceTier !== undefined
    ? (typeof settings.serviceTier === 'string' ? (settings.serviceTier.trim() || undefined) : null)
    : undefined
  return {
    harnessId,
    ...(acpAgentId ? { acpAgentId } : {}),
    ...(apiProviderId !== undefined ? { apiProviderId } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(allowedPermission ? { permissionMode: allowedPermission } : {}),
    ...(allowedSandbox ? { sandboxMode: allowedSandbox } : {}),
    ...(Object.keys(options).length ? { options } : {}),
    ...(serviceTier !== undefined ? { serviceTier } : {}),
  }
}

function sameComputer(a: BotComputer, b: BotComputer): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'host') return true
  if (a.kind === 'sandbox' && b.kind === 'sandbox') return Boolean(a.gui) === Boolean(b.gui)
  if (a.kind === 'remote' && b.kind === 'remote') return a.environmentId === b.environmentId
  return false
}

export interface BotCreateDialogProps {
  open: boolean
  existingNames?: readonly string[]
  environments?: readonly BotConfirmEnvironmentOption[]
  api: Pick<BotManagementAPI, 'agentProfiles' | 'create'>
  onClose: () => void
  onCreated?: (bot: BotSummary) => void | Promise<void>
}

export function BotCreateDialog({
  open,
  existingNames = [],
  environments: providedEnvironments,
  api,
  onClose,
  onCreated,
}: BotCreateDialogProps) {
  const { t } = useTranslation()
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState<BotAvatarValue>({ preset: 'visor', color: BOT_AVATAR_COLORS[0] })
  const [localState, setLocalState] = useState<LaunchOptionsState>({ status: 'loading' })
  const [localFallback, setLocalFallback] = useState(false)
  const [choice, setChoice] = useState<SuggestedTaskLaunchChoice | undefined>(undefined)
  const [computer, setComputer] = useState<BotComputer>({ kind: 'host' })
  const [sandboxId, setSandboxId] = useState(freshSandboxName)
  const [envOptions, setEnvOptions] = useState<BotConfirmEnvironmentOption[]>([])
  const [remoteChoices, setRemoteChoices] = useState<Record<string, SuggestedTaskLaunchChoice | undefined>>({})
  const [busy, setBusy] = useState(false)

  // Opening (or new sources while open) starts the form over during render.
  const [formFor, setFormFor] = useState({ open, api, providedEnvironments })
  if (formFor.open !== open || formFor.api !== api || formFor.providedEnvironments !== providedEnvironments) {
    setFormFor({ open, api, providedEnvironments })
    if (open) {
      setStep(0)
      setName('')
      setAvatar({ preset: 'visor', color: BOT_AVATAR_COLORS[0] })
      setChoice(undefined)
      setComputer({ kind: 'host' })
      setSandboxId(freshSandboxName())
      setRemoteChoices({})
      setBusy(false)
      setLocalState({ status: 'loading' })
      setLocalFallback(false)
    }
  }

  useEffect(() => {
    if (!open) return
    let alive = true
    const loadProfiles = api.agentProfiles
      ? api.agentProfiles()
      : Promise.resolve([] as SessionAgentProfile[])

    void loadProfiles
      .then((list) => {
        if (!alive) return
        const filtered = list.filter((profile) => (BOT_HARNESS_IDS as readonly string[]).includes(profile.harnessId))
        const profiles = filtered.length ? filtered : fallbackBotProfiles()
        setLocalFallback(filtered.length === 0)
        const initial: SuggestedTaskLaunchChoice = { agentId: profiles[0]!.id, settings: {} }
        setLocalState({ status: 'ready', options: { profiles, initial } })
        setChoice(initial)
      })
      .catch((err) => {
        if (!alive) return
        setLocalState({ status: 'error', message: err instanceof Error ? err.message : String(err) })
      })

    if (!providedEnvironments && window.environment?.listItems) {
      void window.environment.listItems()
        .then((items) => {
          if (!alive || !Array.isArray(items)) return
          setEnvOptions(
            items
              .filter((item) => item.kind === 'remote')
              .map((item) => ({
                environmentId: item.environmentId,
                label: item.label,
                connected: item.state === 'connected',
                harnessIds: item.capabilities?.harnessIds ?? [],
              })),
          )
        })
        .catch(() => {})
    }

    return () => { alive = false }
  }, [open, api, providedEnvironments])

  const environments = useMemo(
    () => providedEnvironments ?? envOptions,
    [providedEnvironments, envOptions],
  )

  const remoteEnvId = computer.kind === 'remote' ? computer.environmentId : undefined
  const remoteEnvIds = useMemo(() => (remoteEnvId ? [remoteEnvId] : []), [remoteEnvId])
  const { catalogs: remoteCatalogs, retry: retryRemoteCatalog, refresh: refreshRemoteCatalog, refreshing: remoteRefreshing } = useRemoteAgentCatalogs(remoteEnvIds)
  const remoteCatalog = remoteEnvId ? remoteCatalogs[remoteEnvId] : undefined
  const selectedRemoteEnv = remoteEnvId
    ? environments.find((env) => env.environmentId === remoteEnvId)
    : undefined

  const trimmedName = name.trim()
  const duplicateName = useMemo(() => {
    if (!trimmedName) return false
    const lower = trimmedName.toLowerCase()
    return existingNames.some((existing) => existing.trim().toLowerCase() === lower)
  }, [existingNames, trimmedName])

  const step1Valid = trimmedName.length > 0 && trimmedName.length <= BOT_NAME_MAX && !duplicateName

  const localProfiles = localState.status === 'ready' ? localState.options.profiles : []
  const selectedLocalProfile = localProfiles.find((profile) => profile.id === choice?.agentId) ?? localProfiles[0]

  const remoteProfiles = useMemo(() => {
    if (remoteCatalog?.status !== 'ready') return []
    return remoteCatalog.profiles.filter((profile) => (BOT_HARNESS_IDS as readonly string[]).includes(profile.harnessId))
  }, [remoteCatalog])

  const remoteNeedsAdjust = (() => {
    if (computer.kind !== 'remote') return false
    const pickedHarness = selectedLocalProfile?.harnessId
    if (!pickedHarness) return true
    if (remoteCatalog?.status === 'ready') {
      const matching = remoteProfiles.find((profile) => profile.harnessId === pickedHarness)
      if (!matching) return true
      if (choice?.settings.model && matching.models.length > 0 && !matching.models.some((model) => model.id === choice.settings.model)) {
        return true
      }
      return false
    }
    if (selectedRemoteEnv?.harnessIds.length) {
      return !selectedRemoteEnv.harnessIds.includes(pickedHarness)
    }
    return false
  })()

  const remoteChoice = remoteEnvId ? remoteChoices[remoteEnvId] : undefined
  const remoteLaunchState = useMemo<LaunchOptionsState>(() => {
    if (!remoteCatalog) return { status: 'loading' }
    if (remoteCatalog.status === 'loading') return { status: 'loading' }
    if (remoteCatalog.status === 'error') return { status: 'error', message: remoteCatalog.message }
    if (remoteCatalog.status === 'unsupported') return { status: 'ready', options: { profiles: [], initial: { agentId: '', settings: {} } } }
    const matching = remoteProfiles.find((profile) => profile.harnessId === selectedLocalProfile?.harnessId)
    const initialProfile = matching ?? remoteProfiles[0]
    return {
      status: 'ready',
      options: {
        profiles: remoteProfiles,
        initial: { agentId: initialProfile?.id ?? '', settings: {} },
      },
    }
  }, [remoteCatalog, remoteProfiles, selectedLocalProfile?.harnessId])

  const activeRemoteProfile = useMemo(() => {
    if (!remoteProfiles.length) return undefined
    if (remoteChoice) return remoteProfiles.find((profile) => profile.id === remoteChoice.agentId)
    return remoteProfiles.find((profile) => profile.harnessId === selectedLocalProfile?.harnessId) ?? remoteProfiles[0]
  }, [remoteChoice, remoteProfiles, selectedLocalProfile?.harnessId])

  // Sandbox choices stay visible until SuperOne can issue its own tokens.
  // A sandbox does not share this computer's harness sign-ins.
  const sandboxUnavailable = computer.kind === 'sandbox'
  const canSubmit = step1Valid
    && !busy
    && !sandboxUnavailable
    && (computer.kind !== 'remote' || (
      remoteCatalog?.status !== 'loading'
      && (!remoteNeedsAdjust || Boolean(activeRemoteProfile))
    ))

  const create = async () => {
    if (!canSubmit || !api.create) return
    setBusy(true)
    try {
      const useRemoteProfile = computer.kind === 'remote' && remoteProfiles.length > 0 && (remoteChoice || remoteNeedsAdjust)
      const runtime = useRemoteProfile
        ? botRuntimeFromLaunchChoice(activeRemoteProfile, remoteChoice)
        : botRuntimeFromLaunchChoice(selectedLocalProfile, choice)
      if (computer.kind === 'remote' && !remoteChoice) delete runtime.apiProviderId

      const spec: BotSpec = {
        version: BOT_SPEC_VERSION,
        name: trimmedName,
        description: '',
        avatar,
        runtime,
        computer,
      }
      const created = await api.create({ spec })
      onClose()
      await onCreated?.(created)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const comingSoon = t('chat.permission.bot.computer.comingSoon')
  const computerItems: Array<{ key: string; label: string; description: string; value: BotComputer; icon: typeof Laptop; comingSoon?: boolean }> = [
    {
      key: 'host',
      label: t('chat.permission.bot.computer.host'),
      description: t(`${P}.computerOptions.hostDescription`),
      value: { kind: 'host' },
      icon: Laptop,
    },
    {
      key: 'sandbox',
      label: t('chat.permission.bot.computer.sandbox'),
      description: t(`${P}.computerOptions.sandboxDescription`),
      value: { kind: 'sandbox', environmentId: sandboxId },
      icon: Container,
      comingSoon: true,
    },
    {
      key: 'sandbox-gui',
      label: t('chat.permission.bot.computer.sandboxGui'),
      description: t(`${P}.computerOptions.sandboxGuiDescription`),
      value: { kind: 'sandbox', environmentId: sandboxId, gui: true },
      icon: Monitor,
      comingSoon: true,
    },
  ]

  const stepDescriptions = [
    t(`${P}.identityHint`),
    t(`${P}.runtimeHint`),
    t(`${P}.computerHint`),
  ]

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !busy) onClose() }}>
      <DialogContent showCloseButton={!busy} className="flex max-h-[85vh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(`${P}.title`)}</DialogTitle>
          <DialogDescription>{stepDescriptions[step]}</DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-1.5 text-xs" role="tablist" aria-label={t(`${P}.title`)}>
          {STEP_KEYS.map((key, index) => {
            const active = index === step
            const done = index < step
            const reachable = index <= step || (index === 1 && step1Valid) || (index === 2 && step1Valid && localState.status === 'ready')
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={busy || !reachable}
                onClick={() => setStep(index)}
                className={cn(
                  'flex min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2 py-1.5 text-left transition-colors disabled:cursor-default disabled:opacity-50',
                  active
                    ? 'border-primary/60 bg-primary/10 text-foreground'
                    : done
                      ? 'border-border/70 bg-muted/40 text-foreground hover:bg-muted/70'
                      : 'border-border/50 text-muted-foreground',
                )}
              >
                <span
                  className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold',
                    active ? 'bg-primary text-primary-foreground' : done ? 'bg-foreground/15 text-foreground' : 'bg-muted text-muted-foreground',
                  )}
                >
                  {done ? <Check className="size-2.5" /> : index + 1}
                </span>
                <span className="truncate font-medium">{t(`${P}.steps.${key}`)}</span>
              </button>
            )
          })}
        </div>

        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">
          {step === 0 && (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <BotMascotAvatar bot={{ name: trimmedName || 'Bot', avatar }} size="lg" interactive={false} />
                <label className="min-w-0 flex-1 space-y-1">
                  <span className="block text-xs font-medium text-foreground">{t(`${P}.nameLabel`)}</span>
                  <Input
                    autoFocus
                    value={name}
                    maxLength={BOT_NAME_MAX}
                    placeholder={t(`${P}.namePlaceholder`)}
                    aria-label={t(`${P}.nameLabel`)}
                    aria-invalid={duplicateName}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && step1Valid) {
                        e.preventDefault()
                        setStep(1)
                      }
                    }}
                  />
                </label>
              </div>
              {duplicateName && (
                <p className="text-xs text-destructive" role="alert">{t(`${P}.nameDuplicate`)}</p>
              )}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-foreground">{t(`${P}.avatarLabel`)}</span>
                <BotAvatarPicker name={trimmedName || 'Bot'} value={avatar} onChange={setAvatar} allowEmoji />
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">{t(`${P}.runtimeField`)}</span>
                <div className="rounded-lg border border-border/70 bg-muted/20 p-2.5">
                  <SuggestedTaskLaunchControls
                    state={localState}
                    choice={choice}
                    onChange={setChoice}
                    catalog="local"
                    offerPersistentEffort
                  />
                </div>
              </div>
              {localState.status === 'loading' && (
                <p className="text-xs text-muted-foreground">{t(`${P}.runtimeLoading`)}</p>
              )}
              {localFallback && localState.status === 'ready' && (
                <p className="text-xs text-muted-foreground">{t(`${P}.runtimeEmpty`)}</p>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <div className="space-y-1.5" role="radiogroup" aria-label={t(`${P}.steps.computer`)}>
                {computerItems.map((item) => {
                  const selected = !item.comingSoon && sameComputer(computer, item.value)
                  const Icon = item.icon
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={item.comingSoon}
                      onClick={() => { if (!item.comingSoon) setComputer(item.value) }}
                      className={cn(
                        'flex w-full items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
                        item.comingSoon
                          ? 'cursor-not-allowed border-border/50 opacity-60'
                          : selected ? 'border-primary bg-primary/10' : 'border-border/70 hover:bg-muted/40',
                      )}
                    >
                      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-foreground">{item.label}</span>
                          {item.comingSoon && (
                            <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                              {comingSoon}
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">{item.description}</span>
                      </span>
                      {selected && <Check className="mt-0.5 size-4 shrink-0 text-primary" />}
                    </button>
                  )
                })}
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">{t(`${P}.computerOptions.remoteSection`)}</span>
                {environments.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border/60 px-3 py-2 text-xs text-muted-foreground">
                    {t(`${P}.computerOptions.remoteEmpty`)}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {environments.map((env) => {
                      const nextComputer: BotComputer = { kind: 'remote', environmentId: env.environmentId }
                      const selected = sameComputer(computer, nextComputer)
                      return (
                        <button
                          key={env.environmentId}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setComputer(nextComputer)}
                          className={cn(
                            'flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors',
                            selected ? 'border-primary bg-primary/10' : 'border-border/70 hover:bg-muted/40',
                          )}
                        >
                          <Monitor className="size-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{env.label}</span>
                          <span className={cn('shrink-0 text-[11px]', env.connected ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground')}>
                            {t(env.connected ? 'chat.permission.bot.computerConnected' : 'chat.permission.bot.computerOffline')}
                          </span>
                          {selected && <Check className="size-4 shrink-0 text-primary" />}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>

              {computer.kind === 'remote' && remoteEnvId && (remoteCatalog?.status !== 'ready' || remoteNeedsAdjust) && (
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-2.5">
                  {remoteCatalog?.status === 'loading' && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Loader2 className="size-3 animate-spin" />
                      <span>{t('chat.sessionAgentsConfirm.remoteModelsLoading', { machine: selectedRemoteEnv?.label ?? remoteEnvId })}</span>
                    </span>
                  )}
                  {remoteCatalog?.status === 'error' && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
                      <AlertTriangle className="size-3.5 shrink-0" />
                      <span className="truncate">{t('chat.sessionAgentsConfirm.remoteModelsError', { machine: selectedRemoteEnv?.label ?? remoteEnvId })}</span>
                      <IconButton size="sm" tooltip={t('chat.sessionAgentsConfirm.remoteModelsRetry')} onClick={() => retryRemoteCatalog(remoteEnvId)}>
                        <RefreshCw />
                      </IconButton>
                    </span>
                  )}
                  {remoteCatalog?.status === 'unsupported' && (
                    <span className="text-xs text-muted-foreground">
                      {t('chat.sessionAgentsConfirm.remoteCatalogUnsupported', { machine: selectedRemoteEnv?.label ?? remoteEnvId })}
                    </span>
                  )}
                  {remoteCatalog?.status === 'ready' && remoteNeedsAdjust && (
                    <>
                      <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                        <span>
                          {t(`${P}.remoteRuntimeIncompatible`, {
                            harness: selectedLocalProfile?.name ?? HARNESS_CAPABILITIES[selectedLocalProfile?.harnessId ?? 'claude']?.displayName,
                            machine: selectedRemoteEnv?.label ?? remoteEnvId,
                          })}
                        </span>
                      </p>
                      <SuggestedTaskLaunchControls
                        state={remoteLaunchState}
                        choice={remoteChoice}
                        onChange={(next) => setRemoteChoices((prev) => ({ ...prev, [remoteEnvId]: next }))}
                        catalog="profile"
                        offerPersistentEffort
                        onRefreshModels={() => refreshRemoteCatalog(remoteEnvId)}
                        modelsLoading={remoteRefreshing[remoteEnvId]}
                      />
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {t(`${P}.stepProgress`, { current: step + 1, total: STEP_KEYS.length })}
          </span>
          <div className="flex items-center gap-2">
            {step > 0 ? (
              <Button type="button" variant="outline" onClick={() => setStep((current) => current - 1)} disabled={busy}>
                {t(`${P}.back`)}
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                {t('common.cancel')}
              </Button>
            )}
            {step < STEP_KEYS.length - 1 ? (
              <Button
                type="button"
                onClick={() => setStep((current) => current + 1)}
                disabled={busy || (step === 0 && !step1Valid) || (step === 1 && localState.status === 'loading')}
              >
                {t(`${P}.next`)}
              </Button>
            ) : (
              <Button type="button" onClick={() => void create()} disabled={!canSubmit}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                {t(`${P}.submit`)}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
