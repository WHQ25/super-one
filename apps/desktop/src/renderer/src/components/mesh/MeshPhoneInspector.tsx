import { useTranslation } from 'react-i18next'
import { ArrowUpRight } from 'lucide-react'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Switch } from '@superone/ui/components/ui/switch'
import {
  DangerFooter,
  DrawerSection,
  LegacyUpgradeCard,
  MemberSharingPanel,
  RemoveActionButton,
  type MeshNodeInspectorActions,
} from './MeshInspectorShared'
import type { MeshTreeNode } from './mesh-tree-model'

export function MeshPhoneInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  controlAllowed: boolean
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { node, mesh, busy, actions } = props
  const canManageRoster = mesh.isOwner === true || mesh.isAdmin === true

  if (node.nodeKind === 'mesh-member' && node.fingerprint) {
    return (
      <div className="space-y-4" data-mesh-inspector="member" data-mesh-category="phone">
        <DrawerSection
          title={(
            <span className="inline-flex items-center gap-1.5">
              <ArrowUpRight className="size-3.5 text-muted-foreground" />
              {t('settings.remote.mesh.inspector.tabSharing')}
            </span>
          )}
          description={t('settings.remote.mesh.grants.description', { name: node.name })}
        >
          <MemberSharingPanel node={node} mesh={mesh} busy={busy} actions={actions} />
        </DrawerSection>

        {canManageRoster && !node.owner && (
          <DangerFooter>
            <div className="flex justify-end">
              <RemoveActionButton
                label={t('settings.remote.mesh.inspector.removeButton')}
                busy={busy}
                onClick={() => actions.onRequestRemoveMember(node)}
              />
            </div>
          </DangerFooter>
        )}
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
        <>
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

          <DangerFooter>
            <div className="flex justify-end">
              <RemoveActionButton
                label={t('resources.remote.remove')}
                busy={busy}
                onClick={() => actions.onRemoveLegacyPhone(node.pairedPhone!.id)}
              />
            </div>
          </DangerFooter>
        </>
      )}
    </div>
  )
}
