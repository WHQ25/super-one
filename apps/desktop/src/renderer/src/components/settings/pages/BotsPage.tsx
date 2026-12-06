import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, Bot, Loader2, Save } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Button } from '@superone/ui/components/ui/button'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { DeletedBotsSection } from '../../bots/DeletedBotsSection'
import { SettingsFootnote } from '../SettingsFootnote'
import { SettingsPage, SettingsRow, SettingsSection } from '../SettingsSection'

const P = 'settings.bots'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export interface BotsPageProps {
  api?: BotManagementAPI
  onOpenNotifications?: () => void
}

function SharedFileSection({
  api,
  anchorBotId,
  kind,
  filePath,
  initialText,
  title,
  description,
  hint,
}: {
  api: BotManagementAPI
  anchorBotId: string
  kind: 'user' | 'machine'
  filePath: string
  initialText: string
  title: string
  description: string
  hint: string
}) {
  const { t } = useTranslation()
  // Seeded once: `load()` runs only while this section is unmounted (first
  // mount, or retry from the error state). Re-syncing from `initialText` in
  // an effect would reset an edit made before the mount's effects flush.
  const [text, setText] = useState(initialText)
  const [saved, setSaved] = useState(initialText)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      await api.writeFile(anchorBotId, { kind }, text)
      setSaved(text)
      toast.success(t(`${P}.files.saved`))
    } catch (err) {
      toast.error(message(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsSection title={title} description={description}>
      <div
        className="space-y-2.5 p-3"
        {...(kind === 'user' ? { 'data-bot-shared-user': '' } : { 'data-bot-shared-machine': '' })}
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <p className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={filePath}>
            {filePath}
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
          aria-label={filePath || title}
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          placeholder={t(`${P}.files.placeholder`)}
          className="min-h-64 w-full resize-y rounded-md border border-border bg-background p-2.5 font-mono text-xs leading-5 focus:outline-none focus:ring-1 focus:ring-ring"
        />
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
    </SettingsSection>
  )
}

export function BotsPage({ api = window.app.bots, onOpenNotifications }: BotsPageProps) {
  const { t } = useTranslation()
  const [anchorBotId, setAnchorBotId] = useState<string | null>(null)
  const [userPath, setUserPath] = useState('')
  const [userText, setUserText] = useState('')
  const [machinePath, setMachinePath] = useState('')
  const [machineText, setMachineText] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const revision = useRef(0)

  // Callers bump the revision and show loading first.
  const fetchFiles = useCallback(async (current: number) => {
    try {
      const rows = await api.list()
      if (revision.current !== current) return
      const target = rows.find((row) => row.isMain) ?? rows[0] ?? null
      if (!target) {
        setAnchorBotId(null)
        setUserPath('')
        setUserText('')
        setMachinePath('')
        setMachineText('')
        return
      }
      const [files, nextUserText, nextMachineText] = await Promise.all([
        api.files(target.id),
        api.readFile(target.id, { kind: 'user' }),
        api.readFile(target.id, { kind: 'machine' }),
      ])
      if (revision.current !== current) return
      setAnchorBotId(target.id)
      setUserPath(files.userPath)
      setUserText(nextUserText)
      setMachinePath(files.machinePath)
      setMachineText(nextMachineText)
    } catch (err) {
      if (revision.current === current) setError(message(err))
    } finally {
      if (revision.current === current) setLoading(false)
    }
  }, [api])

  const load = useCallback(() => {
    const current = ++revision.current
    setLoading(true)
    setError('')
    void fetchFiles(current)
  }, [fetchFiles])

  // A new api reloads, so it shows loading in the same render.
  const [loadedApi, setLoadedApi] = useState(api)
  if (loadedApi !== api) {
    setLoadedApi(api)
    setLoading(true)
    setError('')
  }

  useEffect(() => {
    const latestRevision = revision
    void fetchFiles(++latestRevision.current)
    return () => { ++latestRevision.current }
  }, [fetchFiles])

  return (
    <SettingsPage title={t(`${P}.title`)} description={t(`${P}.subtitle`)}>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {error}
            <Button variant="link" onClick={load}>{t('common.retry')}</Button>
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
        <>
          <SharedFileSection
            api={api}
            anchorBotId={anchorBotId}
            kind="user"
            filePath={userPath}
            initialText={userText}
            title={t(`${P}.sharedProfileTitle`)}
            description={t(`${P}.sharedProfileDescription`)}
            hint={t(`${P}.files.userHint`)}
          />
          <SharedFileSection
            api={api}
            anchorBotId={anchorBotId}
            kind="machine"
            filePath={machinePath}
            initialText={machineText}
            title={t(`${P}.machineProfileTitle`)}
            description={t(`${P}.machineProfileDescription`)}
            hint={t(`${P}.files.machineHint`)}
          />
        </>
      )}

      <DeletedBotsSection api={api} />

      {onOpenNotifications && (
        <SettingsSection sectionId="bots-notifications" title={t(`${P}.notificationsTitle`)}>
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
