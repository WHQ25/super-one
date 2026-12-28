import { useMemo, useState } from 'react'
import { FolderOpen, FolderPlus, Plus, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { BotProject, BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { Button } from '@superone/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { useChatStore } from '@/stores/chat'

const P = 'settings.bots'

function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

export interface BotProjectsEditorProps {
  bot: BotSummary
  allBots: BotSummary[]
  api: Pick<BotManagementAPI, 'gitOrigin'>
  disabled?: boolean
  onChange: (projects: BotProject[] | undefined) => void
}

export function BotProjectsEditor({
  bot,
  allBots,
  api,
  disabled = false,
  onChange,
}: BotProjectsEditorProps) {
  const { t } = useTranslation()
  const [adding, setAdding] = useState(false)
  const projectSessions = useChatStore((s) => s.projectSessions)
  const projects = useMemo(() => bot.spec.projects ?? [], [bot.spec.projects])
  const isHost = bot.spec.computer.kind === 'host'

  const candidatePaths = useMemo(() => {
    const botHomes = new Set(allBots.map((row) => row.homePath).filter(Boolean))
    const existing = new Set(projects.map((p) => p.path))
    return Object.keys(projectSessions).filter((path) => (
      path
      && !path.startsWith('remote:')
      && !botHomes.has(path)
      && !existing.has(path)
    ))
  }, [allBots, projectSessions, projects])

  if (bot.isMain) {
    return (
      <div className="flex min-w-0 items-baseline justify-between gap-3 px-3 py-1.5 text-xs">
        <span className="shrink-0 text-muted-foreground">{t(`${P}.fields.projects`)}</span>
        <span className="min-w-0 break-words text-right text-foreground">{t(`${P}.allProjects`)}</span>
      </div>
    )
  }

  const addPath = async (rawPath: string) => {
    const path = rawPath.trim()
    if (!path || projects.some((p) => p.path === path)) return
    setAdding(true)
    try {
      const origin = await api.gitOrigin?.(path).catch(() => null)
      const next: BotProject[] = [...projects, { remote: origin?.trim() || path, path }]
      onChange(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setAdding(false)
    }
  }

  const browseFolder = async () => {
    const selected = await window.app?.selectFolder?.()
    if (selected) await addPath(selected)
  }

  const removePath = (path: string) => {
    const next = projects.filter((p) => p.path !== path)
    onChange(next.length > 0 ? next : undefined)
  }

  return (
    <div className="space-y-1.5 px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{t(`${P}.fields.projects`)}</span>
        {isHost && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled || adding}
                className="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <Plus className="size-3" />
                {t(`${P}.addProject`)}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-72 w-64 overflow-y-auto">
              <DropdownMenuItem onSelect={() => void browseFolder()}>
                <FolderOpen className="size-3.5" />
                {t(`${P}.browseFolder`)}
              </DropdownMenuItem>
              {candidatePaths.length > 0 && <DropdownMenuSeparator />}
              {candidatePaths.map((path) => (
                <DropdownMenuItem key={path} onSelect={() => void addPath(path)}>
                  <FolderPlus className="size-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{folderName(path)}</div>
                    <div className="truncate text-xs text-muted-foreground">{path}</div>
                  </div>
                </DropdownMenuItem>
              ))}
              {candidatePaths.length === 0 && (
                <>
                  <DropdownMenuSeparator />
                  <div className="px-2 py-1.5 text-xs text-muted-foreground">{t(`${P}.noOpenProjects`)}</div>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {projects.length === 0 ? (
        <p className="text-muted-foreground">{t('chat.permission.bot.noProjects')}</p>
      ) : (
        <div className="divide-y divide-border/50 rounded-md border border-border/50 bg-background/40">
          {projects.map((project) => (
            <div key={project.path} className="flex items-center gap-2 px-2.5 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-foreground">{folderName(project.path)}</div>
                <div className="truncate text-muted-foreground" title={project.path}>{project.path}</div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled}
                aria-label={t('common.remove')}
                onClick={() => removePath(project.path)}
                className="size-6 shrink-0 px-0 text-muted-foreground hover:text-destructive"
              >
                <X className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
