import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { ArrowUpCircle, Copy, Crown, Link2, MoreHorizontal, Pause, Play, RefreshCw, ShieldCheck, ShieldOff, Trash2, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { meshCanAdmit } from './MeshAddDeviceMenu'
import type { MeshNodeInspectorActions } from './MeshInspectorShared'
import { resolveDeviceCategory, type MeshTreeNode } from './mesh-tree-model'

interface MenuItem {
  key: string
  label: string
  icon: LucideIcon
  destructive?: boolean
  run: () => void
}

/** Everyday items first, then the ones that end the relationship. */
export function meshNodeMenuItems(
  node: MeshTreeNode,
  mesh: MeshDevicesSnapshot,
  actions: MeshNodeInspectorActions,
  t: TFunction,
): { routine: MenuItem[]; destructive: MenuItem[] } {
  const routine: MenuItem[] = []
  const destructive: MenuItem[] = []
  const env = node.environment
  if (env && env.state !== 'connected') {
    routine.push({ key: 'retry', label: t('settings.environments.retryNow'), icon: RefreshCw, run: () => actions.onRetryEnv(env.connectionId) })
  }
  if (env && node.channelLabel === 'SSH') {
    if (node.nodeKind === 'legacy-environment' && meshCanAdmit(mesh)) {
      routine.push({ key: 'join-mesh', label: t('settings.remote.mesh.inspector.joinMesh'), icon: Link2, run: () => actions.onJoinSshEnv(env.connectionId) })
    }
    routine.push({ key: 'upgrade', label: t('settings.environments.upgradeNode'), icon: ArrowUpCircle, run: () => actions.onUpgradeEnv(env.connectionId) })
  }

  // A personal mesh is managed in the drawer; only what belongs to the SSH connection stays here.
  if (node.roles) return { routine: routine.filter((item) => item.key === 'upgrade'), destructive }

  if (node.nodeKind === 'mesh-member' && node.fingerprint) {
    const fingerprint = node.fingerprint
    const canManageRoster = mesh.isOwner === true || mesh.isAdmin === true
    routine.push(node.suspended
      ? { key: 'resume', label: t('settings.remote.mesh.inspector.resumeLabel'), icon: Play, run: () => actions.onToggleSuspendMember(fingerprint, false) }
      : { key: 'suspend', label: t('settings.remote.mesh.inspector.suspendLabel'), icon: Pause, run: () => actions.onToggleSuspendMember(fingerprint, true) })
    // The owner makes a member that offered a roster key an admin; an admin can admit members and move them.
    if (mesh.isOwner === true && !node.owner && (node.admin || node.rosterKey)) {
      routine.push(node.admin
        ? { key: 'admin-off', label: t('settings.remote.mesh.inspector.removeAdmin'), icon: ShieldOff, run: () => actions.onSetMemberAdmin(fingerprint, false) }
        : { key: 'admin-on', label: t('settings.remote.mesh.inspector.makeAdmin'), icon: ShieldCheck, run: () => actions.onSetMemberAdmin(fingerprint, true) })
    }
    if (resolveDeviceCategory(node) === 'desktop' && mesh.isOwner === true && node.rosterKey) {
      routine.push({ key: 'handover', label: t('settings.remote.mesh.inspector.handoverButton'), icon: Crown, run: () => actions.onRequestHandover(node) })
    }
    routine.push({
      key: 'fingerprint',
      label: t('settings.remote.mesh.inspector.copyFingerprint'),
      icon: Copy,
      run: () => {
        void navigator.clipboard.writeText(fingerprint).then(() => toast.success(t('settings.remote.mesh.inspector.fingerprintCopied')))
      },
    })
    if (canManageRoster && !node.owner) {
      destructive.push({ key: 'remove', label: t('settings.remote.mesh.inspector.removeButton'), icon: Trash2, destructive: true, run: () => actions.onRequestRemoveMember(node) })
    }
  } else if (node.nodeKind === 'legacy-environment' && env) {
    destructive.push({ key: 'forget', label: t('settings.environments.forget'), icon: Trash2, destructive: true, run: () => actions.onForgetEnv(env.connectionId, node.name) })
  } else if (node.nodeKind === 'legacy-controller' && node.controller) {
    const id = node.controller.id
    destructive.push({ key: 'remove', label: t('resources.remote.remove'), icon: Trash2, destructive: true, run: () => actions.onRemoveLegacyController(id) })
  } else if (node.nodeKind === 'legacy-phone' && node.pairedPhone) {
    const id = node.pairedPhone.id
    destructive.push({ key: 'remove', label: t('resources.remote.remove'), icon: Trash2, destructive: true, run: () => actions.onRemoveLegacyPhone(id) })
  }
  return { routine, destructive }
}

export function MeshNodeActionsMenu(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { routine, destructive } = meshNodeMenuItems(props.node, props.mesh, props.actions, t)
  if (routine.length === 0 && destructive.length === 0) return null

  const item = (entry: MenuItem) => (
    <DropdownMenuItem
      key={entry.key}
      disabled={props.busy}
      className={entry.destructive ? 'text-destructive focus:text-destructive' : undefined}
      onSelect={entry.run}
    >
      <entry.icon className="size-3.5" />
      {entry.label}
    </DropdownMenuItem>
  )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton size="sm" tooltip={t('settings.remote.mesh.inspector.moreActions')} aria-label={t('settings.remote.mesh.inspector.moreActions')}>
          <MoreHorizontal />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-48"
        // The drawer closes on Escape from the window; this one only closes the menu.
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        {routine.map(item)}
        {routine.length > 0 && destructive.length > 0 && <DropdownMenuSeparator />}
        {destructive.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
