import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, Bot, Loader2, Save } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Button } from '@superone/ui/components/ui/button'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { SettingsFootnote } from './settings/SettingsFootnote'
import { SettingsPage, SettingsRow, SettingsSection } from './settings/SettingsSection'

const P = 'settings.bots'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export interface BotsPageProps {
  api?: BotManagementAPI
  onOpenNotifications?: () => void
}

export function BotsPage({ api = window.app.bots, onOpenNotifications }: BotsPageProps) {
  const { t } = useTranslation()
  const [anchorBotId, setAnchorBotId] = useState<string | null>(null)
  const [userPath, setUserPath] = useState('')
  const [text, setText] = useState('')
  const [saved, setSaved] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const revision = useRef(0)

  const load = useCallback(async () => {
    const current = ++revision.current
    setLoading(true)
    setError('')
    try {
      const rows = await api.list()
      if (revision.current !== current) return
      const target = rows.find((row) => row.isMain) ?? rows[0] ?? null
      if (!target) {
        setAnchorBotId(null)
        setUserPath('')
        setText('')
        setSaved('')
        return
      }
      const [files, content] = await Promise.all([
        api.files(target.id),
        api.readFile(target.id, { kind: 'user' }),
      ])
      if (revision.current !== current) return
      setAnchorBotId(target.id)
      setUserPath(files.userPath)
      setText(content)
      setSaved(content)
    } catch (err) {
      if (revision.current === current) setError(message(err))
    } finally {
      if (revision.current === current) setLoading(false)
    }
  }, [api])

  useEffect(() => {
    void load()
    return () => { ++revision.current }
  }, [load])

  const save = async () => {
    if (!anchorBotId || saving) return
    setSaving(true)
    try {
      await api.writeFile(anchorBotId, { kind: 'user' }, text)
      setSaved(text)
      toast.success(t(`${P}.files.saved`))
    } catch (err) {
      toast.error(message(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsPage title={t(`${P}.title`)} description={t(`${P}.subtitle`)}>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {error}
            <Button variant="link" onClick={() => void load()}>{t('common.retry')}</Button>
          </AlertDescription>
        </Alert>
      ) : loading ? (
        <div className="space-y-3" aria-label={t('common.loading')}>
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : !anchorBotId ? (
        <div className="flex flex-col items-center gap-3 py-12 text-center text-muted-foreground">
          <Bot className="size-8" />
          <p>{t(`${P}.empty`)}</p>
        </div>
      ) : (
        <SettingsSection
          title={t(`${P}.sharedProfileTitle`)}
          description={t(`${P}.sharedProfileDescription`)}
        >
          <div className="space-y-2.5 p-3" data-bot-shared-user>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <p className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={userPath}>
                {userPath}
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={saving || text === saved}
                onClick={() => void save()}
              >
                {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
                {t('common.save')}
              </Button>
            </div>
            <textarea
              aria-label={userPath || t(`${P}.sharedProfileTitle`)}
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              placeholder={t(`${P}.files.placeholder`)}
              className="min-h-64 w-full resize-y rounded-md border border-border bg-background p-2.5 font-mono text-xs leading-5 focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <p className="text-xs text-muted-foreground">{t(`${P}.files.userHint`)}</p>
          </div>
        </SettingsSection>
      )}

      {onOpenNotifications && (
        <SettingsSection title={t(`${P}.notificationsTitle`)}>
          <SettingsRow
            label={t(`${P}.notificationsTitle`)}
            description={t(`${P}.notificationsDescription`)}
          >
            <Button size="sm" variant="outline" onClick={onOpenNotifications}>
              <Bell className="size-4" />
              {t(`${P}.notificationsAction`)}
            </Button>
          </SettingsRow>
        </SettingsSection>
      )}

      <SettingsFootnote>{t(`${P}.perBotHint`)}</SettingsFootnote>
    </SettingsPage>
  )
}
