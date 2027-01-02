import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { MeshDesktopInspector } from './MeshDesktopInspector'
import type { ControlSwitch, MeshNodeInspectorActions } from './MeshInspectorShared'
import { MeshPhoneInspector } from './MeshPhoneInspector'
import { MeshRemoteNodeInspector } from './MeshRemoteNodeInspector'
import { resolveDeviceCategory, type MeshTreeNode } from './mesh-tree-model'

export type { MeshNodeInspectorActions }

export function MeshNodeInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  controlSwitch: ControlSwitch
  localHarnessIds?: readonly string[]
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const category = resolveDeviceCategory(props.node)

  if (category === 'phone') {
    return (
      <MeshPhoneInspector
        node={props.node}
        mesh={props.mesh}
        localHarnessIds={props.localHarnessIds}
        controlSwitch={props.controlSwitch}
        busy={props.busy}
        actions={props.actions}
      />
    )
  }

  if (category === 'node') {
    return (
      <MeshRemoteNodeInspector
        node={props.node}
        mesh={props.mesh}
        localHarnessIds={props.localHarnessIds}
        busy={props.busy}
        actions={props.actions}
      />
    )
  }

  return (
    <MeshDesktopInspector
      node={props.node}
      mesh={props.mesh}
      localHarnessIds={props.localHarnessIds}
      controlSwitch={props.controlSwitch}
      busy={props.busy}
      actions={props.actions}
    />
  )
}
