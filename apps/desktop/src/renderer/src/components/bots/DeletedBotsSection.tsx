import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Button } from '@superone/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import type { DeletedBotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { SettingsRow, SettingsSection } from '../settings/SettingsSection'

const P = 'settings.bots.deleted'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * Bots that were deleted but not purged: each can come back with its soul,
 * memory and tools, or have its home folder deleted for good. Nothing shows
 * while there is none.
 */
export function DeletedBotsSection({ api }: { api: BotManagementAPI }) {
  const { t, i18n } = useTranslation()
  const [bots, setBots] = useState<DeletedBotSummary[]>([])
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [purging, setPurging] = useState<DeletedBotSummary | null>(null)
  const revision = useRef(0)

  const load = useCallback(async () => {
    const current = ++revision.current
    try {
      const rows = await api.deleted()
      if (revision.current !== current) return
      setBots(rows)
      setError('')
    } catch (err) {
      if (revision.current === current) setError(message(err))
    }
  }, [api])

  useEffect(() => {
    const revisions = revision
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load sets state only after awaiting the deleted list
    void load()
    const stop = api.onChanged(() => { void load() })
    return () => {
      ++revisions.current
      stop()
    }
  }, [api, load])

  const run = async (bot: DeletedBotSummary, action: () => Promise<unknown>, done: string) => {
    if (busyId) return
    setBusyId(bot.id)
    try {
      await action()
      toast.success(t(done, { name: bot.name }))
      setPurging(null)
    } catch (err) {
      toast.error(message(err))
    } finally {
      // Also after a failure: the bot may be gone, or no longer restorable.
      await load()
      setBusyId(null)
    }
  }

  if (!error && bots.length === 0) return null
  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, { dateStyle: 'medium' })

  return (
    <SettingsSection title={t(`${P}.title`)} description={t(`${P}.description`)}>
      <div data-deleted-bots="">
        {error && (
          <Alert variant="destructive" className="m-3 w-auto">
            <AlertDescription>
              {t(`${P}.loadFailed`)} {error}
              <Button variant="link" onClick={() => void load()}>{t('common.retry')}</Button>
            </AlertDescription>
          </Alert>
        )}
        {bots.map((bot) => (
          <SettingsRow
            key={bot.id}
            data-deleted-bot={bot.id}
            label={(
              <span className="flex min-w-0 items-center gap-2">
                <BotMascotAvatar bot={{ name: bot.name, avatar: bot.avatar }} size="sm" interactive={false} />
                <span className="min-w-0 truncate" title={bot.name}>{bot.name}</span>
              </span>
            )}
            description={(
              <>
                {t(`${P}.deletedOn`, { date: date.format(new Date(bot.deletedAt)) })}
                {!bot.restorable && <> · {t(`${P}.homeMissing`)}</>}
              </>
            )}
          >
            <Button size="sm" variant="outline" disabled={!bot.restorable || busyId !== null} onClick={() => void run(bot, () => api.restore(bot.id), `${P}.restored`)}>
              {busyId === bot.id && !purging ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />}
              {t(`${P}.restore`)}
            </Button>
            <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={busyId !== null} onClick={() => setPurging(bot)}>
              <Trash2 className="size-4" />
              {t(`${P}.purge`)}
            </Button>
          </SettingsRow>
        ))}
      </div>

      <Dialog open={purging !== null} onOpenChange={(open) => { if (!open && !busyId) setPurging(null) }}>
        <DialogContent showCloseButton={!busyId}>
          <DialogHeader>
            <DialogTitle>{t(`${P}.purgeTitle`, { name: purging?.name })}</DialogTitle>
            <DialogDescription>
              {t(`${P}.purgeDescription`)}
              {purging?.computer === 'remote' && <> {t(`${P}.purgeElsewhere`)}</>}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPurging(null)} disabled={busyId !== null}>{t('common.cancel')}</Button>
            <Button variant="destructive" disabled={busyId !== null} onClick={() => { if (purging) void run(purging, () => api.purge(purging.id), `${P}.purged`) }}>
              {busyId && <Loader2 className="size-4 animate-spin" />}
              {t(`${P}.purge`)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsSection>
  )
}
