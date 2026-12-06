import { useTranslation } from 'react-i18next'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { meshCanAdmit } from './MeshAddDeviceMenu'
import {
  ControlledPanel,
  PassedOnGrantsList,
  type MeshNodeInspectorActions,
} from './MeshInspectorShared'
import { MemberTabs } from './MeshMemberTabs'
import type { MeshTreeNode } from './mesh-tree-model'

export function MeshRemoteNodeInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  localHarnessIds?: readonly string[]
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { node, busy, actions } = props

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

  if (node.nodeKind === 'mesh-member' && node.fingerprint) {
    return (
      <div data-mesh-inspector="member" data-mesh-category="node">
        <MemberTabs {...props} />
      </div>
    )
  }

  return (
    <div data-mesh-inspector="legacy" data-mesh-category="node">
      <ControlledPanel
        node={node}
        busy={busy}
        actions={actions}
        canJoinMesh={node.nodeKind === 'legacy-environment' && node.channelLabel === 'SSH' && meshCanAdmit(props.mesh)}
      />
    </div>
  )
}
