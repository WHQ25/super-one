import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  ChevronDown,
  ChevronRight,
  Crown,
  LogOut,
  Plug,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  Unplug,
} from 'lucide-react'
import { CAPABILITY_IDS, type CapabilityId } from '@superone/shared/environment/capability-catalog'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import { SettingsRow, SettingsSection, settingsRowClassName } from '../settings/SettingsSection'
import { MeshGrantsEditor, type GrantDraftItem } from './MeshGrantsEditor'
import type { MeshTreeNode } from './mesh-tree-model'

const OFFERABLE_CAPABILITIES: readonly CapabilityId[] = CAPABILITY_IDS.filter((id) => id !== 'access')

export interface MeshNodeInspectorActions {
  onCreateMesh: () => void
  onOpenJoinMesh: () => void
  onRequestLeaveMesh: () => void
  onToggleOfferedCapability: (capability: string, enabled: boolean) => void
  onSaveGrants: (memberFingerprint: string, grants: GrantDraftItem[]) => void
  onToggleSuspendMember: (memberFingerprint: string, suspended: boolean) => void
  onRequestRemoveMember: (node: MeshTreeNode) => void
  onRequestHandover: (node: MeshTreeNode) => void
  onUpgradeLegacy: (node: MeshTreeNode) => void
  onSetLegacyPhoneEnabled: (id: string, enabled: boolean) => void
  onRemoveLegacyPhone: (id: string) => void
  onSetLegacyControllerEnabled: (id: string, enabled: boolean) => void
  onRemoveLegacyController: (id: string) => void
  onConnectEnv: (connectionId: string) => void
  onDisconnectEnv: (connectionId: string) => void
  onRetryEnv: (connectionId: string) => void
  onUpgradeEnv: (connectionId: string) => void
  onForgetEnv: (connectionId: string, label: string) => void
}

export function MeshNodeInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  controlAllowed: boolean
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { node, mesh, busy, actions } = props
  const [offeredOpen, setOfferedOpen] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)
  const inMesh = mesh.inMesh === true
  const canManageRoster = mesh.isOwner === true || mesh.isAdmin === true
  const disabledSet = new Set(mesh.disabledCapabilities ?? [])

  if (node.nodeKind === 'self') {
    const activity = mesh.activity ?? []
    return (
      <div className="space-y-4" data-mesh-inspector="self">
        {!inMesh && (
          <SettingsSection>
            <div className={cn(settingsRowClassName, 'flex flex-wrap items-center justify-between gap-3')}>
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">{t('settings.remote.mesh.status.notInMesh')}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{t('settings.remote.mesh.status.notInMeshHint')}</p>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" className="h-7" disabled={busy} onClick={actions.onCreateMesh}>
                  {t('settings.remote.mesh.status.createMesh')}
                </Button>
                <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={actions.onOpenJoinMesh}>
                  {t('settings.remote.mesh.status.joinMesh')}
                </Button>
              </div>
            </div>
          </SettingsSection>
        )}

        {mesh.frozen && (
          <div className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-foreground">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
            <span>{t('settings.remote.mesh.status.frozenWarning')}</span>
          </div>
        )}

        {mesh.warning && (
          <div className="flex gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-foreground">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>{mesh.warning}</span>
          </div>
        )}

        <SettingsSection
          title={t('settings.remote.mesh.inspector.offeredTitle')}
          actions={(
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1 text-xs text-muted-foreground"
              onClick={() => setOfferedOpen((prev) => !prev)}
            >
              {offeredOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              {OFFERABLE_CAPABILITIES.length - disabledSet.size}/{OFFERABLE_CAPABILITIES.length}
            </Button>
          )}
        >
          <div className={settingsRowClassName}>
            <p className="text-xs text-muted-foreground">{t('settings.remote.mesh.inspector.offeredDescription')}</p>
            {offeredOpen && (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {OFFERABLE_CAPABILITIES.map((capId) => {
                  const enabled = !disabledSet.has(capId)
                  return (
                    <div
                      key={capId}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background/70 px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-foreground">
                          {t(`settings.remote.mesh.grants.capabilityNames.${capId}`)}
                        </div>
                        <div className="truncate font-mono text-[10px] text-muted-foreground">{capId}</div>
                      </div>
                      <Switch
                        checked={enabled}
                        disabled={busy}
                        aria-label={t(`settings.remote.mesh.grants.capabilityNames.${capId}`)}
                        onCheckedChange={(checked) => actions.onToggleOfferedCapability(capId, checked)}
                      />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </SettingsSection>

        {inMesh && (
          <SettingsSection title={t('settings.remote.mesh.inspector.governanceTitle')}>
            {mesh.meshId && (
              <SettingsRow
                label={t('settings.remote.mesh.status.meshIdLabel')}
                description={<span className="font-mono text-[11px]">{mesh.meshId.slice(0, 24)}…</span>}
              >
                <Badge variant="outline" className="text-[11px]">
                  {mesh.isOwner
                    ? t('settings.remote.mesh.ownerBadge')
                    : mesh.isAdmin
                      ? t('settings.remote.mesh.adminBadge')
                      : t('settings.remote.mesh.memberBadge')}
                </Badge>
              </SettingsRow>
            )}
            <SettingsRow label={t('settings.remote.mesh.status.leaveMesh')}>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy} onClick={actions.onOpenJoinMesh}>
                  {t('settings.remote.mesh.status.joinMesh')}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-7 gap-1 text-xs"
                  disabled={busy}
                  onClick={actions.onRequestLeaveMesh}
                >
                  <LogOut className="size-3" />
                  {t('settings.remote.mesh.status.leaveMesh')}
                </Button>
              </div>
            </SettingsRow>
          </SettingsSection>
        )}

        <SettingsSection
          title={(
            <span className="inline-flex items-center gap-1.5">
              <Activity className="size-3.5 text-muted-foreground" />
              {t('settings.remote.mesh.inspector.activityTitle')}
            </span>
          )}
          actions={activity.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1 text-xs text-muted-foreground"
              onClick={() => setActivityOpen((prev) => !prev)}
            >
              {activityOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              {activity.length}
            </Button>
          ) : null}
        >
          {activity.length === 0 ? (
            <p className={cn(settingsRowClassName, 'text-xs text-muted-foreground')}>
              {t('settings.remote.mesh.inspector.activityEmpty')}
            </p>
          ) : activityOpen ? (
            <ul className="divide-y divide-border/50">
              {activity.map((entry, idx) => (
                <li key={entry.id ?? `${entry.directCaller}-${idx}`} className={cn(settingsRowClassName, 'text-xs')}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {t('settings.remote.mesh.inspector.activityDirect')}: {entry.directCaller}
                    </span>
                    {entry.capability && (
                      <Badge variant="secondary" className="h-4 font-mono text-[10px]">
                        {entry.capability}
                      </Badge>
                    )}
                  </div>
                  {entry.reported.length > 0 && (
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {t('settings.remote.mesh.inspector.activityReported')}: {entry.reported.join(' → ')}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className={cn(settingsRowClassName, 'text-xs text-muted-foreground')}>
              {activity[0]!.directCaller}
              {activity[0]!.capability ? ` · ${activity[0]!.capability}` : ''}
            </p>
          )}
        </SettingsSection>
      </div>
    )
  }

  if (node.nodeKind === 'mesh-passed-on') {
    return (
      <div className="space-y-4" data-mesh-inspector="passed-on">
        <SettingsSection title={node.name} description={node.viaName ? t('settings.remote.mesh.viaDevice', { name: node.viaName }) : undefined}>
          <div className={cn(settingsRowClassName, 'space-y-2')}>
            <div className="text-xs font-medium text-foreground">{t('settings.remote.mesh.grants.passedOnTitle')}</div>
            <ul className="space-y-1.5">
              {node.passedOnGrants.map((grant, idx) => (
                <li key={`${grant.capability}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background/70 px-2.5 py-1.5 text-xs">
                  <span className="font-mono text-foreground">{grant.capability}</span>
                  {grant.passedOn && <span className="text-muted-foreground">{grant.passedOn.path}</span>}
                </li>
              ))}
            </ul>
          </div>
        </SettingsSection>
      </div>
    )
  }

  if (node.nodeKind === 'mesh-member' && node.fingerprint) {
    const canHandover = mesh.isOwner === true && Boolean(node.rosterKey)
    const canRemove = canManageRoster && !node.owner
    return (
      <div className="space-y-4" data-mesh-inspector="member">
        <SettingsSection
          title={node.name}
          description={node.fingerprint ? `${node.fingerprint.slice(0, 12)}…` : undefined}
          actions={(
            <div className="flex flex-wrap items-center gap-1.5">
              {node.environment && (
                node.online ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 text-xs"
                    disabled={busy}
                    onClick={() => actions.onDisconnectEnv(node.environment!.connectionId)}
                  >
                    <Unplug className="size-3" />
                    {t('settings.environments.disconnect')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 text-xs"
                    disabled={busy}
                    onClick={() => actions.onConnectEnv(node.environment!.connectionId)}
                  >
                    <Plug className="size-3" />
                    {t('settings.environments.connect')}
                  </Button>
                )
              )}
              {canHandover && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 text-xs"
                  disabled={busy}
                  onClick={() => actions.onRequestHandover(node)}
                >
                  <Crown className="size-3" />
                  {t('settings.remote.mesh.inspector.handoverButton')}
                </Button>
              )}
              {canRemove && (
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-7 gap-1 text-xs"
                  disabled={busy}
                  onClick={() => actions.onRequestRemoveMember(node)}
                >
                  <Trash2 className="size-3" />
                  {t('settings.remote.mesh.inspector.removeButton')}
                </Button>
              )}
            </div>
          )}
        >
          <SettingsRow
            label={t('settings.remote.mesh.inspector.suspendLabel')}
            description={t('settings.remote.mesh.inspector.suspendDescription')}
          >
            <Switch
              checked={node.suspended === true}
              disabled={busy}
              aria-label={t('settings.remote.mesh.inspector.suspendLabel')}
              onCheckedChange={(checked) => actions.onToggleSuspendMember(node.fingerprint!, checked)}
            />
          </SettingsRow>
        </SettingsSection>

        <SettingsSection
          title={(
            <span className="inline-flex items-center gap-1.5">
              <Shield className="size-3.5 text-muted-foreground" />
              {t('settings.remote.mesh.grants.title')}
            </span>
          )}
          description={t('settings.remote.mesh.grants.description', { name: node.name })}
        >
          <div className={settingsRowClassName}>
            <MeshGrantsEditor
              memberName={node.name}
              memberFingerprint={node.fingerprint}
              grants={node.grants}
              passedOnGrants={node.passedOnGrants}
              otherMembers={mesh.roster}
              allGrants={mesh.grants}
              busy={busy}
              onSaveGrants={(grants) => actions.onSaveGrants(node.fingerprint!, grants)}
            />
          </div>
        </SettingsSection>
      </div>
    )
  }

  return (
    <div className="space-y-4" data-mesh-inspector="legacy">
      {(node.nodeKind === 'legacy-phone' || node.nodeKind === 'legacy-controller') && (
        <SettingsSection>
          <div className={cn(settingsRowClassName, 'flex flex-wrap items-center justify-between gap-3')}>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Sparkles className="size-3.5 text-primary" />
                {t('settings.remote.mesh.inspector.legacyUpgradeTitle')}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t('settings.remote.mesh.inspector.legacyUpgradeDescription', { name: node.name })}
              </p>
            </div>
            <Button size="sm" className="h-7 gap-1.5" disabled={busy} onClick={() => actions.onUpgradeLegacy(node)}>
              <Sparkles className="size-3.5" />
              {t('settings.remote.mesh.upgradeNow')}
            </Button>
          </div>
        </SettingsSection>
      )}

      {node.nodeKind === 'legacy-phone' && node.pairedPhone && (
        <SettingsSection title={node.name}>
          <SettingsRow
            label={t('settings.remote.thisDevice.desktop.allow', { name: node.name })}
            description={node.pairedPhone.needsRepair ? t('resources.remote.needsRepairHint') : undefined}
          >
            <Switch
              checked={node.pairedPhone.enabled && props.controlAllowed}
              disabled={!props.controlAllowed || busy}
              onCheckedChange={(enabled) => actions.onSetLegacyPhoneEnabled(node.pairedPhone!.id, enabled)}
            />
          </SettingsRow>
          <SettingsRow label={t('resources.remote.remove')}>
            <Button
              size="sm"
              variant="destructive"
              className="h-7 gap-1 text-xs"
              disabled={busy}
              onClick={() => actions.onRemoveLegacyPhone(node.pairedPhone!.id)}
            >
              <Trash2 className="size-3" />
              {t('resources.remote.remove')}
            </Button>
          </SettingsRow>
        </SettingsSection>
      )}

      {node.nodeKind === 'legacy-controller' && node.controller && (
        <SettingsSection title={node.name}>
          <SettingsRow label={t('settings.remote.thisDevice.desktop.allow', { name: node.name })}>
            <Switch
              checked={node.controller.enabled && props.controlAllowed}
              disabled={!props.controlAllowed || busy}
              onCheckedChange={(enabled) => actions.onSetLegacyControllerEnabled(node.controller!.id, enabled)}
            />
          </SettingsRow>
          <SettingsRow label={t('resources.remote.remove')}>
            <Button
              size="sm"
              variant="destructive"
              className="h-7 gap-1 text-xs"
              disabled={busy}
              onClick={() => actions.onRemoveLegacyController(node.controller!.id)}
            >
              <Trash2 className="size-3" />
              {t('resources.remote.remove')}
            </Button>
          </SettingsRow>
        </SettingsSection>
      )}

      {node.nodeKind === 'legacy-environment' && node.environment && (
        <SettingsSection title={node.name} description={node.channelLabel}>
          <div className={cn(settingsRowClassName, 'flex flex-wrap items-center gap-2')}>
            {node.online ? (
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 text-xs"
                disabled={busy}
                onClick={() => actions.onDisconnectEnv(node.environment!.connectionId)}
              >
                <Unplug className="size-3" />
                {t('settings.environments.disconnect')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 text-xs"
                disabled={busy}
                onClick={() => actions.onConnectEnv(node.environment!.connectionId)}
              >
                <Plug className="size-3" />
                {t('settings.environments.connect')}
              </Button>
            )}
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
            <Button
              size="sm"
              variant="destructive"
              className="ml-auto h-7 gap-1 text-xs"
              disabled={busy}
              onClick={() => actions.onForgetEnv(node.environment!.connectionId, node.name)}
            >
              <Trash2 className="size-3" />
              {t('settings.environments.forget')}
            </Button>
          </div>
        </SettingsSection>
      )}
    </div>
  )
}
