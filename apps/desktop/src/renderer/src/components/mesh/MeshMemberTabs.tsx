import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { ControlledPanel, MemberSharingPanel, type MeshNodeInspectorActions } from './MeshInspectorShared'
import { MeshRemoteGrantsPanel } from './MeshRemoteGrantsPanel'
import type { MeshTreeNode } from './mesh-tree-model'

/** A desktop or node member: what I use on it, and what it may use on this desktop. */
export function MemberTabs(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  localHarnessIds?: readonly string[]
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<'controlled' | 'sharing'>('controlled')
  const { environment, fingerprint } = props.node
  const canManage = !environment?.meshOnly ||
    environment.meshMembers?.some(member => member.key === fingerprint && member.callerGrants.includes('access'))
  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as 'controlled' | 'sharing')}>
      <TabsList className="grid h-auto w-full grid-cols-2 p-1">
        <TabsTrigger value="controlled" className="gap-1.5 py-2 text-xs">
          <ArrowUpRight className="size-3.5" />
          {t('settings.remote.mesh.inspector.tabControlled')}
        </TabsTrigger>
        <TabsTrigger value="sharing" className="gap-1.5 py-2 text-xs">
          <ArrowDownLeft className="size-3.5" />
          {t('settings.remote.mesh.inspector.tabSharing')}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="controlled" className="mt-3 space-y-4">
        <ControlledPanel node={props.node} busy={props.busy} actions={props.actions} />
        {canManage && fingerprint && environment && props.actions.onLoadRemoteGrants && props.actions.onSaveRemoteGrants && (
          <MeshRemoteGrantsPanel
            key={fingerprint}
            memberName={props.node.name}
            memberFingerprint={fingerprint}
            harnessIds={environment.capabilities?.harnessIds}
            adminRole={props.mesh.isOwner === true || props.mesh.isAdmin === true}
            busy={props.busy}
            load={props.actions.onLoadRemoteGrants}
            save={props.actions.onSaveRemoteGrants}
          />
        )}
      </TabsContent>
      <TabsContent value="sharing" className="mt-3">
        <MemberSharingPanel
          node={props.node}
          mesh={props.mesh}
          localHarnessIds={props.localHarnessIds}
          busy={props.busy}
          actions={props.actions}
        />
      </TabsContent>
    </Tabs>
  )
}
