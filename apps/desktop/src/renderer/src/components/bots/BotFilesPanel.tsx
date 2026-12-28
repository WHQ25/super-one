import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Loader2 } from 'lucide-react'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import type { BotFilesView, BotManagementAPI, BotMemoryNoteView } from '@superone/shared/bot-management'
import { FileChip } from '../chat/FileChip'

const P = 'settings.bots.files'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function joinPath(base: string, rel: string): string {
  const sep = base.includes('\\') ? '\\' : '/'
  return `${base.replace(/[\\/]+$/, '')}${sep}${rel.replace(/[\\/]+/g, sep)}`
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

function NoteChipRow({
  homePath,
  note,
}: {
  homePath: string
  note: BotMemoryNoteView
}) {
  const { t } = useTranslation()
  const absPath = joinPath(joinPath(homePath, 'memory'), note.path)
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5 rounded px-1.5 py-1 hover:bg-muted/50', note.deprecated && 'opacity-60')}>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <FileChip
          name={fileName(note.path)}
          title={absPath}
          filePath={absPath}
          className={cn(note.deprecated && 'line-through')}
        />
        {note.deprecated && <Badge variant="outline" className="h-4 px-1 text-[10px]">{t(`${P}.deprecated`)}</Badge>}
        {!note.parsed && <Badge variant="outline" className="h-4 px-1 text-[10px]">{t(`${P}.noFrontmatter`)}</Badge>}
      </div>
      {note.description && (
        <p className="line-clamp-2 pl-1 text-[11px] text-muted-foreground">{note.description}</p>
      )}
    </div>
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

  const [filesFor, setFilesFor] = useState({ api, botId })
  if (filesFor.api !== api || filesFor.botId !== botId) {
    setFilesFor({ api, botId })
    setError('')
  }
  useEffect(() => {
    let cancelled = false
    api.files(botId)
      .then((next) => { if (!cancelled) setFiles(next) })
      .catch((err) => { if (!cancelled) setError(message(err)) })
    return () => { cancelled = true }
  }, [api, botId])

  if (error && !files) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {error}
          <Button variant="link" onClick={() => void reload()}>{t('common.retry')}</Button>
        </AlertDescription>
      </Alert>
    )
  }

  if (!files) {
    return (
      <div className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground" data-bot-files={botId}>
        <Loader2 className="size-3.5 animate-spin" />
        {t('common.loading')}
      </div>
    )
  }

  const coreFiles: Array<{ key: string; path: string }> = [
    { key: 'soul', path: files.soulPath },
    ...(includeUserFile
      ? [
          { key: 'user', path: files.userPath },
          { key: 'machine', path: files.machinePath },
        ]
      : []),
  ]

  return (
    <div className="space-y-3" data-bot-files={botId}>
      <div className="flex flex-wrap gap-1.5">
        {coreFiles.map((item) => (
          <FileChip
            key={item.key}
            name={fileName(item.path)}
            title={item.path}
            filePath={item.path}
          />
        ))}
      </div>

      <div className="space-y-1">
        <p className="px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t(`${P}.notes`)}</p>
        {files.notes.length === 0 && files.groups.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">{t(`${P}.empty`)}</p>
        ) : (
          <div className="space-y-0.5">
            {files.notes.map((note) => (
              <NoteChipRow key={note.path} homePath={files.homePath} note={note} />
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
                    className="flex w-full min-w-0 items-center gap-1 rounded px-1 py-1 text-left text-xs hover:bg-muted/50"
                  >
                    <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
                    <span className="min-w-0 flex-1 truncate">{group.path}/</span>
                    <span className="shrink-0 text-muted-foreground">{group.notes.length}</span>
                  </button>
                  {expanded && (
                    <div className="ml-3 space-y-0.5">
                      {group.notes.map((note) => (
                        <NoteChipRow key={note.path} homePath={files.homePath} note={note} />
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
