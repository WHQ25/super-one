import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  Crown,
  RefreshCw,
  Shield,
  X,
} from 'lucide-react'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import { MeshDeviceIcon } from './MeshDeviceIcon'
import { MeshNodeActionsMenu } from './MeshNodeActionsMenu'
import type { ControlSwitch } from './MeshInspectorShared'
import { MeshNodeInspector, type MeshNodeInspectorActions } from './MeshNodeInspector'
import { MeshPersonalInspector } from './MeshPersonalInspector'
import { resolveDeviceCategory, type MeshTreeNode } from './mesh-tree-model'

export function MeshNodeDrawer(props: {
  node: MeshTreeNode | null
  mesh: MeshDevicesSnapshot
  /** Harnesses on this desktop, offered when a grant narrows Agent. */
  localHarnessIds?: readonly string[]
  busy: boolean
  actions: MeshNodeInspectorActions
  selfName: string
  controlSwitch: ControlSwitch
  onReconnect: (key: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { node, onClose } = props

  useEffect(() => {
    if (!node) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [node, onClose])

  if (!node) return null

  const category = resolveDeviceCategory(node)
  const roleSubtitle = node.nodeKind === 'self'
    ? t('settings.remote.mesh.inspector.categorySelf')
    : category === 'phone'
      ? t('settings.remote.mesh.inspector.categoryPhone')
      : category === 'node'
        ? t('settings.remote.mesh.inspector.categoryNode')
        : t('settings.remote.mesh.inspector.categoryDesktop')

  const status = node.nodeKind === 'self' ? null : nodeStatusLabel(node, t)
  const route = node.nodeKind === 'self' || !node.routePath ? null : t(`settings.environments.path.${node.routePath}`)
  const via = (node.nodeKind === 'mesh-passed-on' || node.roles) && node.viaName ? t('settings.remote.mesh.viaDevice', { name: node.viaName }) : null

  return (
    <aside
      data-mesh-node-drawer={node.id}
      aria-label={node.name}
      className="pointer-events-auto absolute top-16 right-4 bottom-16 z-30 flex w-[380px] max-w-[calc(100%-2rem)] flex-col overflow-hidden rounded-xl border border-border/80 bg-background/95 shadow-2xl backdrop-blur-md"
    >
      <div className="flex shrink-0 items-center justify-between gap-2.5 border-b border-border/60 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <MeshDeviceIcon node={node} className="size-4" />
            <span
              className={cn(
                'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background',
                node.suspended || node.needsUpgrade
                  ? 'bg-warning'
                  : node.online
                    ? 'bg-success'
                    : 'bg-muted-foreground/45',
              )}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="truncate text-sm font-semibold text-foreground">{node.name}</h3>
              {node.owner && (
                <Badge variant="outline" className="h-4 gap-0.5 px-1.5 text-[10px]">
                  <Crown className="size-2.5" />
                  {t('settings.remote.mesh.ownerBadge')}
                </Badge>
              )}
              {!node.owner && !node.roles && node.admin && (
                <Badge variant="outline" className="h-4 gap-0.5 px-1.5 text-[10px]">
                  <Shield className="size-2.5" />
                  {t('settings.remote.mesh.adminBadge')}
                </Badge>
              )}
            </div>
            <p className="truncate text-[11px] text-muted-foreground" data-mesh-node-status="">
              {[roleSubtitle, status, route, via].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {node.nodeKind === 'mesh-member' && node.member?.kind !== 'phone' && node.fingerprint && (
            <IconButton
              size="sm"
              tooltip={t('settings.remote.mesh.status.reconnect')}
              disabled={props.busy || node.suspended}
              onClick={() => props.onReconnect(node.fingerprint!)}
            >
              <RefreshCw />
            </IconButton>
          )}
          <MeshNodeActionsMenu node={node} mesh={props.mesh} busy={props.busy} actions={props.actions} />
          <IconButton
            size="sm"
            tooltip={t('settings.remote.mesh.graph.closeInspector')}
            onClick={onClose}
          >
            <X />
          </IconButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5 [scrollbar-gutter:stable]">
        {node.roles ? (
          <MeshPersonalInspector
            key={node.id}
            node={node}
            mesh={props.mesh}
            selfName={props.selfName}
            localHarnessIds={props.localHarnessIds}
            busy={props.busy}
            actions={props.actions}
          />
        ) : <MeshNodeInspector
          key={node.id}
          node={node}
          localHarnessIds={props.localHarnessIds}
          mesh={props.mesh}
          controlSwitch={props.controlSwitch}
          busy={props.busy}
          actions={props.actions}
        />}
      </div>
    </aside>
  )
}

function nodeStatusLabel(node: MeshTreeNode, t: TFunction): string {
  if (node.suspended) return t('settings.remote.mesh.suspendedStatus')
  if (node.needsUpgrade) return t('settings.remote.mesh.needsUpgradeStatus')
  const state = node.environment?.state
  if (state && state !== 'offline') return t(`settings.environments.state.${state}`)
  return node.online ? t('settings.environments.state.connected') : t('settings.environments.offline')
}
