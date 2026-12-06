import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, ChevronDown, Download, Loader2, Pause, Pencil, Play, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { Input } from '@superone/ui/components/ui/input'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import {
  botPermissionMode,
  botRuntimeOnHarness,
  type BotAvatar as BotAvatarValue,
  type BotSummary,
} from '@superone/shared/bot'
import { isEnvironment } from '@superone/shared/environment/client-view'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { roomsEndedWithout } from '@superone/shared/bot-rooms'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { BotMascotAvatar, resolveBotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { BotAvatarPicker } from './BotAvatarPicker'
import { BotDeleteDataOption } from './BotDeleteDataOption'
import { botPauseMessage } from './bot-pause'
import { BotFilesPanel } from './BotFilesPanel'
import { BotHarnessIcon, BotHarnessSelect } from './BotHarnessSelect'
import { BotAccessPanel } from './BotAccessPanel'
import { BotSandboxPanel } from './BotSandboxPanel'
import { BotToolsPanel } from './BotToolsPanel'

const P = 'settings.bots'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export interface BotProfilePanelProps {
  botId: string
  api?: BotManagementAPI
  onClose?: () => void
  onTitleChange?: (name: string) => void
  onOpenSession?: (projectPath: string, sessionId: string) => void | Promise<void>
}

function DefinitionRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2 text-xs @md:flex-row @md:items-baseline @md:gap-3">
      <span className="shrink-0 text-muted-foreground @md:w-28">{label}</span>
      <span className="min-w-0 flex-1 whitespace-pre-line break-words text-foreground">{value}</span>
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
  children,
}: {
  title: string
  description?: string
  collapsible?: boolean
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="overflow-hidden rounded-lg border border-border/60 bg-muted/25">
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors hover:bg-muted/40"
        >
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-foreground">{title}</h3>
            {description && open && <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{description}</p>}
          </div>
          <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', !open && '-rotate-90')} />
        </button>
      ) : (
        <div className="px-3 py-2.5">
          <h3 className="text-xs font-semibold text-foreground">{title}</h3>
          {description && <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{description}</p>}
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

export function BotProfilePanel({ botId, api = window.app.bots, onClose, onTitleChange, onOpenSession }: BotProfilePanelProps) {
  const { t } = useTranslation()
  const [bots, setBots] = useState<BotSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteData, setDeleteData] = useState(false)
  const [endedRooms, setEndedRooms] = useState<string[]>([])
  const [editing, setEditing] = useState<{ name: string; description: string; avatar: BotAvatarValue } | null>(null)
  const [remoteLabels, setRemoteLabels] = useState<Record<string, string>>({})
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
      await onOpenSession?.(updated.homePath, updated.homeSessionId)
    }
  })

  return (
    <div className="@container h-full overflow-y-auto" data-bot-profile={botId}>
      <div className="mx-auto max-w-2xl space-y-4 p-4">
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
            <div className="space-y-3" data-bot-detail={bot.id}>
              <div className="flex items-start gap-2.5">
                <BotMascotAvatar bot={bot} size="md" state={bot.state} className="mt-0.5" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="break-words text-base font-semibold leading-tight">{bot.name}</h2>
                    <Badge variant="outline">{t(`bots.state.${bot.harnessDisabled ? 'harnessDisabled' : bot.state}`)}</Badge>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <BotHarnessIcon harnessId={bot.harnessId} acpAgentId={bot.acpAgentId} size={14} />
                    <span>{HARNESS_CAPABILITIES[bot.harnessId]?.displayName ?? bot.harnessId}</span>
                  </div>
                </div>
              </div>
              {bot.description && (
                <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                  {bot.description}
                </p>
              )}
              {bot.harnessDisabled && (
                <Alert data-testid="bot-harness-disabled-hint">
                  <AlertDescription className="text-xs">
                    {t(`${P}.harnessDisabledHint`, { harness: HARNESS_CAPABILITIES[bot.harnessId]?.displayName ?? bot.harnessId })}
                  </AlertDescription>
                </Alert>
              )}
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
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
                  <Pencil className="size-3.5" />
                  {t('common.edit')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run(async () => {
                    const pause = bot.state !== 'paused'
                    const result = await api.setPaused(bot.id, pause)
                    // Stopping its work is worth saying; a plain pause shows on the button.
                    if (result.stoppedWorkSessions > 0) toast.success(botPauseMessage(t, bot.name, pause, result))
                  })}
                >
                  {bot.state === 'paused' ? <><Play className="size-3.5" />{t(`${P}.resume`)}</> : <><Pause className="size-3.5" />{t(`${P}.pause`)}</>}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run(async () => {
                    const file = await api.exportBot(bot.id)
                    if (file) toast.success(t(`${P}.exported`, { file }))
                  })}
                >
                  <Download className="size-3.5" />
                  {t(`${P}.export`)}
                </Button>
                {!bot.isMain && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => { setDeleteData(false); setDeleting(true); void loadEndedRooms(bot.id) }}>
                    <Trash2 className="size-3.5" />
                    {t('common.delete')}
                  </Button>
                )}
              </div>
            </div>

            <ProfileSection title={t(`${P}.definition`)} collapsible defaultOpen>
              <div className="divide-y divide-border/60">
                <div className="flex min-w-0 flex-col gap-1 px-3 py-2 text-xs @md:flex-row @md:items-center @md:gap-3">
                  <span className="shrink-0 text-muted-foreground @md:w-28">{t(`${P}.fields.harness`)}</span>
                  <div className="min-w-0 flex-1">
                    <BotHarnessSelect
                      harnessId={bot.harnessId}
                      acpAgentId={bot.acpAgentId}
                      computer={bot.spec.computer}
                      disabled={busy}
                      onSelect={(next) => void switchHarness(next)}
                    />
                  </div>
                </div>
                <DefinitionRow label={t(`${P}.fields.model`)} value={bot.spec.runtime.model ?? t(`${P}.userDefault`)} />
                <DefinitionRow label={t(`${P}.fields.permissionMode`)} value={botPermissionMode(bot.spec.runtime) ?? t(`${P}.harnessDefault`)} />
                <DefinitionRow
                  label={t(`${P}.fields.computer`)}
                  value={
                    bot.spec.computer.kind === 'remote'
                      ? `${t('chat.permission.bot.computer.remote')} · ${remoteLabels[bot.spec.computer.environmentId] ?? bot.spec.computer.environmentId}`
                      : t(`chat.permission.bot.computer.${bot.spec.computer.kind}`)
                  }
                />
                <DefinitionRow
                  label={t(`${P}.fields.projects`)}
                  value={bot.isMain ? t(`${P}.allProjects`) : (bot.spec.projects?.map((project) => project.path).join('\n') || t('chat.permission.bot.noProjects'))}
                />
                <DefinitionRow label={t(`${P}.fields.home`)} value={bot.homePath} />
                <CheckoutsRow key={bot.id} api={api} botId={bot.id} label={t(`${P}.fields.checkouts`)} empty={t(`${P}.noCheckouts`)} />
              </div>
            </ProfileSection>

            {bot.spec.computer.kind === 'sandbox' && (
              <ProfileSection title={t(`${P}.sandbox.title`)} description={t(`${P}.sandbox.description`)} collapsible defaultOpen>
                <BotSandboxPanel bot={bot} api={api} />
              </ProfileSection>
            )}

            <ProfileSection title={t(`${P}.access.title`)} description={t(`${P}.access.description`)} collapsible defaultOpen>
              <BotAccessPanel bot={bot} api={api} />
            </ProfileSection>

            <ProfileSection title={t(`${P}.learning`)}>
              <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-medium text-foreground">{t(`${P}.reviewLabel`)}</p>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">{t(`${P}.reviewDescription`)}</p>
                </div>
                <Switch
                  aria-label={t(`${P}.reviewLabel`)}
                  checked={bot.reviewEnabled}
                  disabled={busy}
                  onCheckedChange={(enabled) => void run(() => api.setReviewEnabled(bot.id, enabled))}
                />
              </div>
            </ProfileSection>

            <ProfileSection title={t(`${P}.tools.title`)} description={t(`${P}.tools.description`)} collapsible defaultOpen={false}>
              <BotToolsPanel key={bot.id} botId={bot.id} api={api} />
            </ProfileSection>

            <ProfileSection title={t(`${P}.filesTitle`)} description={t(`${P}.filesDescription`)} collapsible defaultOpen={false}>
              <div className="space-y-2 p-3">
                <BotFilesPanel key={bot.id} botId={bot.id} api={api} includeUserFile={false} />
                <p className="text-[11px] text-muted-foreground">{t('bots.panel.sharedUserNote')}</p>
              </div>
            </ProfileSection>

            <p className="text-[11px] leading-relaxed text-muted-foreground">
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
