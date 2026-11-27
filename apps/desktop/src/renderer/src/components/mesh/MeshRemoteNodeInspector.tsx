import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDownLeft, ArrowUpCircle, ArrowUpRight, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import {
  DangerFooter,
  EnvironmentToggleButton,
  MemberSharingPanel,
  PassedOnGrantsList,
  RemoveActionButton,
  type MeshNodeInspectorActions,
} from './MeshInspectorShared'
import type { MeshTreeNode } from './mesh-tree-model'

export function MeshRemoteNodeInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { node, mesh, busy, actions } = props
  const [tab, setTab] = useState<'controlled' | 'sharing'>('controlled')
  const [hardwareOpen, setHardwareOpen] = useState(false)
  const canManageRoster = mesh.isOwner === true || mesh.isAdmin === true

  if (node.nodeKind === 'mesh-passed-on') {
    return (
      <div className="space-y-4" data-mesh-inspector="passed-on" data-mesh-category="node">
        {node.viaName && (
          <p className="rounded-lg border border-border/50 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            {t('settings.remote.mesh.inspector.passedOnOnlyHint', { name: node.viaName })}
          </p>
        )}
        <PassedOnGrantsList grants={node.passedOnGrants} />
      </div>
    )
  }

  const harnesses = node.environment?.capabilities?.harnessIds ?? []
  const machine = node.environment?.machine

  const controlledBody = (
    <div className="space-y-3 rounded-lg border border-border/50 bg-muted/20 p-3">
      {node.environment && (
        <div className="flex flex-wrap items-center gap-2">
          <EnvironmentToggleButton
            online={node.online}
            connectionId={node.environment.connectionId}
            busy={busy}
            onConnect={actions.onConnectEnv}
            onDisconnect={actions.onDisconnectEnv}
          />
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 text-xs"
            disabled={busy}
            onClick={() => actions.onRetryEnv(node.environment!.connectionId)}
          >
            <RefreshCw className="size-3" />
            {t('settings.environments.retryNow')}
          </Button>
          {node.channelLabel === 'SSH' && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-xs"
              disabled={busy}
              onClick={() => actions.onUpgradeEnv(node.environment!.connectionId)}
            >
              <ArrowUpCircle className="size-3" />
              {t('settings.environments.upgradeNode')}
            </Button>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-muted-foreground">
          {t('settings.remote.mesh.inspector.nodeHarnessesTitle')}
        </div>
        {harnesses.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {harnesses.map((h) => (
              <Badge key={h} variant="secondary" className="h-5 px-2 font-mono text-[10px]">
                {h}
              </Badge>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            {t('settings.remote.mesh.inspector.nodeHarnessesEmpty')}
          </p>
        )}
      </div>

      {machine && (
        <div className="border-t border-border/40 pt-2">
          <button
            type="button"
            onClick={() => setHardwareOpen((prev) => !prev)}
            className="flex w-full items-center justify-between text-[11px] text-muted-foreground hover:text-foreground"
          >
            <span>{t('settings.remote.mesh.inspector.nodeHardwareTitle')}</span>
            {hardwareOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
          {hardwareOpen && (
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              {machine.os} · {machine.cpuCores}c · {Math.round(machine.memoryBytes / (1024 ** 3))} GB
              {machine.gpus?.length ? ` · ${machine.gpus.join(', ')}` : ''}
            </div>
          )}
        </div>
      )}
    </div>
  )

  return (
    <div className="space-y-4" data-mesh-inspector={node.nodeKind === 'mesh-member' ? 'member' : 'legacy'} data-mesh-category="node">
      {node.nodeKind === 'mesh-member' && node.fingerprint ? (
        <Tabs value={tab} onValueChange={(v) => setTab(v as 'controlled' | 'sharing')}>
          <TabsList className="grid h-auto w-full grid-cols-2 p-1">
            <TabsTrigger value="controlled" className="gap-1.5 py-2 text-xs">
              <ArrowDownLeft className="size-3.5" />
              {t('settings.remote.mesh.inspector.tabControlled')}
            </TabsTrigger>
            <TabsTrigger value="sharing" className="gap-1.5 py-2 text-xs">
              <ArrowUpRight className="size-3.5" />
              {t('settings.remote.mesh.inspector.tabSharing')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="controlled" className="mt-3">
            {controlledBody}
          </TabsContent>
          <TabsContent value="sharing" className="mt-3">
            <MemberSharingPanel node={node} mesh={mesh} busy={busy} actions={actions} />
          </TabsContent>
        </Tabs>
      ) : (
        controlledBody
      )}

      {(node.nodeKind === 'mesh-member' && node.fingerprint) ? (
        canManageRoster && !node.owner ? (
          <DangerFooter>
            <div className="flex justify-end">
              <RemoveActionButton
                label={t('settings.remote.mesh.inspector.removeButton')}
                busy={busy}
                onClick={() => actions.onRequestRemoveMember(node)}
              />
            </div>
          </DangerFooter>
        ) : null
      ) : node.environment ? (
        <DangerFooter>
          <div className="flex justify-end">
            <RemoveActionButton
              label={t('settings.environments.forget')}
              busy={busy}
              onClick={() => actions.onForgetEnv(node.environment!.connectionId, node.name)}
            />
          </div>
        </DangerFooter>
      ) : null}
    </div>
  )
}
