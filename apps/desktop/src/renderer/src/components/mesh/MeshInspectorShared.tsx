import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Plug, Sparkles, Trash2, Unplug } from 'lucide-react'
import { CAPABILITY_IDS, type CapabilityId } from '@superone/shared/environment/capability-catalog'
import type { MeshDevicesSnapshot, MeshGrantRow } from '@superone/shared/mesh/devices-view'
import { Button } from '@superone/ui/components/ui/button'
import { Switch } from '@superone/ui/components/ui/switch'
import { MeshGrantsEditor, type GrantDraftItem } from './MeshGrantsEditor'
import type { MeshTreeNode } from './mesh-tree-model'

export const OFFERABLE_CAPABILITIES: readonly CapabilityId[] = CAPABILITY_IDS.filter((id) => id !== 'access')

export interface MeshNodeInspectorActions {
  onCreateMesh: () => void
  onInviteMesh: () => void
  onOpenJoinMesh: () => void
  onRequestLeaveMesh: () => void
  onToggleOfferedCapability: (capability: string, enabled: boolean) => void
  onSaveGrants: (memberFingerprint: string, grants: GrantDraftItem[], originMember?: string) => void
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

export function DrawerSection(props: {
  title: ReactNode
  description?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-xs font-semibold text-foreground">{props.title}</h4>
          {props.description && (
            <p className="mt-0.5 text-[11px] text-muted-foreground">{props.description}</p>
          )}
        </div>
        {props.action}
      </div>
      {props.children}
    </section>
  )
}

export function LegacyUpgradeCard(props: {
  name: string
  busy: boolean
  onUpgrade: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Sparkles className="size-3.5 text-primary" />
          {t('settings.remote.mesh.inspector.legacyUpgradeTitle')}
        </p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {t('settings.remote.mesh.inspector.legacyUpgradeDescription', { name: props.name })}
        </p>
      </div>
      <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={props.busy} onClick={props.onUpgrade}>
        <Sparkles className="size-3.5" />
        {t('settings.remote.mesh.upgradeNow')}
      </Button>
    </div>
  )
}

export function EnvironmentToggleButton(props: {
  online: boolean
  connectionId: string
  busy: boolean
  onConnect: (connectionId: string) => void
  onDisconnect: (connectionId: string) => void
}) {
  const { t } = useTranslation()
  return props.online ? (
    <Button
      size="sm"
      variant="outline"
      className="h-7 gap-1 text-xs"
      disabled={props.busy}
      onClick={() => props.onDisconnect(props.connectionId)}
    >
      <Unplug className="size-3" />
      {t('settings.environments.disconnect')}
    </Button>
  ) : (
    <Button
      size="sm"
      variant="outline"
      className="h-7 gap-1 text-xs"
      disabled={props.busy}
      onClick={() => props.onConnect(props.connectionId)}
    >
      <Plug className="size-3" />
      {t('settings.environments.connect')}
    </Button>
  )
}

export function SuspendMemberRow(props: {
  suspended: boolean
  busy: boolean
  onToggle: (suspended: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5">
      <div className="min-w-0">
        <div className="text-xs font-medium text-foreground">
          {t('settings.remote.mesh.inspector.suspendLabel')}
        </div>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {t('settings.remote.mesh.inspector.suspendDescription')}
        </p>
      </div>
      <Switch
        checked={props.suspended}
        disabled={props.busy}
        aria-label={t('settings.remote.mesh.inspector.suspendLabel')}
        onCheckedChange={props.onToggle}
      />
    </div>
  )
}

export function PassedOnGrantsList(props: { grants: MeshGrantRow[] }) {
  const { t } = useTranslation()
  if (props.grants.length === 0) return null
  return (
    <DrawerSection title={t('settings.remote.mesh.grants.passedOnTitle')}>
      <ul className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20">
        {props.grants.map((grant, idx) => (
          <li key={`${grant.capability}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
            <span className="font-medium text-foreground">
              {t(`settings.remote.mesh.grants.capabilityNames.${grant.capability}`, { defaultValue: grant.capability })}
            </span>
            {grant.passedOn && <span className="text-[11px] text-muted-foreground">{grant.passedOn.path}</span>}
          </li>
        ))}
      </ul>
    </DrawerSection>
  )
}

export function DangerFooter(props: { children: ReactNode }) {
  return (
    <div className="space-y-2.5 border-t border-border/50 pt-4">
      {props.children}
    </div>
  )
}

export function RemoveActionButton(props: {
  label: string
  busy: boolean
  onClick: () => void
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-7 gap-1 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
      disabled={props.busy}
      onClick={props.onClick}
    >
      <Trash2 className="size-3" />
      {props.label}
    </Button>
  )
}

export function MemberSharingPanel(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { node, mesh, busy, actions } = props
  if (!node.fingerprint) return null
  return (
    <div className="space-y-3" data-mesh-sharing-panel="">
      <SuspendMemberRow
        suspended={node.suspended === true}
        busy={busy}
        onToggle={(checked) => actions.onToggleSuspendMember(node.fingerprint!, checked)}
      />
      <MeshGrantsEditor
        memberName={node.name}
        memberFingerprint={node.fingerprint}
        grants={node.grants}
        passedOnGrants={node.passedOnGrants}
        otherMembers={mesh.roster}
        allGrants={mesh.grants}
        busy={busy}
        onSaveGrants={(grants, originMember) => actions.onSaveGrants(node.fingerprint!, grants, originMember)}
      />
    </div>
  )
}

export function grantsForMember(mesh: MeshDevicesSnapshot, fingerprint: string): {
  grants: MeshGrantRow[]
  passedOnGrants: MeshGrantRow[]
} {
  const key = fingerprint.toLowerCase()
  const grants: MeshGrantRow[] = []
  const passedOnGrants: MeshGrantRow[] = []
  for (const row of mesh.grants) {
    if ((row.memberFingerprint ?? '').toLowerCase() !== key) continue
    if (row.passedOn) passedOnGrants.push(row)
    else grants.push(row)
  }
  return { grants, passedOnGrants }
}
