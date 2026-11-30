import { useTranslation } from 'react-i18next'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Switch } from '@superone/ui/components/ui/switch'
import {
  LegacyUpgradeCard,
  MemberSharingPanel,
  type MeshNodeInspectorActions,
} from './MeshInspectorShared'
import type { MeshTreeNode } from './mesh-tree-model'

/** A phone only controls this desktop, so there is no "I control it" side. */
export function MeshPhoneInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  controlAllowed: boolean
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
      <LegacyUpgradeCard
        name={node.name}
        busy={busy}
        onUpgrade={() => actions.onUpgradeLegacy(node)}
      />

      {node.pairedPhone && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground">
              {t('settings.remote.thisDevice.desktop.allow', { name: node.name })}
            </div>
            {node.pairedPhone.needsRepair && (
              <p className="mt-0.5 text-[11px] text-muted-foreground">{t('resources.remote.needsRepairHint')}</p>
            )}
          </div>
          <Switch
            checked={node.pairedPhone.enabled && props.controlAllowed}
            disabled={!props.controlAllowed || busy}
            onCheckedChange={(enabled) => actions.onSetLegacyPhoneEnabled(node.pairedPhone!.id, enabled)}
          />
        </div>
      )}
    </div>
  )
}
