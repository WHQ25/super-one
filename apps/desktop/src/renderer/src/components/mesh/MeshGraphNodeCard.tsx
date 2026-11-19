import { useTranslation } from 'react-i18next'
import {
  Cloud,
  Crown,
  Link2,
  Network,
  Shield,
  Sparkles,
  Terminal,
  Wifi,
  type LucideIcon,
} from 'lucide-react'
import { capabilitiesInEverything } from '@superone/shared/environment/capability-catalog'
import type { NodeLinkPath } from '@superone/shared/environment/node-route'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import { MeshDeviceIcon } from './MeshDeviceIcon'
import type { MeshGraphEdge, PositionedGraphNode } from './mesh-graph-layout'
import type { MeshTreeNode } from './mesh-tree-model'

const PATH_ICONS: Record<NodeLinkPath, LucideIcon> = {
  lan: Wifi,
  tailscale: Network,
  relay: Cloud,
  ssh: Terminal,
  direct: Link2,
}

const EVERYTHING_COUNT = capabilitiesInEverything().length

function statusDotClass(node: MeshTreeNode): string {
  if (node.suspended || node.needsUpgrade) return 'bg-warning'
  if (node.online) return 'bg-success'
  return 'bg-muted-foreground/45'
}

function nodeSummary(node: MeshTreeNode, t: ReturnType<typeof useTranslation>['t']): string {
  if (node.nodeKind === 'mesh-passed-on') {
    return t('settings.remote.mesh.grantCount', { count: node.passedOnGrants.length })
  }
  if (node.nodeKind === 'mesh-member') {
    if (node.suspended) return t('settings.remote.mesh.suspendedStatus')
    if (node.needsUpgrade) return t('settings.remote.mesh.needsUpgradeStatus')
    const hasAll = node.grants.some((g) => g.capability === '*') || node.grants.length >= EVERYTHING_COUNT
    if (hasAll) return t('settings.remote.mesh.fullControlCount')
    if (node.grants.length > 0) return t('settings.remote.mesh.grantCount', { count: node.grants.length })
    return t('settings.remote.mesh.noGrants')
  }
  if (node.nodeKind === 'legacy-phone' || node.nodeKind === 'legacy-controller') {
    if (node.online) return t('settings.remote.mesh.legacyBadge')
    if (node.needsUpgrade) return t('resources.remote.needsRepair')
    return t('settings.environments.offline')
  }
  if (node.nodeKind === 'legacy-environment') {
    const state = node.online ? t('settings.environments.state.connected') : t('settings.environments.offline')
    return node.channelLabel ? `${node.channelLabel} · ${state}` : state
  }
  return ''
}

export function EdgeRoutePill(props: {
  edge: MeshGraphEdge
  active: boolean
  dimmed: boolean
  onSelect: () => void
}) {
  const { t } = useTranslation()
  const { edge, active, dimmed } = props
  const Icon = edge.routePath ? PATH_ICONS[edge.routePath] : null
  const label = edge.routePath
    ? t(`settings.environments.path.${edge.routePath}`)
    : edge.kind === 'passed-on'
      ? t('settings.remote.mesh.passedOnBadge')
      : edge.channelLabel
  if (!label) return null
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        props.onSelect()
      }}
      style={{
        left: `${edge.midX}px`,
        top: `${edge.midY}px`,
        transform: 'translate(-50%, -50%)',
      }}
      className={cn(
        'absolute z-10 inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium shadow-xs backdrop-blur-sm transition-all',
        edge.kind === 'legacy-online'
          ? 'border-warning/40 bg-background/95 text-warning'
          : edge.kind === 'mesh-online' || edge.kind === 'passed-on'
            ? 'border-border/80 bg-background/95 text-foreground'
            : 'border-border/60 bg-background/85 text-muted-foreground',
        active && 'border-primary/60 text-primary',
        dimmed && 'opacity-35',
      )}
    >
      {Icon && <Icon className="size-2.5 shrink-0" />}
      <span>{label}</span>
    </button>
  )
}

export function GraphNodeCard(props: {
  item: PositionedGraphNode
  inMesh: boolean
  selected: boolean
  dimmed: boolean
  relayConnected: boolean
  lanActive: boolean
  busy: boolean
  onSelect: () => void
  onHover: (id: string | null) => void
  onUpgradeLegacy?: (node: MeshTreeNode) => void
}) {
  const { t } = useTranslation()
  const { item, selected, dimmed } = props
  const { node } = item
  const isSelf = node.nodeKind === 'self'
  const canQuickUpgrade =
    (node.nodeKind === 'legacy-phone' || node.nodeKind === 'legacy-controller') &&
    node.online &&
    Boolean(props.onUpgradeLegacy)

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-graph-node={node.id}
      style={{
        left: `${item.x}px`,
        top: `${item.y}px`,
        transform: 'translate(-50%, -50%)',
      }}
      onClick={(e) => {
        e.stopPropagation()
        props.onSelect()
      }}
      onMouseEnter={() => props.onHover(node.id)}
      onMouseLeave={() => props.onHover(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          e.stopPropagation()
          props.onSelect()
        }
      }}
      className={cn(
        'absolute z-20 cursor-pointer select-none rounded-xl border bg-background/95 shadow-sm backdrop-blur-md transition-all duration-150',
        isSelf
          ? 'w-[244px] p-3.5 shadow-md'
          : 'w-[196px] p-3 hover:-translate-y-0.5 hover:shadow-md',
        selected
          ? 'border-primary ring-2 ring-primary/25 shadow-lg'
          : isSelf
            ? 'border-primary/45 ring-4 ring-primary/[0.07] hover:border-primary/70'
            : node.nodeKind === 'legacy-phone' || node.nodeKind === 'legacy-controller'
              ? 'border-warning/45 hover:border-warning/80'
              : 'border-border/80 hover:border-primary/50',
        dimmed && 'opacity-45',
      )}
    >
      <div className="flex items-center gap-2.5">
        <div
          className={cn(
            'relative flex shrink-0 items-center justify-center rounded-lg',
            isSelf
              ? 'size-11 bg-primary/14 text-primary'
              : 'size-9 bg-muted text-muted-foreground',
          )}
        >
          <MeshDeviceIcon node={node} className={isSelf ? 'size-6' : 'size-4.5'} />
          <span
            className={cn(
              'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background',
              statusDotClass(node),
            )}
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <span className={cn('truncate text-foreground', isSelf ? 'text-[15px] font-semibold' : 'text-[13px] font-medium')}>
              {node.name}
            </span>
            {node.owner && <Crown className="size-3 shrink-0 text-warning" />}
            {!node.owner && node.admin && <Shield className="size-3 shrink-0 text-primary" />}
          </div>

          {isSelf ? (
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>{t('settings.remote.mesh.thisDevice')}</span>
              <span className="inline-flex items-center gap-1">
                <Cloud className={cn('size-3', props.relayConnected ? 'text-success' : 'text-muted-foreground/40')} />
                <Wifi className={cn('size-3', props.lanActive ? 'text-success' : 'text-muted-foreground/40')} />
              </span>
            </div>
          ) : (
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{nodeSummary(node, t)}</p>
          )}
        </div>
      </div>

      {isSelf && props.inMesh && (
        <div className="mt-2 flex items-center justify-between gap-1.5 border-t border-border/50 pt-1.5">
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            {node.owner
              ? t('settings.remote.mesh.ownerBadge')
              : node.admin
                ? t('settings.remote.mesh.adminBadge')
                : t('settings.remote.mesh.memberBadge')}
          </Badge>
          <span className="text-[10px] text-muted-foreground">
            {t('settings.remote.mesh.graph.clickToInspect')}
          </span>
        </div>
      )}

      {canQuickUpgrade && (
        <div className="mt-2 border-t border-border/50 pt-1.5">
          <Button
            size="sm"
            variant="outline"
            className="h-6 w-full gap-1 border-warning/45 bg-warning/10 px-2 text-[11px] text-warning hover:bg-warning/20"
            disabled={props.busy}
            onClick={(e) => {
              e.stopPropagation()
              props.onUpgradeLegacy?.(node)
            }}
          >
            <Sparkles className="size-3" />
            {t('settings.remote.mesh.upgradeNow')}
          </Button>
        </div>
      )}
    </div>
  )
}
