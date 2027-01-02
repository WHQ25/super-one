import { useTranslation } from 'react-i18next'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import {
  MemberSharingPanel,
  PairedDeviceControl,
  type ControlSwitch,
  type MeshNodeInspectorActions,
} from './MeshInspectorShared'
import type { MeshTreeNode } from './mesh-tree-model'

/** A phone only controls this desktop, so there is no "I control it" side. */
export function MeshPhoneInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  controlSwitch: ControlSwitch
  localHarnessIds?: readonly string[]
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { node, mesh, busy, actions } = props

  if (node.nodeKind === 'mesh-member' && node.fingerprint) {
    return (
      <div className="space-y-2.5" data-mesh-inspector="member" data-mesh-category="phone">
        <h4 className="text-xs font-semibold text-foreground">{t('settings.remote.mesh.inspector.tabSharing')}</h4>
        <MemberSharingPanel node={node} mesh={mesh} localHarnessIds={props.localHarnessIds} busy={busy} actions={actions} />
      </div>
    )
  }

  return (
    <div className="space-y-4" data-mesh-inspector="legacy" data-mesh-category="phone">
      {node.pairedPhone && (
        <PairedDeviceControl
          name={node.name}
          enabled={node.pairedPhone.enabled}
          {...(node.pairedPhone.needsRepair ? { hint: t('resources.remote.needsRepairHint') } : {})}
          controlSwitch={props.controlSwitch}
          busy={busy}
          onChange={(enabled) => actions.onSetLegacyPhoneEnabled(node.pairedPhone!.id, enabled)}
        />
      )}
    </div>
  )
}
