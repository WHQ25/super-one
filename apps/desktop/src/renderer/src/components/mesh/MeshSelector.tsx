import { useTranslation } from 'react-i18next'
import { Check, ChevronsUpDown, Link2, Orbit, Plus, Trash2, Undo2 } from 'lucide-react'
import type { MeshDevicesSnapshot, MeshSummaryView } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'

/**
 * Which mesh the page shows. Every mesh this device is in stays online; the
 * ones it left are kept apart, to return to or forget.
 */
export function MeshSelector(props: {
  mesh: MeshDevicesSnapshot
  deviceCount: number
  busy: boolean
  onSelect: (meshId: string) => void
  onCreate: () => void
  onJoin: () => void
  onReturn: (meshId: string) => void
  onForget: (mesh: MeshSummaryView) => void
}) {
  const { t } = useTranslation()
  const meshes = props.mesh.meshes ?? []
  const online = meshes.filter((mesh) => !mesh.left)
  const left = meshes.filter((mesh) => mesh.left)
  const label = (mesh: Pick<MeshSummaryView, 'type' | 'name'>) => {
    if (mesh.type === 'personal') return mesh.name ?? t('settings.remote.mesh.selector.defaultName')
    return mesh.name ? t('settings.remote.mesh.profiles.ownedBy', { name: mesh.name }) : t('settings.remote.mesh.selector.unnamed')
  }
  const current = online.find((mesh) => mesh.meshId === props.mesh.meshId)
  const title = current ? label(current) : props.mesh.inMesh ? props.mesh.meshName ?? t('settings.remote.mesh.selector.unnamed') : t('settings.remote.mesh.selector.none')

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-mesh-selector=""
          aria-label={t('settings.remote.mesh.selector.label', { name: title })}
          className="pointer-events-auto flex h-9 max-w-[min(22rem,100%)] items-center gap-2 rounded-xl border border-border/75 bg-background/88 px-3 shadow-xs backdrop-blur-md transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted/60"
        >
          <Orbit className="size-4 shrink-0 text-primary" />
          <span className="truncate text-sm font-semibold text-foreground">{title}</span>
          <Badge variant="secondary" className="h-5 shrink-0 px-2 text-[11px] font-normal">
            {t('settings.remote.mesh.status.deviceCount', { count: props.deviceCount })}
          </Badge>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        {online.map((mesh) => {
          const selected = mesh.meshId === props.mesh.meshId
          return (
            <DropdownMenuItem
              key={mesh.meshId}
              data-mesh-option={mesh.meshId}
              aria-current={selected || undefined}
              disabled={props.busy}
              onSelect={() => { if (!selected) props.onSelect(mesh.meshId) }}
            >
              <Check className={cn('size-3.5', !selected && 'invisible')} />
              <span className="min-w-0 flex-1 truncate">{label(mesh)}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {t('settings.remote.mesh.selector.devices', { count: mesh.memberCount })}
              </span>
            </DropdownMenuItem>
          )
        })}
        {left.length > 0 && (
          <>
            {online.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {t('settings.remote.mesh.selector.left')}
            </DropdownMenuLabel>
            {left.map((mesh) => (
              <div key={mesh.meshId} className="flex items-center gap-1" data-mesh-left={mesh.meshId}>
                <DropdownMenuItem
                  className="min-w-0 flex-1"
                  disabled={props.busy}
                  aria-label={t('settings.remote.mesh.selector.returnTo', { name: label(mesh) })}
                  onSelect={() => props.onReturn(mesh.meshId)}
                >
                  <Undo2 className="size-3.5" />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{label(mesh)}</span>
                </DropdownMenuItem>
                <DropdownMenuItem asChild disabled={props.busy} onSelect={() => props.onForget(mesh)}>
                  <IconButton size="sm" aria-label={t('settings.remote.mesh.selector.forget', { name: label(mesh) })} tooltip={t('settings.remote.mesh.profiles.forget')}>
                    <Trash2 />
                  </IconButton>
                </DropdownMenuItem>
              </div>
            ))}
          </>
        )}
        {meshes.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem disabled={props.busy} onSelect={props.onCreate}>
          <Plus className="size-3.5" />
          {t('settings.remote.mesh.selector.create')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={props.busy} onSelect={props.onJoin}>
          <Link2 className="size-3.5" />
          {t('settings.remote.mesh.selector.join')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
