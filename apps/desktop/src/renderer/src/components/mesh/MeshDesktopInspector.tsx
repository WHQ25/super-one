import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Crown,
  Link2,
  LogOut,
  QrCode,
} from 'lucide-react'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { Switch } from '@superone/ui/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import {
  DangerFooter,
  DrawerSection,
  EnvironmentToggleButton,
  LegacyUpgradeCard,
  MemberSharingPanel,
  OFFERABLE_CAPABILITIES,
  RemoveActionButton,
  type MeshNodeInspectorActions,
} from './MeshInspectorShared'
import type { MeshTreeNode } from './mesh-tree-model'

function SelfDesktopView(props: {
  mesh: MeshDevicesSnapshot
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { mesh, busy, actions } = props
  const [offeredOpen, setOfferedOpen] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)

  const inMesh = mesh.inMesh === true
  const disabledSet = new Set(mesh.disabledCapabilities ?? [])
  const activity = mesh.activity ?? []

  const incomingSources = useMemo(() => {
    const passedOnByOrigin = new Map<string, string[]>()
    for (const grant of mesh.grants) {
      if (!grant.passedOn?.originKey) continue
      const key = grant.passedOn.originKey.toLowerCase()
      const list = passedOnByOrigin.get(key) ?? []
      if (!list.includes(grant.capability)) list.push(grant.capability)
      passedOnByOrigin.set(key, list)
    }

    return mesh.roster
      .filter((m) => m.key && m.key !== mesh.selfKey && !m.entry && m.kind !== 'phone')
      .map((m) => {
        const key = m.key!.toLowerCase()
        const offered = m.offeredCapabilities?.length
          ? m.offeredCapabilities
          : (passedOnByOrigin.get(key) ?? (m.kind === 'node' ? ['agent'] : []))
        return {
          key: m.key!,
          name: m.name,
          kind: m.kind,
          online: m.presence === 'online',
          capabilities: offered,
        }
      })
  }, [mesh.roster, mesh.selfKey, mesh.grants])

  return (
    <div className="space-y-4" data-mesh-inspector="self" data-mesh-category="desktop">
      {mesh.frozen && (
        <div className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-foreground">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
          <span>{t('settings.remote.mesh.status.frozenWarning')}</span>
        </div>
      )}

      {mesh.warning && (
        <div className="flex gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <span>{mesh.warning}</span>
        </div>
      )}

      <DrawerSection
        title={t('settings.remote.mesh.inspector.meshHubTitle')}
        description={t('settings.remote.mesh.inspector.meshHubDescription')}
      >
        {!inMesh ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/20 p-3">
            <Button size="sm" className="h-7 text-xs" disabled={busy} onClick={actions.onCreateMesh}>
              {t('settings.remote.mesh.status.createMesh')}
            </Button>
            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={busy} onClick={actions.onOpenJoinMesh}>
              <Link2 className="size-3" />
              {t('settings.remote.mesh.inspector.linkDesktopMesh')}
            </Button>
          </div>
        ) : (
          <div className="space-y-2.5 rounded-lg border border-border/50 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={busy} onClick={actions.onInviteMesh}>
                <QrCode className="size-3.5" />
                {t('settings.remote.mesh.inspector.inviteDevice')}
              </Button>
              <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" disabled={busy} onClick={actions.onOpenJoinMesh}>
                <Link2 className="size-3.5" />
                {t('settings.remote.mesh.inspector.linkDesktopMesh')}
              </Button>
            </div>
            {mesh.meshId && (
              <div className="flex items-center justify-between gap-2 border-t border-border/40 pt-2">
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  {t('settings.remote.mesh.status.meshIdLabel')}: {mesh.meshId.slice(0, 16)}…
                </span>
                <Badge variant="outline" className="shrink-0 text-[10px]">
                  {mesh.isOwner
                    ? t('settings.remote.mesh.ownerBadge')
                    : mesh.isAdmin
                      ? t('settings.remote.mesh.adminBadge')
                      : t('settings.remote.mesh.memberBadge')}
                </Badge>
              </div>
            )}
          </div>
        )}
      </DrawerSection>

      <div className="border-t border-border/50 pt-4">
        <DrawerSection
          title={(
            <span className="inline-flex items-center gap-1.5">
              <ArrowDownLeft className="size-3.5 text-muted-foreground" />
              {t('settings.remote.mesh.inspector.incomingSummaryTitle')}
            </span>
          )}
          description={t('settings.remote.mesh.inspector.incomingSummaryDescription')}
        >
          {incomingSources.length === 0 ? (
            <p className="rounded-lg border border-border/40 bg-muted/15 px-3 py-2.5 text-xs text-muted-foreground">
              {t('settings.remote.mesh.inspector.incomingSummaryEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20" data-mesh-incoming-summary="">
              {incomingSources.map((source) => (
                <li key={source.key} className="space-y-1.5 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-foreground">{source.name}</span>
                    <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[10px]">
                      {source.kind === 'node'
                        ? t('settings.remote.mesh.grants.originNode')
                        : t('settings.remote.mesh.grants.originDesktop')}
                    </Badge>
                  </div>
                  {source.capabilities.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {source.capabilities.map((cap) => (
                        <Badge key={cap} variant="secondary" className="h-4 px-1.5 text-[10px]">
                          {t(`settings.remote.mesh.grants.capabilityNames.${cap}`, { defaultValue: cap })}
                        </Badge>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DrawerSection>
      </div>

      <div className="border-t border-border/50 pt-4">
        <DrawerSection
          title={t('settings.remote.mesh.inspector.offeredTitle')}
          description={t('settings.remote.mesh.inspector.offeredDescription')}
          action={(
            <Button
              size="sm"
              variant="ghost"
              className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground"
              onClick={() => setOfferedOpen((prev) => !prev)}
            >
              {offeredOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              {OFFERABLE_CAPABILITIES.length - disabledSet.size}/{OFFERABLE_CAPABILITIES.length}
            </Button>
          )}
        >
          {offeredOpen && (
            <div className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20">
              {OFFERABLE_CAPABILITIES.map((capId) => {
                const enabled = !disabledSet.has(capId)
                const label = t(`settings.remote.mesh.grants.capabilityNames.${capId}`)
                return (
                  <div key={capId} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="truncate text-xs font-medium text-foreground">{label}</span>
                    <Switch
                      checked={enabled}
                      disabled={busy}
                      aria-label={label}
                      onCheckedChange={(checked) => actions.onToggleOfferedCapability(capId, checked)}
                    />
                  </div>
                )
              })}
            </div>
          )}
        </DrawerSection>
      </div>

      <div className="border-t border-border/50 pt-4">
        <DrawerSection
          title={(
            <span className="inline-flex items-center gap-1.5">
              <Activity className="size-3.5 text-muted-foreground" />
              {t('settings.remote.mesh.inspector.activityTitle')}
            </span>
          )}
          action={activity.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground"
              onClick={() => setActivityOpen((prev) => !prev)}
            >
              {activityOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              {activity.length}
            </Button>
          ) : null}
        >
          {activity.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('settings.remote.mesh.inspector.activityEmpty')}</p>
          ) : activityOpen ? (
            <ul className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20">
              {activity.map((entry, idx) => (
                <li key={entry.id ?? `${entry.directCaller}-${idx}`} className="px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {t('settings.remote.mesh.inspector.activityDirect')}: {entry.directCaller}
                    </span>
                    {entry.capability && (
                      <Badge variant="secondary" className="h-4 text-[10px]">
                        {t(`settings.remote.mesh.grants.capabilityNames.${entry.capability}`, { defaultValue: entry.capability })}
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
            <p className="text-xs text-muted-foreground">
              {activity[0]!.directCaller}
              {activity[0]!.capability
                ? ` · ${t(`settings.remote.mesh.grants.capabilityNames.${activity[0]!.capability}`, { defaultValue: activity[0]!.capability })}`
                : ''}
            </p>
          )}
        </DrawerSection>
      </div>

      {inMesh && (
        <DangerFooter>
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={busy}
              onClick={actions.onRequestLeaveMesh}
            >
              <LogOut className="size-3" />
              {t('settings.remote.mesh.status.leaveMesh')}
            </Button>
          </div>
        </DangerFooter>
      )}
    </div>
  )
}

export function MeshDesktopInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  controlAllowed: boolean
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { node, mesh, busy, actions } = props
  const [peerTab, setPeerTab] = useState<'sharing' | 'controlled'>('sharing')

  if (node.nodeKind === 'self') {
    return <SelfDesktopView mesh={mesh} busy={busy} actions={actions} />
  }

  if (node.nodeKind === 'mesh-member' && node.fingerprint) {
    const canManageRoster = mesh.isOwner === true || mesh.isAdmin === true
    const canHandover = mesh.isOwner === true && Boolean(node.rosterKey)
    const canRemove = canManageRoster && !node.owner
    const offered = node.member?.offeredCapabilities ?? []
    const harnesses = node.environment?.capabilities?.harnessIds ?? []

    return (
      <div className="space-y-4" data-mesh-inspector="member" data-mesh-category="desktop">
        <Tabs value={peerTab} onValueChange={(v) => setPeerTab(v as 'sharing' | 'controlled')}>
          <TabsList className="grid h-auto w-full grid-cols-2 p-1">
            <TabsTrigger value="sharing" className="gap-1.5 py-2 text-xs">
              <ArrowUpRight className="size-3.5" />
              {t('settings.remote.mesh.inspector.tabSharing')}
            </TabsTrigger>
            <TabsTrigger value="controlled" className="gap-1.5 py-2 text-xs">
              <ArrowDownLeft className="size-3.5" />
              {t('settings.remote.mesh.inspector.tabControlled')}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="sharing" className="mt-3">
            <MemberSharingPanel node={node} mesh={mesh} busy={busy} actions={actions} />
          </TabsContent>

          <TabsContent value="controlled" className="mt-3">
            <div className="space-y-2.5 rounded-lg border border-border/50 bg-muted/20 p-3">
              {node.environment && (
                <div className="flex flex-wrap items-center gap-2">
                  <EnvironmentToggleButton
                    online={node.online}
                    connectionId={node.environment.connectionId}
                    busy={busy}
                    onConnect={actions.onConnectEnv}
                    onDisconnect={actions.onDisconnectEnv}
                  />
                </div>
              )}
              {(offered.length > 0 || harnesses.length > 0) ? (
                <div className="flex flex-wrap gap-1.5">
                  {offered.map((cap) => (
                    <Badge key={cap} variant="secondary" className="h-5 px-2 text-[10px]">
                      {t(`settings.remote.mesh.grants.capabilityNames.${cap}`, { defaultValue: cap })}
                    </Badge>
                  ))}
                  {harnesses.map((h) => (
                    <Badge key={h} variant="outline" className="h-5 px-2 font-mono text-[10px]">
                      {h}
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t('settings.remote.mesh.inspector.incomingSummaryEmpty')}
                </p>
              )}
            </div>
          </TabsContent>
        </Tabs>

        {(canHandover || canRemove) && (
          <DangerFooter>
            <div className="flex flex-wrap items-center gap-1.5">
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
                <div className="ml-auto">
                  <RemoveActionButton
                    label={t('settings.remote.mesh.inspector.removeButton')}
                    busy={busy}
                    onClick={() => actions.onRequestRemoveMember(node)}
                  />
                </div>
              )}
            </div>
          </DangerFooter>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4" data-mesh-inspector="legacy" data-mesh-category="desktop">
      {node.nodeKind === 'legacy-controller' && node.controller && (
        <>
          <LegacyUpgradeCard
            name={node.name}
            busy={busy}
            onUpgrade={() => actions.onUpgradeLegacy(node)}
          />
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5">
            <div className="text-xs font-medium text-foreground">
              {t('settings.remote.thisDevice.desktop.allow', { name: node.name })}
            </div>
            <Switch
              checked={node.controller.enabled && props.controlAllowed}
              disabled={!props.controlAllowed || busy}
              onCheckedChange={(enabled) => actions.onSetLegacyControllerEnabled(node.controller!.id, enabled)}
            />
          </div>
          <DangerFooter>
            <div className="flex justify-end">
              <RemoveActionButton
                label={t('resources.remote.remove')}
                busy={busy}
                onClick={() => actions.onRemoveLegacyController(node.controller!.id)}
              />
            </div>
          </DangerFooter>
        </>
      )}

      {node.nodeKind === 'legacy-environment' && node.environment && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <EnvironmentToggleButton
              online={node.online}
              connectionId={node.environment.connectionId}
              busy={busy}
              onConnect={actions.onConnectEnv}
              onDisconnect={actions.onDisconnectEnv}
            />
          </div>
          <DangerFooter>
            <div className="flex justify-end">
              <RemoveActionButton
                label={t('settings.environments.forget')}
                busy={busy}
                onClick={() => actions.onForgetEnv(node.environment!.connectionId, node.name)}
              />
            </div>
          </DangerFooter>
        </>
      )}
    </div>
  )
}
