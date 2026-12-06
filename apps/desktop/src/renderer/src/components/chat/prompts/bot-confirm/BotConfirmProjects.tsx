import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderGit2, FolderOpen, Plus, X } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { Input } from '@superone/ui/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'
import type { BotComputer, BotProject } from '@superone/shared/bot'
import type { ProjectSnapshot } from '@superone/shared/environment'

const P = 'chat.permission.bot'

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

export function BotConfirmProjects({
  projects,
  computer,
  connectionId,
  highlight,
  onChange,
}: {
  projects: readonly BotProject[]
  computer: BotComputer
  connectionId?: string
  highlight?: boolean
  onChange: (next: BotProject[]) => void
}) {
  const { t } = useTranslation()
  const [knownProjects, setKnownProjects] = useState<ProjectSnapshot[]>([])
  const [adding, setAdding] = useState(false)
  const [pathInput, setPathInput] = useState('')
  const [remoteInput, setRemoteInput] = useState('')

  const targetConnectionId = computer.kind === 'host' ? 'local' : computer.kind === 'remote' ? connectionId : undefined
  // Nothing to list: drop the last computer's projects during render, before they paint.
  if ((!targetConnectionId || !window.environment?.listProjects) && knownProjects.length > 0) setKnownProjects([])

  useEffect(() => {
    if (!targetConnectionId || !window.environment?.listProjects) return
    let alive = true
    window.environment.listProjects(targetConnectionId)
      .then((list) => {
        if (alive && Array.isArray(list)) setKnownProjects(list.filter((item) => !item.missing))
      })
      .catch(() => {
        if (alive) setKnownProjects([])
      })
    return () => { alive = false }
  }, [targetConnectionId])

  const availableKnown = useMemo(
    () => knownProjects.filter((item) => !projects.some((project) => project.path === item.path)),
    [knownProjects, projects],
  )

  const addProject = (pathValue: string, remoteValue: string) => {
    const trimmedPath = pathValue.trim()
    const trimmedRemote = remoteValue.trim()
    if (!trimmedPath || !trimmedRemote || !isAbsolutePath(trimmedPath)) return
    if (projects.some((project) => project.path === trimmedPath)) return
    onChange([...projects, { path: trimmedPath, remote: trimmedRemote }])
    setPathInput('')
    setRemoteInput('')
    setAdding(false)
  }

  const pickLocalFolder = async () => {
    const picked = await window.app?.selectFolder?.()
    if (!picked) return
    setAdding(true)
    setPathInput(picked)
    const origin = await window.app?.bots?.gitOrigin?.(picked).catch(() => null)
    if (origin) setRemoteInput(origin)
  }

  const pickKnownProject = async (item: ProjectSnapshot) => {
    let origin = item.repoIdentity?.trim() || ''
    if (!origin && computer.kind === 'host') {
      origin = (await window.app?.bots?.gitOrigin?.(item.path).catch(() => null)) ?? ''
    }
    if (origin) {
      addProject(item.path, origin)
    } else {
      setAdding(true)
      setPathInput(item.path)
    }
  }

  return (
    <div className={cn('flex min-w-0 items-start gap-2 rounded px-1.5 py-1 text-xs', highlight && 'bg-amber-500/10')}>
      <span className="w-24 shrink-0 pt-0.5 text-muted-foreground">{t(`${P}.fields.projects`)}</span>
      <div className="min-w-0 flex-1 space-y-1.5">
        {projects.length > 0 ? (
          <ul className="space-y-1">
            {projects.map((project) => (
              <li key={project.path} className="flex min-w-0 items-center gap-1 rounded border border-border/50 bg-background/50 px-1.5 py-0.5">
                <FolderGit2 className="size-3 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs text-foreground" title={project.path}>{project.path}</div>
                  <div className="truncate text-2xs text-muted-foreground" title={project.remote}>{project.remote}</div>
                </div>
                <button
                  type="button"
                  aria-label={t(`${P}.removeProject`)}
                  onClick={() => onChange(projects.filter((item) => item.path !== project.path))}
                  className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <span className="block text-muted-foreground">{t(`${P}.noProjects`)}</span>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          {availableKnown.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs">
                  <Plus className="size-3" />
                  {t(`${P}.pickKnownProject`)}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-56 overflow-y-auto">
                {availableKnown.map((item) => (
                  <DropdownMenuItem key={item.projectId} onSelect={() => void pickKnownProject(item)}>
                    <span className="truncate">{item.name || item.path}</span>
                    <span className="ml-2 max-w-40 truncate text-2xs text-muted-foreground">{item.path}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {computer.kind === 'host' && (
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => void pickLocalFolder()}>
              <FolderOpen className="size-3" />
              {t(`${P}.browseFolder`)}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setAdding((open) => !open)}>
            <Plus className="size-3" />
            {t(`${P}.addProject`)}
          </Button>
        </div>

        {adding && (
          <div className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2">
            <Input
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder={t(`${P}.projectPathPlaceholder`)}
              aria-label={t(`${P}.projectPathPlaceholder`)}
              className="h-7 text-xs"
            />
            <Input
              value={remoteInput}
              onChange={(e) => setRemoteInput(e.target.value)}
              placeholder={t(`${P}.projectRemotePlaceholder`)}
              aria-label={t(`${P}.projectRemotePlaceholder`)}
              className="h-7 text-xs"
            />
            <div className="flex justify-end gap-1.5">
              <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setAdding(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-6 px-2 text-xs"
                disabled={!isAbsolutePath(pathInput.trim()) || !remoteInput.trim()}
                onClick={() => addProject(pathInput, remoteInput)}
              >
                {t(`${P}.addProject`)}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
