import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link2, Monitor, Smartphone, Terminal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'

export type MeshAddAction = 'phone' | 'ssh-host' | 'desktop' | 'join'

/**
 * Add Device: the first group adds a device to this device's mesh (owner or
 * admin only), the second joins this device to another mesh.
 * Contract: docs/proposals/device-mesh.md §5, §13.
 */
export function MeshAddDeviceMenu(props: {
  /** Owner or admin of the active mesh, or not in a mesh yet (adding creates one). */
  canAdmit: boolean
  onSelect: (action: MeshAddAction) => void
  /** The trigger, rendered `asChild`. */
  children: ReactNode
  align?: 'start' | 'center' | 'end'
}) {
  const { t } = useTranslation()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{props.children}</DropdownMenuTrigger>
      <DropdownMenuContent align={props.align ?? 'end'} className="w-56">
        {!props.canAdmit && (
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            {t('settings.remote.mesh.addMenu.adminOnly')}
          </DropdownMenuLabel>
        )}
        <DropdownMenuItem disabled={!props.canAdmit} onClick={() => props.onSelect('phone')}>
          <Smartphone className="mr-2 size-3.5" />
          {t('settings.remote.mesh.addMenu.addPhone')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!props.canAdmit} onClick={() => props.onSelect('ssh-host')}>
          <Terminal className="mr-2 size-3.5" />
          {t('settings.remote.mesh.addMenu.addSshHost')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!props.canAdmit} onClick={() => props.onSelect('desktop')}>
          <Monitor className="mr-2 size-3.5" />
          {t('settings.remote.mesh.addMenu.addDesktop')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => props.onSelect('join')}>
          <Link2 className="mr-2 size-3.5" />
          {t('settings.remote.mesh.addMenu.joinMesh')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Adding a device needs the roster key of an owner or admin; with no mesh yet, adding creates one. */
export function meshCanAdmit(mesh: { inMesh?: boolean; isOwner?: boolean; isAdmin?: boolean }): boolean {
  return mesh.inMesh !== true || mesh.isOwner === true || mesh.isAdmin === true
}
