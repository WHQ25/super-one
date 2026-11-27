import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Crown,
  Shield,
  X,
} from 'lucide-react'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import { MeshDeviceIcon } from './MeshDeviceIcon'
import { MeshNodeInspector, type MeshNodeInspectorActions } from './MeshNodeInspector'
import { resolveDeviceCategory, type MeshTreeNode } from './mesh-tree-model'

export function MeshNodeDrawer(props: {
  node: MeshTreeNode | null
  mesh: MeshDevicesSnapshot
  controlAllowed: boolean
  busy: boolean
  actions: MeshNodeInspectorActions
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { node, onClose } = props

  useEffect(() => {
    if (!node) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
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

  const metaDetail = node.nodeKind === 'mesh-member' && node.fingerprint
    ? `${node.fingerprint.slice(0, 10)}…`
    : node.nodeKind === 'mesh-passed-on' && node.viaName
      ? t('settings.remote.mesh.viaDevice', { name: node.viaName })
      : node.nodeKind === 'legacy-environment' && node.channelLabel
        ? node.channelLabel
        : null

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
              {!node.owner && node.admin && (
                <Badge variant="outline" className="h-4 gap-0.5 px-1.5 text-[10px]">
                  <Shield className="size-2.5" />
                  {t('settings.remote.mesh.adminBadge')}
                </Badge>
              )}
            </div>
            <p className="truncate text-[11px] text-muted-foreground">
              {roleSubtitle}
              {metaDetail && <span className="ml-1.5 font-mono text-[10px] opacity-80">· {metaDetail}</span>}
            </p>
          </div>
        </div>
        <IconButton
          size="sm"
          tooltip={t('settings.remote.mesh.graph.closeInspector')}
          onClick={onClose}
        >
          <X />
        </IconButton>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        <MeshNodeInspector
          node={node}
          mesh={props.mesh}
          controlAllowed={props.controlAllowed}
          busy={props.busy}
          actions={props.actions}
        />
      </div>
    </aside>
  )
}
