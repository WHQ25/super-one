import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Copy, FileText, Loader2, Save } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import { Badge } from '@superone/ui/components/ui/badge'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { cn } from '@superone/ui/lib/utils'
import { botNoteMachineTarget, type BotFileRef, type BotFilesView, type BotManagementAPI, type BotMemoryNoteView } from '@superone/shared/bot-management'

const P = 'settings.bots.files'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function refKey(file: BotFileRef): string {
  return file.kind === 'note' ? `note:${file.path}` : file.kind
}

function NoteButton({ note, selected, onSelect }: { note: BotMemoryNoteView; selected: boolean; onSelect: () => void }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'flex w-full min-w-0 items-start gap-1.5 rounded px-2 py-1.5 text-left text-xs hover:bg-muted',
        selected && 'bg-muted',
        note.deprecated && 'opacity-60',
      )}
    >
      <FileText className="mt-px size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1">
          <span className={cn('truncate font-medium', note.deprecated && 'line-through')}>{note.path.split('/').pop()}</span>
          {note.deprecated && <Badge variant="outline" className="h-4 px-1 text-[10px]">{t(`${P}.deprecated`)}</Badge>}
          {!note.parsed && <Badge variant="outline" className="h-4 px-1 text-[10px]">{t(`${P}.noFrontmatter`)}</Badge>}
        </span>
        <span className="line-clamp-2 text-muted-foreground">{note.description || t(`${P}.noDescription`)}</span>
      </span>
    </button>
  )
}

export function BotFilesPanel({
  botId,
  api,
  includeUserFile = true,
}: {
  botId: string
  api: BotManagementAPI
  includeUserFile?: boolean
}) {
  const { t } = useTranslation()
  const [files, setFiles] = useState<BotFilesView | null>(null)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<BotFileRef>({ kind: 'soul' })
  const [text, setText] = useState('')
  const [saved, setSaved] = useState('')
  /** The editor holds the selected file's text. False while it loads and after a failed read: nothing may be saved over it then. */
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [copying, setCopying] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())

  const fetchFiles = useCallback(async () => {
    try {
      setFiles(await api.files(botId))
    } catch (err) {
      setError(message(err))
    }
  }, [api, botId])
  const reload = async () => {
    setError('')
    await fetchFiles()
  }
  // Another bot clears the last error during render; the file list then reloads.
  const [filesFor, setFilesFor] = useState({ api, botId })
  if (filesFor.api !== api || filesFor.botId !== botId) {
    setFilesFor({ api, botId })
    setError('')
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetchFiles sets state only after awaiting the file list
    void fetchFiles()
  }, [fetchFiles])

  // The previous file's text must not stay in the editor of this one: cleared during render.
  const [textFor, setTextFor] = useState({ api, botId, selected })
  if (textFor.api !== api || textFor.botId !== botId || textFor.selected !== selected) {
    setTextFor({ api, botId, selected })
    setLoaded(false)
    setText('')
    setSaved('')
  }
  useEffect(() => {
    let alive = true
    void api.readFile(botId, selected).then((value) => {
      if (!alive) return
      setText(value)
      setSaved(value)
      setLoaded(true)
    }).catch((err) => { if (alive) setError(message(err)) })
    return () => { alive = false }
  }, [api, botId, selected])

  const save = async () => {
    setSaving(true)
    try {
      await api.writeFile(botId, selected, text)
      setSaved(text)
      toast.success(t(`${P}.saved`))
      if (selected.kind === 'note') void reload()
    } catch (err) {
      toast.error(message(err))
    } finally {
      setSaving(false)
    }
  }

  const copyToMachine = async (notePath: string) => {
    setCopying(true)
    try {
      await api.copyNoteToMachine(botId, notePath)
      toast.success(t(`${P}.copiedToMachine`))
    } catch (err) {
      toast.error(message(err))
    } finally {
      setCopying(false)
    }
  }

  const select = (file: BotFileRef) => {
    if (text !== saved && !window.confirm(t(`${P}.discard`))) return
    setSelected(file)
  }
  const key = refKey(selected)
  const path = selected.kind === 'soul'
    ? files?.soulPath
    : selected.kind === 'user'
      ? files?.userPath
      : selected.kind === 'machine'
        ? files?.machinePath
        : selected.path
  const copyable = selected.kind === 'note' && botNoteMachineTarget(selected.path) !== null

  if (error && !files) {
    return <Alert variant="destructive"><AlertDescription>{error}<Button variant="link" onClick={() => void reload()}>{t('common.retry')}</Button></AlertDescription></Alert>
  }

  return (
    <div className="grid min-h-0 min-w-0 gap-3 @2xl:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]" data-bot-files={botId}>
      <div className="min-w-0 space-y-2">
        <div className="space-y-0.5">
          {(includeUserFile ? (['soul', 'user', 'machine'] as const) : (['soul'] as const)).map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => select({ kind })}
              className={cn('flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs font-medium hover:bg-muted', key === kind && 'bg-muted')}
            >
              <FileText className="size-3.5 text-muted-foreground" />
              {t(`${P}.${kind}`)}
            </button>
          ))}
        </div>
        <p className="px-2 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t(`${P}.notes`)}</p>
        {!files ? (
          <div className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />{t('common.loading')}</div>
        ) : files.notes.length === 0 && files.groups.length === 0 ? (
          <p className="px-2 text-xs text-muted-foreground">{t(`${P}.empty`)}</p>
        ) : (
          <div className="max-h-96 space-y-0.5 overflow-y-auto">
            {files.notes.map((note) => (
              <NoteButton key={note.path} note={note} selected={key === `note:${note.path}`} onSelect={() => select({ kind: 'note', path: note.path })} />
            ))}
            {files.groups.map((group) => {
              const expanded = open.has(group.path)
              return (
                <div key={group.path}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpen((current) => {
                      const next = new Set(current)
                      if (next.has(group.path)) next.delete(group.path)
                      else next.add(group.path)
                      return next
                    })}
                    className="flex w-full min-w-0 items-center gap-1 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  >
                    <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
                    <span className="min-w-0 flex-1 truncate">{group.path}/</span>
                    <span className="shrink-0 text-muted-foreground">{group.notes.length}</span>
                  </button>
                  {expanded && (
                    <div className="ml-3">
                      {group.notes.map((note) => (
                        <NoteButton key={note.path} note={note} selected={key === `note:${note.path}`} onSelect={() => select({ kind: 'note', path: note.path })} />
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <p className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={path}>{path}</p>
          <div className="flex shrink-0 items-center gap-1.5">
            {copyable && (
              <Button
                size="sm"
                variant="ghost"
                title={t(`${P}.copyToMachineHint`)}
                disabled={copying || !loaded || text !== saved}
                onClick={() => void copyToMachine((selected as { path: string }).path)}
              >
                {copying ? <Loader2 className="size-4 animate-spin" /> : <Copy className="size-4" />}{t(`${P}.copyToMachine`)}
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={saving || !loaded || text === saved} onClick={() => void save()}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}{t('common.save')}
            </Button>
          </div>
        </div>
        <textarea
          aria-label={path}
          value={text}
          disabled={!loaded}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          placeholder={t(`${P}.placeholder`)}
          className="min-h-72 w-full resize-y rounded-md border border-border bg-background p-2 font-mono text-xs leading-5 focus:outline-none focus:ring-1 focus:ring-ring"
        />
        {selected.kind === 'user' && <p className="text-xs text-muted-foreground">{t(`${P}.userHint`)}</p>}
        {selected.kind === 'machine' && <p className="text-xs text-muted-foreground">{t(`${P}.machineHint`)}</p>}
      </div>
    </div>
  )
}
