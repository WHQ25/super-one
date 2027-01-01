import { useEffect, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronsUpDown, Folder, Monitor, RotateCw, Server } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'
import { useAppStore } from '@/stores/app'
import { useEnvironmentItems } from '@/hooks/use-environment-label'
import { useHostProjects } from '@/hooks/use-host-projects'
import { environmentKindOf, remoteEnvironmentsEnabled } from '@/lib/multi-host/environment-kind'
import { displayHostPath } from '@superone/shared/remote-resource-key'
import { SettingsEmptyState } from './SettingsEmptyState'
import { settingsSelectTriggerClassName } from './select-trigger-class'

/**
 * Machine the settings pages act on, at the bottom of the settings sidebar.
 * Settings always opens on this machine (see `SettingsTarget`); the menu
 * appears once a headless CLI node is paired. Another SuperOne desktop is
 * configured in its own window, so it is not offered here.
 */
export function SettingsTargetMenu() {
  const { t } = useTranslation()
  const remoteNodesEnabled = useAppStore(remoteEnvironmentsEnabled)
  const connectionId = useAppStore((s) => s.settingsTarget.connectionId)
  const setSettingsHost = useAppStore((s) => s.setSettingsHost)
  const items = useEnvironmentItems(remoteNodesEnabled)
  const remotes = remoteNodesEnabled
    ? items.filter((item) => environmentKindOf(item) === 'cli-node' && item.desired !== false)
    : []
  const isLocal = connectionId === 'local'
  const localLabel = t(window.app.platform === 'darwin' ? 'sidebar.thisMac' : 'sidebar.thisPc')
  const machineLabel = isLocal ? localLabel : remotes.find((r) => r.connectionId === connectionId)?.label ?? connectionId

  // A node that was unpaired or turned off while selected leaves nothing to edit.
  const targetGone = !isLocal && (!remoteNodesEnabled || (items.length > 0 && !remotes.some((r) => r.connectionId === connectionId)))
  useEffect(() => {
    if (targetGone) setSettingsHost('local')
  }, [targetGone, setSettingsHost])

  if (remotes.length === 0) return null
  return (
    <div className="flex shrink-0 flex-col gap-1 border-t border-border pt-3">
      <TargetDropdown
        label={t('settings.layout.target.machine')}
        icon={isLocal ? <Monitor className="size-4 shrink-0" /> : <Server className="size-4 shrink-0" />}
        value={machineLabel}
        side="top"
        triggerClassName="w-full gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground"
      >
        <TargetItem selected={isLocal} onSelect={() => setSettingsHost('local')} icon={<Monitor className="size-4 shrink-0" />}>
          {localLabel}
        </TargetItem>
        {remotes.map((remote) => (
          <TargetItem
            key={remote.connectionId}
            selected={remote.connectionId === connectionId}
            onSelect={() => setSettingsHost(remote.connectionId)}
            icon={<Server className="size-4 shrink-0" />}
          >
            {remote.label}
          </TargetItem>
        ))}
      </TargetDropdown>
    </div>
  )
}

/** The target machine when a Mesh grant reaches it without the right to manage it; null otherwise. */
export function useUnmanageableTarget() {
  const connectionId = useAppStore((s) => s.settingsTarget.connectionId)
  const items = useEnvironmentItems(connectionId !== 'local')
  return items.find((item) => item.connectionId === connectionId && item.manageable === false) ?? null
}

/** Stands in for every page of a machine whose settings this computer may not read. */
export function SettingsAccessDenied({ name }: { name: string }) {
  const { t } = useTranslation()
  return (
    <SettingsEmptyState
      className="mx-auto max-w-lg pt-24"
      title={t('settings.layout.target.accessDenied', { name })}
      hint={t('settings.layout.target.accessDeniedHint', { capability: t('settings.remote.mesh.grants.capabilityNames.access') })}
    />
  )
}

/**
 * Project of the settings target, for the User / Project toolbar of resource
 * pages. Lists projects on the target machine and leaves the app's open
 * project alone.
 */
export function SettingsProjectSelector() {
  const { t } = useTranslation()
  const target = useAppStore((s) => s.settingsTarget)
  const setSettingsProject = useAppStore((s) => s.setSettingsProject)
  const { projects, error, refresh } = useHostProjects({ connectionId: target.connectionId })
  const projectLabel = target.projectPath
    ? projects.find((p) => p.path === target.projectPath)?.name ?? displayHostPath(target.projectPath).split(/[\\/]/).filter(Boolean).pop()
    : t('settings.layout.target.noProject')

  return (
    <TargetDropdown
      label={t('settings.layout.target.project')}
      icon={<Folder className="size-4 shrink-0 text-muted-foreground" />}
      value={projectLabel}
      side="bottom"
      triggerClassName={cn(settingsSelectTriggerClassName, 'max-w-56 gap-2 py-0')}
    >
      <TargetItem selected={!target.projectPath} onSelect={() => setSettingsProject(null)}>
        {t('settings.layout.target.noProject')}
      </TargetItem>
      {error && (
        <>
          <div className="px-2 py-1.5 text-xs break-words text-destructive">{error}</div>
          <DropdownMenuItem onClick={() => refresh({ force: true })} className="gap-2">
            <RotateCw className="size-4 shrink-0" />
            <span>{t('common.retry')}</span>
          </DropdownMenuItem>
        </>
      )}
      {projects.length > 0 && <DropdownMenuSeparator />}
      <div className="max-h-56 overflow-y-auto">
        {projects.map((project) => (
          <TargetItem
            key={project.path}
            selected={project.path === target.projectPath}
            disabled={project.missing}
            onSelect={() => setSettingsProject(project.path)}
            icon={<Folder className="size-4 shrink-0 text-muted-foreground" />}
          >
            {project.name}
          </TargetItem>
        ))}
      </div>
    </TargetDropdown>
  )
}

function TargetDropdown({ label, icon, value, side, triggerClassName, children }: {
  label: string
  icon: ReactNode
  value: ReactNode
  side: 'top' | 'bottom'
  triggerClassName: string
  children: ReactNode
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn('flex min-w-0 items-center text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50', triggerClassName)}
        >
          {icon}
          <span className="min-w-0 flex-1 truncate text-foreground">{value}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={side === 'top' ? 'start' : 'end'} className="w-60">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{label}</DropdownMenuLabel>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TargetItem({ selected, disabled, onSelect, icon, children }: {
  selected: boolean
  disabled?: boolean
  onSelect: () => void
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <DropdownMenuItem disabled={disabled} onSelect={onSelect} className="flex items-center gap-2">
      {icon}
      <span className={cn('min-w-0 flex-1 truncate', disabled && 'text-muted-foreground line-through')}>{children}</span>
      {selected && <Check className="size-4 shrink-0 text-muted-foreground" />}
    </DropdownMenuItem>
  )
}
