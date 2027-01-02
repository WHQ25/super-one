import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Link2, Loader2, Plug, RefreshCw, Unplug, type LucideIcon } from 'lucide-react'
import type { EnvironmentListItem } from '@superone/shared/environment'
import { CAPABILITY_IDS, type CapabilityId } from '@superone/shared/environment/capability-catalog'
import type { MeshDevicesSnapshot, MeshGrantRow, MeshRemoteGrants } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { Switch } from '@superone/ui/components/ui/switch'
import { MeshGrantsEditor, type GrantDraftItem } from './MeshGrantsEditor'
import type { MeshAddAction } from './MeshAddDeviceMenu'
import type { MeshTreeNode } from './mesh-tree-model'

export const OFFERABLE_CAPABILITIES: readonly CapabilityId[] = CAPABILITY_IDS.filter((id) => id !== 'access')

export interface MeshNodeInspectorActions {
  onCreateMesh: () => void
  onAddDevice: (action: MeshAddAction) => void
  onOpenJoinMesh: () => void
  onRequestLeaveMesh: () => void
  onToggleOfferedCapability: (capability: string, enabled: boolean) => void
  onSaveGrants: (memberFingerprint: string, grants: GrantDraftItem[], originMember?: string) => void
  /** What a connected member grants this desktop, read and written on that member; absent hides the editor. */
  onLoadRemoteGrants?: (memberFingerprint: string) => Promise<MeshRemoteGrants>
  onSaveRemoteGrants?: (memberFingerprint: string, grants: GrantDraftItem[]) => Promise<MeshRemoteGrants>
  onSetMemberBlocks: (memberFingerprint: string, blocked: string[]) => void
  onSetMemberAdmin: (memberFingerprint: string, admin: boolean) => void
  onToggleSuspendMember: (memberFingerprint: string, suspended: boolean) => void
  onRequestRemoveMember: (node: MeshTreeNode) => void
  /** Personal mesh: roles, and taking a device out after the drawer asked. */
  onSetWorker: (worker: boolean) => void
  onSetMemberController: (memberFingerprint: string, controller: boolean) => void
  onRemovePersonalMember: (memberFingerprint: string) => void
  onLeavePersonal: () => void
  onRequestHandover: (node: MeshTreeNode) => void
  onSetLegacyPhoneEnabled: (id: string, enabled: boolean) => void
  onRemoveLegacyPhone: (id: string) => void
  onSetLegacyControllerEnabled: (id: string, enabled: boolean) => void
  onRemoveLegacyController: (id: string) => void
  onConnectEnv: (connectionId: string) => void
  onDisconnectEnv: (connectionId: string) => void
  onRetryEnv: (connectionId: string) => void
  onUpgradeEnv: (connectionId: string) => void
  onJoinSshEnv: (connectionId: string) => void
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

/**
 * What this desktop can use on the device: one action for the connection's
 * current state, then what the device offers. Rarer actions live in the menu.
 */
export function ControlledPanel(props: {
  node: MeshTreeNode
  busy: boolean
  actions: MeshNodeInspectorActions
  canJoinMesh?: boolean
}) {
  const { t } = useTranslation()
  const { node, busy, actions, canJoinMesh } = props
  const env = node.environment
  const offered = node.member?.offeredCapabilities ?? []
  const harnesses = env?.capabilities?.harnessIds ?? []
  const primary = env ? connectionAction(env.state, env.connectionId, actions, t) : null

  return (
    <div className="space-y-3" data-mesh-controlled-panel="">
      {canJoinMesh && env && (
        <Button
          size="sm"
          className="h-8 w-full gap-1.5 text-xs"
          disabled={busy}
          onClick={() => actions.onJoinSshEnv(env.connectionId)}
        >
          <Link2 className="size-3.5" />
          {t('settings.remote.mesh.inspector.joinMesh')}
        </Button>
      )}
      {primary && (
        <Button
          size="sm"
          variant={primary.emphasis ? 'default' : 'outline'}
          className="h-8 w-full gap-1.5 text-xs"
          disabled={busy || primary.pending}
          onClick={primary.run}
        >
          <primary.icon className={primary.pending ? 'size-3.5 animate-spin' : 'size-3.5'} />
          {primary.label}
        </Button>
      )}
      <div className="space-y-1.5">
        <div className="text-[11px] text-muted-foreground">{t('settings.remote.mesh.inspector.offersToMe')}</div>
        {offered.length > 0 || harnesses.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {offered.map((cap) => (
              <Badge key={cap} variant="secondary" className="h-5 px-2 text-[10px]">
                {t(`settings.remote.mesh.grants.capabilityNames.${cap}`, { defaultValue: cap })}
              </Badge>
            ))}
            {harnesses.map((h) => (
              <Badge key={h} variant="outline" className="h-5 px-2 font-mono text-[10px]">{h}</Badge>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('settings.remote.mesh.inspector.offersToMeEmpty')}</p>
        )}
      </div>
      <MachineSummary machine={env?.machine} />
    </div>
  )
}

export interface ControlSwitch {
  checked: boolean
  /** What the switch covers, for its hint. */
  covers: 'paired' | 'all'
  onChange: (allowed: boolean) => void
}

function SwitchRow(props: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5 text-xs">
      <span className="min-w-0">
        <span className="block font-medium text-foreground">{props.label}</span>
        {props.hint && <span className="mt-0.5 block text-[11px] text-muted-foreground">{props.hint}</span>}
      </span>
      <Switch checked={props.checked} disabled={props.disabled} aria-label={props.label} onCheckedChange={props.onChange} />
    </label>
  )
}

/** The switch that stops every paired device, and every member of a managed mesh, from controlling this one. */
export function AllowControlRow({ checked, covers, onChange }: ControlSwitch) {
  const { t } = useTranslation()
  return (
    <SwitchRow
      label={t('resources.remote.enableLabel')}
      hint={t(`settings.remote.mesh.allowControlHint.${covers}`)}
      checked={checked}
      onChange={onChange}
    />
  )
}

/** Whether a device paired outside the meshes controls this one: the switch over all of them, then its own. */
export function PairedDeviceControl(props: {
  name: string
  enabled: boolean
  hint?: string
  controlSwitch: ControlSwitch
  busy: boolean
  onChange: (enabled: boolean) => void
}) {
  const { t } = useTranslation()
  const allowed = props.controlSwitch.checked
  return (
    <div className="space-y-2">
      <AllowControlRow {...props.controlSwitch} />
      <SwitchRow
        label={t('settings.remote.thisDevice.desktop.allow', { name: props.name })}
        {...(props.hint ? { hint: props.hint } : {})}
        checked={props.enabled && allowed}
        disabled={!allowed || props.busy}
        onChange={props.onChange}
      />
    </div>
  )
}

function MachineSummary({ machine }: { machine: EnvironmentListItem['machine'] }) {
  if (!machine) return null
  return (
    <p className="text-[11px] text-muted-foreground">
      {machine.os} · {machine.cpuCores}c · {Math.round(machine.memoryBytes / (1024 ** 3))} GB
      {machine.gpus?.length ? ` · ${machine.gpus.join(', ')}` : ''}
    </p>
  )
}

function connectionAction(
  state: EnvironmentListItem['state'],
  connectionId: string,
  actions: MeshNodeInspectorActions,
  t: TFunction,
): { label: string; icon: LucideIcon; emphasis: boolean; pending: boolean; run: () => void } {
  if (state === 'connected') {
    return { label: t('settings.environments.disconnect'), icon: Unplug, emphasis: false, pending: false, run: () => actions.onDisconnectEnv(connectionId) }
  }
  if (state === 'connecting' || state === 'synchronizing') {
    return { label: t(`settings.environments.state.${state}`), icon: Loader2, emphasis: false, pending: true, run: () => {} }
  }
  if (state === 'backoff' || state === 'blocked') {
    return { label: t('settings.environments.retryNow'), icon: RefreshCw, emphasis: true, pending: false, run: () => actions.onRetryEnv(connectionId) }
  }
  return { label: t('settings.environments.connect'), icon: Plug, emphasis: true, pending: false, run: () => actions.onConnectEnv(connectionId) }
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
            {grant.passedOn && (
              <span className="text-right text-[11px] text-muted-foreground">
                {grant.passedOn.path}
                {grant.passedOn.held === false && (
                  <span className="block text-warning">{t('settings.remote.mesh.grants.stepNotCovered')}</span>
                )}
              </span>
            )}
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

export function MemberSharingPanel(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  localHarnessIds?: readonly string[]
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { node, mesh, busy, actions } = props
  if (!node.fingerprint) return null
  const fingerprint = node.fingerprint
  const member = mesh.roster.find((row) => row.key?.toLowerCase() === fingerprint.toLowerCase())
  const adminRole = member?.owner === true || member?.admin === true
  const blocked = mesh.memberBlocks?.[fingerprint.toLowerCase()]
  // A block limits what this device gives a member itself: a grant, a step it passes on, or the access an owner
  // or admin holds by role. A member it gives nothing is reached only through others, each of which decides
  // for the member it gave to, so no block is offered for it. One set earlier can still be lifted.
  const blockable = node.grants.length > 0 || node.passedOnGrants.length > 0 || adminRole || (blocked?.length ?? 0) > 0
  return (
    <div data-mesh-sharing-panel="">
      <MeshGrantsEditor
        key={fingerprint}
        memberName={node.name}
        memberFingerprint={fingerprint}
        grants={node.grants}
        passedOnGrants={node.passedOnGrants}
        otherMembers={mesh.roster}
        allGrants={mesh.grants}
        held={mesh.held ?? []}
        harnessIds={props.localHarnessIds}
        busy={busy}
        onSaveGrants={(grants, originMember) => actions.onSaveGrants(fingerprint, grants, originMember)}
        adminRole={adminRole}
        deviceDisabled={mesh.disabledCapabilities}
        blocked={blocked}
        {...(blockable ? { onSetBlocked: (next: string[]) => actions.onSetMemberBlocks(fingerprint, next) } : {})}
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
