import { Check, ChevronDown, Folder, Monitor, Server, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  GlobalSearchScope,
  ProjectFilterValue,
} from '@/lib/global-search/types'

export interface GlobalSearchFiltersProps {
  scope: GlobalSearchScope
  onScopeChange: (scope: GlobalSearchScope) => void
  botsEnabled: boolean
  environmentId: EnvironmentFilterValue
  onEnvironmentChange: (next: EnvironmentFilterValue) => void
  projectPath: ProjectFilterValue
  onProjectChange: (next: ProjectFilterValue) => void
  environments: GlobalSearchEnvironmentOption[]
  projects: GlobalSearchProjectOption[]
  currentProject: GlobalSearchProjectOption | null
}

export function GlobalSearchFilters({
  scope,
  onScopeChange,
  botsEnabled,
  environmentId,
  onEnvironmentChange,
  projectPath,
  onProjectChange,
  environments,
  projects,
  currentProject,
}: GlobalSearchFiltersProps) {
  const { t } = useTranslation()

  const scopes: Array<{ id: GlobalSearchScope; label: string }> = [
    { id: 'all', label: t('globalSearch.scopes.all') },
    { id: 'sessions', label: t('globalSearch.scopes.sessions') },
    { id: 'files', label: t('globalSearch.scopes.files') },
    { id: 'settings', label: t('globalSearch.scopes.settings') },
    ...(botsEnabled ? [{ id: 'bots' as const, label: t('globalSearch.scopes.bots') }] : []),
  ]

  const showLocationFilters = scope === 'all' || scope === 'sessions' || scope === 'files'
  const showEnvironmentPicker = showLocationFilters && environments.length > 1
  const showProjectPicker = showLocationFilters && projects.length > 0

  const filteredProjects = environmentId === 'all'
    ? projects
    : projects.filter((p) => p.connectionId === environmentId)

  const selectedEnv = environmentId === 'all'
    ? null
    : environments.find((e) => e.connectionId === environmentId) ?? null

  const selectedProject = projectPath !== 'default' && projectPath !== 'current' && projectPath !== 'all'
    ? projects.find((p) => p.pathKey === projectPath) ?? null
    : null

  const projectButtonLabel = (() => {
    if (selectedProject) return selectedProject.name
    if (projectPath === 'current') {
      return currentProject ? currentProject.name : t('globalSearch.filters.currentProject')
    }
    if (projectPath === 'all') return t('globalSearch.filters.allProjects')
    if (scope === 'files') {
      if (environmentId !== 'all') return t('globalSearch.filters.allProjects')
      return currentProject ? currentProject.name : t('globalSearch.filters.currentProject')
    }
    return t('globalSearch.filters.allProjects')
  })()

  const isEnvActive = environmentId !== 'all'
  const isProjectActive = projectPath !== 'default'

  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/55 px-3 dark:bg-muted/20">
      <div
        className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/45 p-0.5 dark:bg-muted/60"
        role="tablist"
        aria-label={t('globalSearch.title')}
      >
        {scopes.map((item) => {
          const active = scope === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onScopeChange(item.id)}
              className={cn(
                'h-6.5 rounded-md px-2.5 text-xs font-medium transition-colors',
                active
                  ? 'bg-popover text-foreground shadow-xs ring-1 ring-black/6 dark:bg-background dark:ring-0'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      <div className="flex min-w-0 items-center justify-end gap-1.5">
        {showEnvironmentPicker && (
          <div
            className={cn(
              'inline-flex h-7 max-w-36 items-center overflow-hidden rounded-md border text-xs transition-colors',
              isEnvActive
                ? 'border-primary/35 bg-primary/8 text-foreground dark:bg-primary/10'
                : 'border-border/70 bg-popover text-muted-foreground shadow-2xs hover:bg-muted/35 hover:text-foreground dark:border-transparent dark:bg-muted/60 dark:shadow-none dark:hover:bg-muted',
            )}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-testid="global-search-env-filter"
                  onMouseDown={(e) => e.preventDefault()}
                  className="inline-flex h-full min-w-0 items-center gap-1.5 px-2 outline-none"
                >
                  {selectedEnv?.kind === 'local' || !selectedEnv
                    ? <Monitor className="size-3 shrink-0 opacity-75" />
                    : <Server className="size-3 shrink-0 opacity-75" />}
                  <span className="truncate">
                    {selectedEnv ? selectedEnv.label : t('globalSearch.filters.allEnvironments')}
                  </span>
                  {!isEnvActive && <ChevronDown className="size-3 shrink-0 opacity-55" />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem
                  onClick={() => onEnvironmentChange('all')}
                  className="flex items-center justify-between text-xs"
                >
                  <span>{t('globalSearch.filters.allEnvironments')}</span>
                  {environmentId === 'all' && <Check className="size-3.5 text-primary" />}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {environments.map((env) => (
                  <DropdownMenuItem
                    key={env.connectionId}
                    disabled={!env.connected}
                    onClick={() => {
                      onEnvironmentChange(env.connectionId)
                      if (selectedProject && selectedProject.connectionId !== env.connectionId) {
                        onProjectChange('default')
                      }
                    }}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {env.kind === 'local'
                        ? <Monitor className="size-3.5 shrink-0 opacity-70" />
                        : <Server className="size-3.5 shrink-0 opacity-70" />}
                      <span className="truncate">{env.label}</span>
                      {!env.connected && (
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          ({t('sidebar.remote.disconnected')})
                        </span>
                      )}
                    </span>
                    {environmentId === env.connectionId && <Check className="size-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {isEnvActive && (
              <button
                type="button"
                aria-label={t('globalSearch.filters.clearEnvironment')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onEnvironmentChange('all')}
                className="flex h-full shrink-0 items-center px-1.5 text-muted-foreground hover:bg-primary/15 hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        )}

        {showProjectPicker && (
          <div
            className={cn(
              'inline-flex h-7 max-w-44 items-center overflow-hidden rounded-md border text-xs transition-colors',
              isProjectActive
                ? 'border-primary/35 bg-primary/8 text-foreground dark:bg-primary/10'
                : 'border-border/70 bg-popover text-muted-foreground shadow-2xs hover:bg-muted/35 hover:text-foreground dark:border-transparent dark:bg-muted/60 dark:shadow-none dark:hover:bg-muted',
            )}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-testid="global-search-project-filter"
                  onMouseDown={(e) => e.preventDefault()}
                  className="inline-flex h-full min-w-0 items-center gap-1.5 px-2 outline-none"
                >
                  <Folder className="size-3 shrink-0 opacity-75" />
                  <span className="truncate">{projectButtonLabel}</span>
                  {!isProjectActive && <ChevronDown className="size-3 shrink-0 opacity-55" />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-72 w-60 overflow-y-auto">
                <DropdownMenuItem
                  onClick={() => onProjectChange('default')}
                  className="flex items-center justify-between text-xs"
                >
                  <span>{t('globalSearch.filters.smartScope')}</span>
                  {projectPath === 'default' && <Check className="size-3.5 text-primary" />}
                </DropdownMenuItem>
                {currentProject && (environmentId === 'all' || currentProject.connectionId === environmentId) && (
                  <DropdownMenuItem
                    onClick={() => onProjectChange('current')}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="truncate">
                      {t('globalSearch.filters.currentProject')}: {currentProject.name}
                    </span>
                    {projectPath === 'current' && <Check className="size-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => onProjectChange('all')}
                  className="flex items-center justify-between text-xs"
                >
                  <span>{t('globalSearch.filters.allProjects')}</span>
                  {projectPath === 'all' && <Check className="size-3.5 text-primary" />}
                </DropdownMenuItem>
                {filteredProjects.length > 0 && <DropdownMenuSeparator />}
                {filteredProjects.map((project) => (
                  <DropdownMenuItem
                    key={project.pathKey}
                    onClick={() => {
                      onProjectChange(project.pathKey)
                      if (environmentId !== 'all' && environmentId !== project.connectionId) {
                        onEnvironmentChange(project.connectionId)
                      }
                    }}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{project.name}</span>
                      {environments.length > 1 && (
                        <span className="truncate text-[10px] text-muted-foreground">
                          {project.environmentLabel}
                        </span>
                      )}
                    </span>
                    {projectPath === project.pathKey && <Check className="size-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {isProjectActive && (
              <button
                type="button"
                aria-label={t('globalSearch.filters.clearProject')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onProjectChange('default')}
                className="flex h-full shrink-0 items-center px-1.5 text-muted-foreground hover:bg-primary/15 hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
