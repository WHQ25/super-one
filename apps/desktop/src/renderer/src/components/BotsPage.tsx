import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, Loader2, MessageSquare, Pause, Play, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Badge } from '@superone/ui/components/ui/badge'
import { Input } from '@superone/ui/components/ui/input'
import { Switch } from '@superone/ui/components/ui/switch'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { botPermissionMode, formatUnreadCount, type BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { SettingsNavGroup, SettingsNavItem } from './settings/SettingsNav'
import { SettingsPage, SettingsRow, SettingsSection } from './settings/SettingsSection'
import { BotAvatar } from './sidebar/BotRow'
import { BotFilesPanel } from './bots/BotFilesPanel'
import { BotRoutinesPanel } from './bots/BotRoutinesPanel'
import { BotSandboxPanel } from './bots/BotSandboxPanel'
import { BotToolsPanel } from './bots/BotToolsPanel'
import { BotRoomsPanel } from './rooms/BotRoomsPanel'
import { BotImportDialog } from './bots/BotImportDialog'
import type { BotImportPreview } from '@superone/shared/bot-management'

const P = 'settings.bots'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export interface BotsPageProps {
  api?: BotManagementAPI
  /** Opens a bot's Home Thread in the main view. */
  onOpenHome?: (home: { projectPath: string; sessionId: string }) => void | Promise<void>
  /** Opens a room over the main chat. */
  onOpenRoom?: (roomId: string) => void
}

/** The bot's own checkouts under its home; it removes them itself. */
function CheckoutsRow({ api, botId, label, empty }: { api: BotManagementAPI; botId: string; label: string; empty: string }) {
  const [paths, setPaths] = useState<string[] | null>(null)
  useEffect(() => {
    let alive = true
    void api.checkouts(botId).then((value) => { if (alive) setPaths(value) }).catch(() => { if (alive) setPaths([]) })
    return () => { alive = false }
  }, [api, botId])
  return <DefinitionRow label={label} value={paths === null ? '…' : paths.length ? paths.join('\n') : empty} />
}

function DefinitionRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-baseline gap-3 px-3 py-2 text-sm">
      <span className="w-36 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 whitespace-pre-line break-words">{value}</span>
    </div>
  )
}

/** Settings → Agent → Bots: every bot, its definition, and what the user does with it. New bots come from the main bot. */
export function BotsPage({ api = window.app.bots, onOpenHome, onOpenRoom }: BotsPageProps) {
  const { t } = useTranslation()
  const [bots, setBots] = useState<BotSummary[]>([])
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [editing, setEditing] = useState<{ name: string; description: string; emoji: string } | null>(null)
  const [importing, setImporting] = useState<BotImportPreview | null>(null)
  const revision = useRef(0)

  const load = useCallback(async (quiet = false) => {
    const current = ++revision.current
    if (!quiet) setLoading(true)
    setError('')
    try {
      const rows = await api.list()
      if (revision.current !== current) return
      setBots(rows)
      setSelected((previous) => rows.some((row) => row.id === previous) ? previous : rows[0]?.id ?? '')
    } catch (err) {
      if (revision.current === current) setError(message(err))
    } finally {
      if (revision.current === current) setLoading(false)
    }
  }, [api])
  useEffect(() => {
    void load()
    const stop = api.onChanged(() => { void load(true) })
    return () => { ++revision.current; stop() }
  }, [api, load])

  const bot = bots.find((row) => row.id === selected) ?? null
  const main = bots.find((row) => row.isMain) ?? null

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
  const open = (target: BotSummary) => run(async () => {
    const home = await api.openHome(target.id)
    await onOpenHome?.(home)
  })
  const save = () => bot && editing && run(async () => {
    const emoji = editing.emoji.trim()
    await api.update({
      id: bot.id,
      spec: {
        ...bot.spec,
        name: editing.name,
        description: editing.description,
        ...(emoji ? { avatar: { ...bot.spec.avatar, emoji } } : { avatar: undefined }),
      },
    })
    setEditing(null)
  })
  const remove = () => bot && run(async () => {
    await api.delete(bot.id)
    setDeleting(false)
  })

  return (
    <div className="@container h-full">
      <SettingsPage
        title={t(`${P}.title`)}
        description={t(`${P}.subtitle`)}
        className="max-w-5xl"
        actions={<>
          <IconButton tooltip={t('common.refresh')} aria-label={t('common.refresh')} onClick={() => void load()} disabled={loading || busy}>
            <RefreshCw className="size-4" />
          </IconButton>
          <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => void run(async () => { const preview = await api.importPreview(); if (preview) setImporting(preview) })}>{t(`${P}.import.open`)}</Button>
          {main && <Button size="sm" disabled={busy} onClick={() => void open(main)}><MessageSquare className="size-4" />{t(`${P}.askMain`, { name: main.name })}</Button>}
        </>}
      >
        {error ? (
          <Alert variant="destructive"><AlertDescription>{error}<Button variant="link" onClick={() => void load()}>{t('common.retry')}</Button></AlertDescription></Alert>
        ) : loading ? (
          <div className="space-y-3" aria-label={t('common.loading')}><Skeleton className="h-10 w-48" /><Skeleton className="h-48 w-full" /></div>
        ) : !bot ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center text-muted-foreground"><Bot className="size-8" /><p>{t(`${P}.empty`)}</p></div>
        ) : (
          <div className="grid min-w-0 gap-6 @3xl:grid-cols-[220px_minmax(0,1fr)]">
            <nav aria-label={t(`${P}.title`)}>
              <SettingsNavGroup label={t(`${P}.list`)}>
                {bots.map((row) => (
                  <SettingsNavItem key={row.id} selected={row.id === bot.id} dimmed={row.state === 'paused'} onClick={() => setSelected(row.id)} icon={<BotAvatar bot={row} />}>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate">{row.name}</span>
                      {row.unread > 0 && <span className="rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">{formatUnreadCount(row.unread)}</span>}
                    </span>
                  </SettingsNavItem>
                ))}
              </SettingsNavGroup>
            </nav>
            <div className="min-w-0 space-y-5" data-bot-detail={bot.id}>
              <div className="flex flex-wrap items-start justify-between gap-3 pt-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <BotAvatar bot={bot} className="size-7 text-lg" />
                    <h3 className="break-words text-lg font-semibold">{bot.name}</h3>
                    {bot.isMain && <Badge variant="secondary">{t(`${P}.mainBadge`)}</Badge>}
                    <Badge variant="outline">{t(`bots.state.${bot.state}`)}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">{HARNESS_CAPABILITIES[bot.harnessId]?.displayName ?? bot.harnessId}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void open(bot)}><MessageSquare className="size-4" />{t(`${P}.openHome`)}</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing({ name: bot.name, description: bot.description, emoji: bot.avatar?.emoji ?? '' })}>{t('common.edit')}</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.setPaused(bot.id, bot.state !== 'paused'))}>
                    {bot.state === 'paused' ? <><Play className="size-4" />{t(`${P}.resume`)}</> : <><Pause className="size-4" />{t(`${P}.pause`)}</>}
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => { const file = await api.exportBot(bot.id); if (file) toast.success(t(`${P}.exported`, { file })) })}>{t(`${P}.export`)}</Button>
                  {!bot.isMain && <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeleting(true)}>{t('common.delete')}</Button>}
                </div>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{bot.description}</p>
              <SettingsSection title={t(`${P}.definition`)}>
                <div className="divide-y divide-border/60">
                  <DefinitionRow label={t(`${P}.fields.model`)} value={bot.spec.runtime.model ?? t(`${P}.userDefault`)} />
                  <DefinitionRow label={t(`${P}.fields.permissionMode`)} value={botPermissionMode(bot.spec.runtime) ?? t(`${P}.harnessDefault`)} />
                  <DefinitionRow label={t(`${P}.fields.computer`)} value={t(`chat.permission.bot.computer.${bot.spec.computer.kind}`)} />
                  <DefinitionRow label={t(`${P}.fields.projects`)} value={bot.spec.projects?.map((project) => project.path).join('\n') || t('chat.permission.bot.noProjects')} />
                  <DefinitionRow label={t(`${P}.fields.home`)} value={bot.homePath} />
                  <CheckoutsRow key={bot.id} api={api} botId={bot.id} label={t(`${P}.fields.checkouts`)} empty={t(`${P}.noCheckouts`)} />
                </div>
              </SettingsSection>
              {bot.spec.computer.kind === 'sandbox' && (
                <SettingsSection title={t(`${P}.sandbox.title`)} description={t(`${P}.sandbox.description`)}>
                  <BotSandboxPanel bot={bot} api={api} />
                </SettingsSection>
              )}
              <SettingsSection title={t(`${P}.routines.title`)} description={t(`${P}.routines.description`)}>
                <BotRoutinesPanel key={bot.id} botId={bot.id} api={api} />
              </SettingsSection>
              <SettingsSection title={t(`${P}.tools.title`)} description={t(`${P}.tools.description`)}>
                <BotToolsPanel key={bot.id} botId={bot.id} api={api} />
              </SettingsSection>
              <SettingsSection title={t(`${P}.filesTitle`)} description={t(`${P}.filesDescription`)}>
                <div className="p-3"><BotFilesPanel key={bot.id} botId={bot.id} api={api} /></div>
              </SettingsSection>
              <SettingsSection title={t(`${P}.learning`)}>
                <SettingsRow label={t(`${P}.reviewLabel`)} description={t(`${P}.reviewDescription`)}>
                  <Switch
                    aria-label={t(`${P}.reviewLabel`)}
                    checked={bot.reviewEnabled}
                    disabled={busy}
                    onCheckedChange={(enabled) => void run(() => api.setReviewEnabled(bot.id, enabled))}
                  />
                </SettingsRow>
              </SettingsSection>
              <p className="text-xs leading-relaxed text-muted-foreground">{t(`${P}.changeHint`, { name: main?.name ?? 'SuperBot' })}</p>
            </div>
          </div>
        )}
        {!loading && !error && bots.length > 0 && (
          <SettingsSection title={t(`${P}.rooms.title`)} description={t(`${P}.rooms.description`)}>
            <BotRoomsPanel api={api} bots={bots} onOpenRoom={onOpenRoom} />
          </SettingsSection>
        )}
      </SettingsPage>
      {importing && (
        <BotImportDialog
          preview={importing}
          onCancel={() => { void api.importCancel(importing.token); setImporting(null) }}
          onImport={async (spec) => {
            try {
              const created = await api.importBot({ token: importing.token, spec })
              setImporting(null)
              setSelected(created.id)
              toast.success(t(`${P}.import.done`, { name: created.name }))
            } catch (err) {
              toast.error(message(err))
            }
          }}
        />
      )}
      <Dialog open={!!editing} onOpenChange={(value) => { if (!value && !busy) setEditing(null) }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader><DialogTitle>{t(`${P}.editTitle`)}</DialogTitle><DialogDescription>{t(`${P}.editHint`)}</DialogDescription></DialogHeader>
          {editing && (
            <div className="space-y-3">
              <label className="block space-y-1 text-sm"><span>{t(`${P}.fields.name`)}</span><Input value={editing.name} maxLength={60} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
              <label className="block space-y-1 text-sm"><span>{t(`${P}.fields.emoji`)}</span><Input value={editing.emoji} maxLength={8} onChange={(e) => setEditing({ ...editing, emoji: e.target.value })} /></label>
              <label className="block space-y-1 text-sm"><span>{t(`${P}.fields.description`)}</span><Input value={editing.description} maxLength={500} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></label>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)} disabled={busy}>{t('common.cancel')}</Button>
            <Button onClick={() => void save()} disabled={busy || !editing?.name.trim() || !editing?.description.trim()}>{busy && <Loader2 className="size-4 animate-spin" />}{t('common.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={deleting} onOpenChange={(value) => { if (!busy) setDeleting(value) }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader><DialogTitle>{t(`${P}.deleteTitle`, { name: bot?.name })}</DialogTitle><DialogDescription>{t(`${P}.deleteHint`)}</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(false)} disabled={busy}>{t('common.cancel')}</Button>
            <Button variant="destructive" onClick={() => void remove()} disabled={busy}>{busy && <Loader2 className="size-4 animate-spin" />}{t('common.delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
