import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Bot, ChevronDown, Pencil, Trash2 } from 'lucide-react'
import type { HarnessId, PermissionRequest } from '@superone/shared/agent-types'
import { HARNESS_PROFILE_OPTIONS } from '@superone/shared/agent-launch-options'
import {
  BOT_DRAFT_FIELD,
  BOT_HARNESS_IDS,
  botSpecWidenings,
  diffBotSpecs,
  type BotComputer,
  type BotConfirmDraft,
  type BotConfirmEnvironmentOption,
  type BotConfirmPayload,
  type BotDeleteDraft,
  type BotSpec,
  type BotSpecChange,
  type BotWidening,
} from '@superone/shared/bot'
import { acpAgentIdForHarness, isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { isEnvironment } from '@superone/shared/environment/client-view'
import { cn } from '@superone/ui/lib/utils'
import { usePermissionDecision } from './use-decision-action'
import { hasOpenRadixOverlay } from '@/lib/radix-overlay'
import { catalogFromHarnessIds, isCatalogHarnessEnabled, type HarnessCatalogStatus } from '@/lib/harness-visibility'
import type { LaunchRuntimeDraft } from './bot-confirm/LaunchRuntimeEditor'
import { BotAvatar } from '../../sidebar/BotRow'
import { BotDeleteDataOption } from '../../bots/BotDeleteDataOption'
import { BotHarnessSelect } from '../../bots/BotHarnessSelect'
import { ApproveRejectBar } from './PermissionActionBar'
import { canAutofocusInChatRoot, isFocusInChat, useChatRootRef } from '../is-focus-in-chat'
import { shouldSuppressDecisionShortcut, wasChatInputFocusedRecently } from '@/lib/composer/decision-composer-policy'
import { useRemoteAgentCatalogs } from '../model-selector/useRemoteAgentCatalogs'
import { BotConfirmIdentity } from './bot-confirm/BotConfirmIdentity'
import { BotConfirmComputer } from './bot-confirm/BotConfirmComputer'
import { BotConfirmProjects } from './bot-confirm/BotConfirmProjects'
import { BotConfirmRuntime } from './bot-confirm/BotConfirmRuntime'

const P = 'chat.permission.bot'

function Row({ label, children, highlight }: { label: string; children: ReactNode; highlight?: boolean }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2 rounded px-1.5 py-1 text-xs', highlight && 'bg-amber-500/10')}>
      <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 text-foreground">{children}</div>
    </div>
  )
}

function Widenings({ widenings }: { widenings: readonly BotWidening[] }) {
  const { t } = useTranslation()
  if (!widenings.length) return null
  return (
    <div role="note" className="mb-2 flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">
      <AlertTriangle className="mt-px size-3.5 shrink-0" />
      <div className="space-y-0.5">
        {widenings.map((widening) => <p key={widening}>{t(`${P}.widening.${widening}`)}</p>)}
      </div>
    </div>
  )
}

function ChangeRow({ change }: { change: BotSpecChange }) {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs">
      <span className="shrink-0 text-muted-foreground">{t(`${P}.fields.${change.field}`)}</span>
      <span className="min-w-0 break-words text-muted-foreground line-through">{change.from ?? '—'}</span>
      <span className="text-muted-foreground">→</span>
      <span className="min-w-0 break-words text-foreground">{change.to ?? '—'}</span>
    </div>
  )
}

export function BotConfirmPrompt({
  payload,
  pending = null,
  onConfirm,
  onReject,
}: {
  payload: BotConfirmPayload
  /** The answer in flight (`approve` / `reject`); disables the decision row. */
  pending?: string | null
  onConfirm: (draft?: BotConfirmDraft | BotDeleteDraft) => void
  onReject: (feedback?: string) => void
}) {
  const { t } = useTranslation()
  const chatRootRef = useChatRootRef()
  const approveRef = useRef<HTMLButtonElement>(null)
  const rejectRef = useRef<HTMLButtonElement>(null)
  const feedbackRef = useRef<HTMLTextAreaElement>(null)
  const [feedback, setFeedback] = useState('')
  const [feedbackFocused, setFeedbackFocused] = useState(false)
  const { operation, bots, editor } = payload
  const subject = bots[0]

  const [spec, setSpec] = useState<BotSpec>(() => subject?.spec ?? {
    version: 1,
    name: '',
    description: '',
    runtime: { harnessId: 'claude' },
    computer: { kind: 'host' },
  })
  const [soul, setSoul] = useState(() => subject?.soul ?? '')
  const [soulOpen, setSoulOpen] = useState(false)
  const [edited, setEdited] = useState(false)
  const [deleteData, setDeleteData] = useState(false)
  const [localHarnesses, setLocalHarnesses] = useState<HarnessCatalogStatus[] | null>(null)
  const [envItems, setEnvItems] = useState<Array<BotConfirmEnvironmentOption & { connectionId: string }>>([])

  useEffect(() => {
    let alive = true
    window.app?.listHarnesses?.()
      .then((list) => {
        if (alive && Array.isArray(list)) {
          setLocalHarnesses(list.map((row) => ({ id: row.id, enabled: row.enabled, state: row.state })))
        }
      })
      .catch(() => {})
    window.environment?.listItems?.()
      .then((items) => {
        if (!alive || !Array.isArray(items)) return
        setEnvItems(
          items
            .filter((item) => item.kind === 'remote')
            .map((item) => ({
              connectionId: item.connectionId,
              environmentId: item.environmentId,
              label: item.label,
              connected: item.state === 'connected',
              harnessIds: item.capabilities?.harnessIds ?? [],
            })),
        )
      })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  const environments = useMemo<BotConfirmEnvironmentOption[]>(() => {
    const map = new Map<string, BotConfirmEnvironmentOption>()
    for (const env of payload.environments ?? []) map.set(env.environmentId, env)
    for (const env of envItems) map.set(env.environmentId, env)
    return [...map.values()]
  }, [payload.environments, envItems])

  const remoteEnvId = spec.computer.kind === 'remote' ? spec.computer.environmentId : undefined
  const remoteEnvIds = useMemo(() => (remoteEnvId ? [remoteEnvId] : []), [remoteEnvId])
  const { catalogs: remoteCatalogs, retry: retryRemoteCatalog, refresh: refreshRemoteCatalog, refreshing: remoteRefreshing } = useRemoteAgentCatalogs(remoteEnvIds)

  const selectedConnectionId = useMemo(() => {
    if (spec.computer.kind !== 'remote') return undefined
    const targetId = spec.computer.environmentId
    return envItems.find((item) => isEnvironment({ environmentId: item.environmentId }, targetId))?.connectionId
  }, [envItems, spec.computer])

  useEffect(() => {
    requestAnimationFrame(() => {
      if (!canAutofocusInChatRoot(chatRootRef?.current) || wasChatInputFocusedRecently(chatRootRef?.current)) return
      approveRef.current?.focus()
    })
  }, [chatRootRef, operation])

  const runtimeDraft = useMemo<LaunchRuntimeDraft>(() => ({
    name: spec.name,
    description: spec.description,
    ...(spec.runtime.model ? { model: spec.runtime.model } : {}),
    ...(spec.runtime.effort ? { effort: spec.runtime.effort } : {}),
    ...(spec.runtime.permissionMode ? { permissionMode: spec.runtime.permissionMode } : {}),
    ...(spec.runtime.sandboxMode ? { sandboxMode: spec.runtime.sandboxMode } : {}),
    ...(spec.runtime.options ? { options: spec.runtime.options } : {}),
    ...(spec.runtime.serviceTier !== undefined ? { serviceTier: spec.runtime.serviceTier } : {}),
  }), [spec])

  const buildConfirmDraft = useCallback((): BotConfirmDraft => ({
    name: spec.name,
    description: spec.description,
    // Every runtime key, null when unset: main keeps nothing the card no longer shows.
    model: spec.runtime.model ?? null,
    effort: spec.runtime.effort ?? null,
    permissionMode: spec.runtime.permissionMode ?? null,
    sandboxMode: spec.runtime.sandboxMode ?? null,
    options: spec.runtime.options ?? null,
    ...(HARNESS_PROFILE_OPTIONS[spec.runtime.harnessId].includes('fastMode') ? { serviceTier: spec.runtime.serviceTier ?? null } : {}),
    avatar: spec.avatar ?? null,
    harnessId: spec.runtime.harnessId,
    acpAgentId: spec.runtime.acpAgentId ?? null,
    computer: spec.computer,
    projects: spec.projects ?? [],
    ...(operation === 'create' ? { soul } : {}),
  }), [operation, soul, spec])

  const confirm = useCallback(() => {
    if (operation === 'delete') onConfirm(deleteData ? { deleteData: true } : undefined)
    else onConfirm(edited ? buildConfirmDraft() : undefined)
  }, [buildConfirmDraft, deleteData, edited, onConfirm, operation])
  const reject = useCallback(() => onReject(feedback.trim() || undefined), [feedback, onReject])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isFocusInChat(document.activeElement, chatRootRef?.current)) return
      if (shouldSuppressDecisionShortcut(e, chatRootRef?.current)) return
      if (hasOpenRadixOverlay()) return
      const target = e.target as HTMLElement | null
      const inEditable = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      if (inEditable) {
        if (e.key === 'Enter' && feedbackFocused && !e.isComposing) {
          e.preventDefault()
          reject()
        }
        return
      }
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        // Enter on the focused Deny button denies: the card's shortcut must not turn it into an approval.
        if (target && rejectRef.current?.contains(target)) reject()
        else confirm()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        reject()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [chatRootRef, feedbackFocused, confirm, reject])

  const updateSpec = (updater: (current: BotSpec) => BotSpec) => {
    setEdited(true)
    setSpec(updater)
  }

  const handleComputerChange = (nextComputer: BotComputer) => {
    updateSpec((current) => {
      let allowed: readonly HarnessId[] = BOT_HARNESS_IDS
      if (nextComputer.kind === 'host' && localHarnesses) {
        const enabled = BOT_HARNESS_IDS.filter((id) => isCatalogHarnessEnabled(localHarnesses, id))
        if (enabled.length) allowed = enabled
      } else if (nextComputer.kind === 'remote') {
        const env = environments.find((item) => item.environmentId === nextComputer.environmentId)
        if (env?.harnessIds.length) {
          const remoteCatalog = catalogFromHarnessIds(env.harnessIds)
          const enabled = BOT_HARNESS_IDS.filter((id) => isCatalogHarnessEnabled(remoteCatalog, id))
          if (enabled.length) allowed = enabled
        }
      }
      if (allowed.includes(current.runtime.harnessId)) {
        return { ...current, computer: nextComputer }
      }
      const nextHarness = allowed[0] ?? 'claude'
      const nextAcpId = isAcpProtocolHarness(nextHarness) ? acpAgentIdForHarness(nextHarness) : undefined
      return {
        ...current,
        computer: nextComputer,
        runtime: {
          harnessId: nextHarness,
          ...(nextAcpId ? { acpAgentId: nextAcpId } : {}),
        },
      }
    })
  }

  const handleHarnessChange = (next: { harnessId: HarnessId; acpAgentId?: string }) => {
    updateSpec((current) => ({
      ...current,
      runtime: {
        harnessId: next.harnessId,
        ...(next.acpAgentId ? { acpAgentId: next.acpAgentId } : {}),
      },
    }))
  }

  const handleRuntimePatch = (patch: Partial<LaunchRuntimeDraft>) => {
    updateSpec((current) => {
      const nextRuntime = { ...current.runtime }
      if ('model' in patch) {
        if (patch.model) nextRuntime.model = patch.model
        else delete nextRuntime.model
      }
      if ('effort' in patch) {
        if (patch.effort) nextRuntime.effort = patch.effort
        else delete nextRuntime.effort
      }
      if ('permissionMode' in patch) {
        if (patch.permissionMode) nextRuntime.permissionMode = patch.permissionMode
        else delete nextRuntime.permissionMode
      }
      if ('sandboxMode' in patch) {
        if (patch.sandboxMode) nextRuntime.sandboxMode = patch.sandboxMode
        else delete nextRuntime.sandboxMode
      }
      if ('options' in patch) {
        if (patch.options && Object.keys(patch.options).length) nextRuntime.options = patch.options
        else delete nextRuntime.options
      }
      if ('serviceTier' in patch) {
        if (HARNESS_PROFILE_OPTIONS[nextRuntime.harnessId].includes('fastMode') && typeof patch.serviceTier === 'string' && patch.serviceTier.trim()) {
          nextRuntime.serviceTier = patch.serviceTier.trim()
        } else {
          delete nextRuntime.serviceTier
        }
      }
      return { ...current, runtime: nextRuntime }
    })
  }

  const widenings = useMemo<BotWidening[]>(() => {
    if (!subject) return payload.widenings ?? []
    if (operation === 'create') return botSpecWidenings(null, spec)
    const base = new Set<BotWidening>(payload.widenings ?? [])
    for (const item of botSpecWidenings(subject.spec, spec)) base.add(item)
    return [...base]
  }, [operation, payload.widenings, spec, subject])

  const liveChanges = useMemo<BotSpecChange[]>(() => {
    if (operation !== 'update' || !subject) return []
    const base = new Map((payload.changes ?? []).map((change) => [change.field, change]))
    for (const edit of diffBotSpecs(subject.spec, spec)) {
      const prior = base.get(edit.field)
      base.set(edit.field, { field: edit.field, ...(prior?.from ? { from: prior.from } : edit.from ? { from: edit.from } : {}), ...(edit.to ? { to: edit.to } : {}) })
    }
    return [...base.values()]
  }, [operation, payload.changes, spec, subject])

  const remoteCatalog = remoteEnvId ? remoteCatalogs[remoteEnvId] : undefined
  const remoteMachineLabel = remoteEnvId
    ? environments.find((env) => env.environmentId === remoteEnvId)?.label ?? payload.environmentLabel ?? remoteEnvId
    : undefined

  const Icon = operation === 'delete' ? Trash2 : operation === 'update' ? Pencil : Bot
  const title = operation === 'delete'
    ? t(`${P}.deleteTitle`, { count: bots.length })
    : t(operation === 'update' ? `${P}.updateTitle` : `${P}.createTitle`)

  return (
    <div className="mx-3 mb-1 flex min-h-0 flex-col" data-bot-confirm={operation}>
      <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card p-3">
        <div className="mb-2 flex min-w-0 shrink-0 items-center gap-1.5 text-xs">
          <Icon className={cn('size-3.5 shrink-0', operation === 'delete' ? 'text-destructive' : 'text-foreground')} />
          <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
        </div>
        <div className="-mx-3 min-h-0 max-h-[min(65vh,36rem)] overflow-y-auto px-3">
          {operation === 'delete' ? (
            <div className="mb-3 space-y-1.5">
              <div className="max-h-48 space-y-0.5 overflow-y-auto rounded border border-border/50 bg-muted/20 p-1.5">
                {bots.map((bot, index) => (
                  <div key={bot.id ?? index} className="flex min-w-0 items-center gap-1.5 rounded px-2 py-1.5 text-xs">
                    <BotAvatar bot={bot.spec} />
                    <span className="truncate font-medium text-foreground">{bot.spec.name}</span>
                  </div>
                ))}
              </div>
              <BotDeleteDataOption bots={bots.map((bot) => bot.spec)} rooms={payload.rooms} deleteData={deleteData} onDeleteDataChange={setDeleteData} />
            </div>
          ) : subject ? (
            <div className="mb-2 space-y-2">
              <Widenings widenings={widenings} />
              {operation === 'update' && liveChanges.length > 0 && (
                <div className="space-y-1 rounded-md border border-border/50 bg-muted/20 px-2 py-1.5">
                  {liveChanges.map((change) => <ChangeRow key={change.field} change={change} />)}
                </div>
              )}

              <BotConfirmIdentity
                name={spec.name}
                description={spec.description}
                avatar={spec.avatar}
                onChangeName={(name) => updateSpec((current) => ({ ...current, name }))}
                onChangeDescription={(description) => updateSpec((current) => ({ ...current, description }))}
                onChangeAvatar={(avatar) => updateSpec((current) => ({ ...current, avatar }))}
              />

              <div className="space-y-0.5">
                <BotConfirmComputer
                  computer={spec.computer}
                  environments={environments}
                  isMain={subject.isMain}
                  highlight={widenings.includes('computer')}
                  onChange={handleComputerChange}
                />

                <Row label={t(`${P}.fields.harnessId`)}>
                  <BotHarnessSelect
                    harnessId={spec.runtime.harnessId}
                    acpAgentId={spec.runtime.acpAgentId}
                    computer={spec.computer}
                    environments={environments}
                    onSelect={handleHarnessChange}
                  />
                </Row>

                {!subject.isMain && (
                  <BotConfirmProjects
                    projects={spec.projects ?? []}
                    computer={spec.computer}
                    connectionId={selectedConnectionId}
                    highlight={widenings.includes('projects')}
                    onChange={(projects) => updateSpec((current) => ({ ...current, projects: projects.length ? projects : undefined }))}
                  />
                )}
              </div>

              <BotConfirmRuntime
                spec={spec}
                initialSpec={subject.spec}
                initialEditor={editor}
                edited={edited}
                runtimeDraft={runtimeDraft}
                remoteCatalog={remoteCatalog}
                remoteMachineLabel={remoteMachineLabel}
                remoteRefreshing={remoteEnvId ? remoteRefreshing[remoteEnvId] : undefined}
                onRetryRemote={remoteEnvId ? () => retryRemoteCatalog(remoteEnvId) : undefined}
                onRefreshRemote={remoteEnvId ? () => refreshRemoteCatalog(remoteEnvId) : undefined}
                onChange={handleRuntimePatch}
              />

              {operation === 'create' && (
                <div className="rounded-md border border-border/50">
                  <button
                    type="button"
                    aria-expanded={soulOpen}
                    onClick={() => setSoulOpen((open) => !open)}
                    className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/30"
                  >
                    <span>{t(`${P}.fields.soul`)}</span>
                    <ChevronDown className={cn('size-3 transition-transform', soulOpen && 'rotate-180')} />
                  </button>
                  {soulOpen && (
                    <div className="border-t border-border/50 p-2">
                      <textarea
                        value={soul}
                        rows={5}
                        onChange={(e) => {
                          setEdited(true)
                          setSoul(e.target.value)
                        }}
                        placeholder={t(`${P}.soulPlaceholder`)}
                        aria-label={t(`${P}.fields.soul`)}
                        className="w-full resize-y rounded-md border border-border/70 bg-background/60 px-2 py-1.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </div>
        <div className="shrink-0">
          <ApproveRejectBar
            approveRef={approveRef}
            rejectRef={rejectRef}
            feedbackRef={feedbackRef}
            onApprove={confirm}
            onReject={reject}
            pending={pending}
            approveLabel={t('chat.permission.allow')}
            rejectLabel={t('chat.permission.deny')}
            feedback={{ value: feedback, onChange: setFeedback, focused: feedbackFocused, onFocusChange: setFeedbackFocused }}
          />
        </div>
      </div>
    </div>
  )
}

export function BotConfirmPromptContainer({ request }: { request: PermissionRequest }) {
  const { pending, respond } = usePermissionDecision(request.requestId)
  const payload = request.botConfirm
  const handleConfirm = useCallback((draft?: BotConfirmDraft | BotDeleteDraft) => {
    const content = draft ? { [BOT_DRAFT_FIELD]: JSON.stringify(draft) } : {}
    void respond(true, { formAnswers: content })
  }, [respond])
  const handleReject = useCallback((feedback?: string) => {
    void respond(false, { reason: feedback, formAnswers: feedback ? { feedback } : {} })
  }, [respond])
  if (!payload) return null
  return <BotConfirmPrompt payload={payload} pending={pending} onConfirm={handleConfirm} onReject={handleReject} />
}
