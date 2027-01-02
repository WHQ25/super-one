import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Cloud, Crown, Shield, Wifi } from 'lucide-react'
import { Badge } from '@superone/ui/components/ui/badge'
import { cn } from '@superone/ui/lib/utils'
import { MeshDeviceIcon } from './MeshDeviceIcon'
import { edgeControlArrows } from './mesh-graph-layout'
import type { MeshTreeNode, ReachableDeviceTree } from './mesh-tree-model'

type FilterMode = 'all' | 'online' | 'offline'

function collectAllPeers(root: MeshTreeNode): MeshTreeNode[] {
  const peers: MeshTreeNode[] = []
  const walk = (node: MeshTreeNode, depth: number) => {
    if (depth >= 1) peers.push(node)
    for (const child of node.children) {
      walk(child, depth + 1)
    }
  }
  walk(root, 0)
  return peers
}

function statusDotClass(node: MeshTreeNode): string {
  if (node.suspended || node.needsUpgrade) return 'bg-warning'
  return node.online ? 'bg-success' : 'bg-muted-foreground/45'
}

export function MeshDeviceGridView(props: {
  tree: ReachableDeviceTree
  inMesh: boolean
  selectedId: string | null
  relayConnected: boolean
  lanActive: boolean
  onSelect: (id: string) => void
}) {
  const { t } = useTranslation()
  const [filter, setFilter] = useState<FilterMode>('all')
  const { root } = props.tree

  const allPeers = useMemo(() => collectAllPeers(root), [root])
  const onlineCount = useMemo(() => allPeers.filter((n) => n.online && !n.suspended).length, [allPeers])
  const offlineCount = allPeers.length - onlineCount

  const matchesFilter = (node: MeshTreeNode) => {
    if (filter === 'online') return node.online && !node.suspended
    if (filter === 'offline') return !node.online || Boolean(node.suspended)
    return true
  }

  const controlThisDevice = allPeers.filter((n) => edgeControlArrows(n).arrowFrom && matchesFilter(n))
  const controlOtherDevices = allPeers.filter((n) => edgeControlArrows(n).arrowTo && matchesFilter(n))

  const sections = [
    { id: 'controllers', title: t('settings.remote.mesh.graph.filterControllers'), items: controlThisDevice },
    { id: 'controlled', title: t('settings.remote.mesh.graph.filterControlled'), items: controlOtherDevices },
  ].filter((s) => s.items.length > 0)

  return (
    <div data-mesh-device-grid="" className="flex-1 overflow-y-auto px-6 pt-18 pb-16">
      <div className="mx-auto flex max-w-7xl flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-background/85 px-4 py-3 shadow-xs backdrop-blur-md">
          <button
            type="button"
            onClick={() => props.onSelect(root.id)}
            className="flex min-w-0 items-center gap-3 text-left transition-opacity hover:opacity-85"
          >
            <div className="relative flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/14 text-primary">
              <MeshDeviceIcon node={root} className="size-5" />
              <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-success ring-2 ring-background" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-semibold text-foreground">{root.name}</span>
                {root.owner && <Crown className="size-3.5 shrink-0 text-warning" />}
                {!root.owner && !root.roles && root.admin && <Shield className="size-3.5 shrink-0 text-primary" />}
                {props.inMesh && !root.roles && (
                  <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                    {root.owner ? t('settings.remote.mesh.ownerBadge') : t('settings.remote.mesh.centerBadge')}
                  </Badge>
                )}
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                <span>{t('settings.remote.mesh.thisDevice')}</span>
                <span className="inline-flex items-center gap-1">
                  <Cloud className={cn('size-3', props.relayConnected ? 'text-success' : 'text-muted-foreground/40')} />
                  <Wifi className={cn('size-3', props.lanActive ? 'text-success' : 'text-muted-foreground/40')} />
                </span>
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-1">
            {(
              [
                ['all', `All (${allPeers.length})`],
                ['online', `Online (${onlineCount})`],
                ['offline', `Offline (${offlineCount})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  filter === key
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {sections.map((section) => (
          <section key={section.id} className="flex flex-col gap-2.5">
            <div className="flex items-center gap-2 px-0.5">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {section.title}
              </h3>
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                {section.items.length}
              </span>
            </div>

            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2.5">
              {section.items.map((node) => {
                const selected = props.selectedId === node.id
                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => props.onSelect(node.id)}
                    className={cn(
                      'flex items-center gap-2.5 rounded-xl border bg-background/90 px-3 py-2.5 text-left transition-all hover:border-primary/50 hover:shadow-sm',
                      selected
                        ? 'border-primary ring-2 ring-primary/20'
                        : node.nodeKind === 'legacy-phone' || node.nodeKind === 'legacy-controller'
                          ? 'border-warning/40'
                          : 'border-border/75',
                    )}
                  >
                    <div className="relative flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <MeshDeviceIcon node={node} className="size-4.5" />
                      <span
                        className={cn(
                          'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background',
                          statusDotClass(node),
                        )}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate text-[13px] font-medium text-foreground">{node.name}</span>
                        {node.owner && <Crown className="size-3 shrink-0 text-warning" />}
                        {!node.owner && !node.roles && node.admin && <Shield className="size-3 shrink-0 text-primary" />}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
                        <span className="truncate">
                          {node.viaName
                            ? t('settings.remote.mesh.viaDevice', { name: node.viaName })
                            : node.suspended
                              ? t('settings.remote.mesh.suspendedBadge')
                              : node.needsUpgrade
                                ? t('resources.remote.needsRepair')
                                : node.online
                                  ? t('settings.environments.state.connected')
                                  : t('settings.environments.offline')}
                        </span>
                        {node.routePath && (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[9.5px] uppercase">
                            {node.routePath}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
