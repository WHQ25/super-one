import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertTriangle, Download, LayoutGrid, Orbit, Plus, RefreshCw } from 'lucide-react'
import type { EnvironmentListItem } from '@superone/shared/environment'
import type { NodeHostController, PairedDevice } from '@superone/shared/agent-types'
import type { MeshDevicesSnapshot, MeshJoinInput, MeshLeaveMode, MeshLeavePreview, MeshRoles } from '@superone/shared/mesh/devices-view'
import { Button } from '@superone/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { useAppStore } from '@/stores/app'
import { useRemoteStatus } from '@/hooks/useRemoteStatus'
import { invalidateEnvironmentList, loadEnvironmentItems, subscribeEnvironmentList } from '@/lib/environment-list'
import { MobileAppDownloadSection } from '../settings/MobileAppDownloadSection'
import { AddEnvironmentDialog } from '../settings/environments/AddEnvironmentDialog'
import { MeshAddDeviceMenu, meshCanAdmit, type MeshAddAction } from './MeshAddDeviceMenu'
import { MeshDeviceGridView } from './MeshDeviceGridView'
import {
  MeshAdmitDialog,
  MeshConfirmDialog,
  MeshJoinDialog,
  MeshLeaveDialog,
  type MeshAdmitDialogState,
  type MeshAdmitKind,
} from './MeshAdmissionDialogs'
import type { GrantDraftItem } from './MeshGrantsEditor'
import { MeshCreateDialog } from './MeshCreateDialog'
import { MeshNodeDrawer } from './MeshNodeDrawer'
import { MeshRadialGraph } from './MeshRadialGraph'
import { MeshRoleOptions } from './MeshRoleOptions'
import { MeshSelector } from './MeshSelector'
import { buildReachableDeviceTree, type MeshTreeNode } from './mesh-tree-model'

/** A computer added over SSH may be open to the internet, so the others only use it. */
const SSH_ROLES: MeshRoles = { controller: false, worker: true }

const EMPTY_MESH: MeshDevicesSnapshot = { inMesh: false, roster: [], grants: [], dictation: [] }

type ConfirmAction =
  | { type: 'remove'; node: MeshTreeNode }
  | { type: 'handover'; node: MeshTreeNode }
  | { type: 'forget-profile'; meshId: string }
  | null

export function UnifiedMeshRemotePage() {
  const { t } = useTranslation()
  const config = useAppStore((s) => s.remoteConfig)
  const setRemoteConfig = useAppStore((s) => s.setRemoteConfig)
  const remoteStatus = useRemoteStatus()
  const platform = typeof window !== 'undefined' ? window.app.platform : 'unknown'

  const [mesh, setMesh] = useState<MeshDevicesSnapshot>(EMPTY_MESH)
  const [pairedDevices, setPairedDevices] = useState<PairedDevice[]>([])
  const [controllers, setControllers] = useState<NodeHostController[]>([])
  const [environments, setEnvironments] = useState<EnvironmentListItem[]>([])
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState(false)

  const [admitState, setAdmitState] = useState<MeshAdmitDialogState>({ step: 'idle' })
  const [admitKind, setAdmitKind] = useState<MeshAdmitKind>('phone')
  const [admitController, setAdmitController] = useState(true)
  const [sshRoles, setSshRoles] = useState(SSH_ROLES)
  const [joinOpen, setJoinOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [mobileAppOpen, setMobileAppOpen] = useState(false)
  const [viewModeOverride, setViewModeOverride] = useState<'graph' | 'grid' | null>(null)
  const [addSshOpen, setAddSshOpen] = useState(false)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null)

  const refreshAll = useCallback(async (freshEnv = false) => {
    if (freshEnv) invalidateEnvironmentList()
    const [nextMesh, nextPhones, nextControllers, nextEnvs] = await Promise.all([
      window.app.getMeshDevicesView().catch(() => EMPTY_MESH),
      window.app.listPairedDevices().catch(() => [] as PairedDevice[]),
      window.app.listNodeHostControllers().catch(() => [] as NodeHostController[]),
      loadEnvironmentItems().catch(() => [] as EnvironmentListItem[]),
    ])
    setMesh(nextMesh)
    setPairedDevices(nextPhones)
    setControllers(nextControllers)
    setEnvironments(nextEnvs)
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- refreshAll sets state only after awaiting its reads
    void refreshAll()
    const unsubEnv = subscribeEnvironmentList(() => void refreshAll())
    const unsubHost = window.app.onNodeHostChanged(() => void refreshAll())
    const unsubDevice = window.app.onDeviceStatusChanged(() => void refreshAll())
    const unsubAdmit = window.app.onMeshAdmitEvent?.((event) => {
      if (event.type === 'admitted') {
        setAdmitState({ step: 'idle' })
        toast.success(t('settings.remote.mesh.admit.admittedSuccess'))
        void refreshAll(true)
      } else {
        setAdmitState({
          step: 'failed',
          message: event.reason === 'expired'
            ? t('settings.remote.mesh.admit.expired')
            : event.reason === 'rejected'
              ? t('settings.remote.mesh.admit.rejected')
              : t('settings.remote.mesh.admit.failed', { message: event.message ?? '' }),
        })
      }
    })
    return () => {
      unsubEnv()
      unsubHost()
      unsubDevice()
      unsubAdmit?.()
    }
  }, [refreshAll, t])

  const personal = mesh.meshType === 'personal'
  const allowControl = useCallback((enabled: boolean) => {
    if (config && config.enabled !== enabled) setRemoteConfig({ ...config, enabled })
  }, [config, setRemoteConfig])
  const tree = useMemo(
    () => buildReachableDeviceTree({
      hostname: remoteStatus.hostname,
      platform,
      mesh,
      pairedDevices,
      controllers,
      environments,
    }),
    [remoteStatus.hostname, platform, mesh, pairedDevices, controllers, environments],
  )

  const selectedNode = selectedNodeId ? (tree.allNodes.get(selectedNodeId) ?? null) : null
  const localHarnessIds = environments.find((item) => item.kind === 'local')?.capabilities?.harnessIds
  const viewMode = viewModeOverride ?? 'graph'

  // A selection whose node left the tree is dropped while rendering.
  if (selectedNodeId && !tree.allNodes.has(selectedNodeId)) {
    setSelectedNodeId(null)
  }

  const runMeshAction = useCallback(async (action: () => Promise<MeshDevicesSnapshot>) => {
    setBusy(true)
    try {
      const next = await action()
      setMesh(next)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      toast.error(/\bnot_held\b/.test(message) ? t('settings.remote.mesh.grants.notHeldError') : message)
    } finally {
      setBusy(false)
    }
  }, [t])

  /** Show another mesh; the node shown in the drawer belongs to the one before. */
  const showMesh = async (action: () => Promise<MeshDevicesSnapshot>) => {
    setSelectedNodeId(null)
    await runMeshAction(action)
  }

  const createMesh = async (name: string) => {
    setMesh(await window.app.createMesh(name))
    setSelectedNodeId(null)
  }

  const refreshDevices = async (memberKey?: string) => {
    if (refreshing || busy) return
    setRefreshing(true)
    try {
      const results = await window.app.refreshMeshDevices(memberKey)
      await refreshAll(true)
      const description = results.map(({ key, name, status }) => (
        <div key={key} className="break-words">{name} · {t(`settings.remote.mesh.status.${status}`)}</div>
      ))
      const notify = results.some(({ status }) => ['noRoute', 'failed', 'refused'].includes(status)) ? toast.warning : toast.info
      notify(t('settings.remote.mesh.status.checked', { time: new Date().toLocaleTimeString() }), {
        description: results.length ? <div className="max-h-48 overflow-y-auto">{description}</div> : t('settings.remote.mesh.status.empty'),
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setRefreshing(false)
    }
  }

  const inMesh = mesh.inMesh === true
  const openAdmitDialog = useCallback(async (kind: MeshAdmitKind) => {
    setAdmitKind(kind)
    setAdmitController(true)
    setAdmitState({ step: 'starting' })
    try {
      const session = await window.app.startMeshAdmit(kind)
      setAdmitState({ step: 'ready', session })
      // Adding the first device created the mesh.
      if (!inMesh) await refreshAll()
    } catch (err) {
      setAdmitState({
        step: 'failed',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }, [inMesh, refreshAll])

  const onAddDevice = useCallback((action: MeshAddAction) => {
    if (action === 'ssh-host') {
      setSshRoles(SSH_ROLES)
      setAddSshOpen(true)
    }
    else if (action === 'join') setJoinOpen(true)
    else void openAdmitDialog(action)
  }, [openAdmitDialog])

  const joinSshNode = useCallback(async (connectionId: string) => {
    setMesh(await (personal ? window.app.joinSshNodeToMesh(connectionId, sshRoles) : window.app.joinSshNodeToMesh(connectionId)))
  }, [personal, sshRoles])

  const closeAdmitDialog = useCallback(() => {
    void window.app.cancelMeshAdmit?.()
    setAdmitState({ step: 'idle' })
  }, [])

  const handleJoinSubmit = useCallback(async (input: MeshJoinInput) => {
    setBusy(true)
    try {
      const next = await window.app.joinMesh(input)
      setMesh(next)
      setSelectedNodeId(null)
      toast.success(t('settings.remote.mesh.join.joinedSuccess'))
      if (next.notMoved?.length) toast.warning(t('settings.remote.mesh.join.notMoved', { names: next.notMoved.join(', ') }))
      await refreshAll(true)
    } finally {
      setBusy(false)
    }
  }, [refreshAll, t])

  const runConfirmed = async () => {
    if (!confirmAction) return
    const action = confirmAction
    setConfirmAction(null)
    if (action.type === 'remove' && action.node.fingerprint) {
      await runMeshAction(() => window.app.removeMeshMember(action.node.fingerprint!))
      setSelectedNodeId(null)
    } else if (action.type === 'handover' && action.node.fingerprint) {
      await runMeshAction(() => window.app.handoverMesh(action.node.fingerprint!))
    } else if (action.type === 'forget-profile') {
      await runMeshAction(() => window.app.forgetMeshProfile(action.meshId))
    }
  }

  const confirmCopy = (() => {
    switch (confirmAction?.type) {
      case 'handover':
        return {
          title: t('settings.remote.mesh.inspector.handoverTitle'),
          description: t('settings.remote.mesh.inspector.handoverDescription', { name: confirmAction.node.name }),
          confirm: t('settings.remote.mesh.inspector.handoverConfirm'),
        }
      case 'forget-profile':
        return {
          title: t('settings.remote.mesh.profiles.forgetTitle'),
          description: t('settings.remote.mesh.profiles.forgetDescription'),
          confirm: t('settings.remote.mesh.profiles.forget'),
        }
      default:
        return {
          title: t('settings.remote.mesh.inspector.removeConfirmTitle', { name: confirmAction?.node.name ?? '' }),
          description: t('settings.remote.mesh.inspector.removeConfirmDescription'),
          confirm: t('settings.remote.mesh.inspector.removeButton'),
        }
    }
  })()

  const canAdmit = meshCanAdmit(mesh)
  // Members this desktop can carry into another mesh: it manages them and reaches them now (§5.2).
  const carryable = useMemo(() => {
    if (personal || mesh.inMesh !== true || (mesh.isOwner !== true && mesh.isAdmin !== true)) return []
    const connected = new Set(environments.filter((env) => env.state === 'connected').map((env) => env.environmentId))
    return mesh.roster
      .filter((member) => member.key && !member.entry && member.kind !== 'phone' && connected.has(member.id))
      .map((member) => ({ key: member.key!, name: member.name }))
  }, [mesh, environments, personal])

  // undefined: closed; null: loading.
  const [leavePreview, setLeavePreview] = useState<MeshLeavePreview | null | undefined>(undefined)
  const openLeaveDialog = async () => {
    setLeavePreview(null)
    try {
      setLeavePreview(await window.app.previewMeshLeave())
    } catch {
      setLeavePreview({ unreachable: [], brought: [], returnsTo: null })
    }
  }
  const confirmLeave = async (mode: MeshLeaveMode) => {
    setLeavePreview(undefined)
    let notMoved: string[] = []
    await runMeshAction(async () => {
      const next = await window.app.leaveMesh(mode)
      notMoved = next.notMoved ?? []
      return next
    })
    if (notMoved.length) toast.warning(t('settings.remote.mesh.leave.notMoved', { names: notMoved.join(', ') }))
    setSelectedNodeId(null)
  }

  return (
    <div className="relative flex h-full min-h-[620px] w-full flex-col overflow-hidden bg-background">
      <header className="pointer-events-none absolute top-3 right-4 left-4 z-20 flex flex-wrap items-center justify-between gap-2">
        <MeshSelector
          mesh={mesh}
          deviceCount={tree.totalReachableCount}
          busy={busy}
          onSelect={(meshId) => void showMesh(() => window.app.selectMesh(meshId))}
          onCreate={() => setCreateOpen(true)}
          onJoin={() => setJoinOpen(true)}
          onReturn={(meshId) => void showMesh(() => window.app.switchMeshProfile(meshId))}
          onForget={({ meshId }) => setConfirmAction({ type: 'forget-profile', meshId })}
        />

        <div className="pointer-events-auto flex items-center gap-2">
          {mesh.inMesh && (
            <Button
              variant="outline"
              size="icon"
              className="size-8 shrink-0"
              disabled={busy || refreshing}
              aria-busy={refreshing}
              aria-label={t(refreshing ? 'settings.remote.mesh.status.refreshing' : 'settings.remote.mesh.status.refreshDevices')}
              title={t('settings.remote.mesh.status.refreshDevices')}
              onClick={() => void refreshDevices()}
            >
              <RefreshCw className={refreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />
            </Button>
          )}
          <div className="flex items-center rounded-lg border border-border/75 bg-background/88 p-0.5 shadow-xs backdrop-blur-md">
            <button
              type="button"
              onClick={() => setViewModeOverride('graph')}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs transition-colors ${viewMode === 'graph' ? 'bg-muted text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <Orbit className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewModeOverride('grid')}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs transition-colors ${viewMode === 'grid' ? 'bg-muted text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <LayoutGrid className="size-3.5" />
            </button>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 bg-background/88 text-xs shadow-xs backdrop-blur-md"
            onClick={() => setMobileAppOpen(true)}
          >
            <Download className="size-3.5" />
            {t('settings.remote.mesh.graph.mobileAppButton')}
          </Button>
          <MeshAddDeviceMenu canAdmit={canAdmit} onSelect={onAddDevice}>
            <Button size="sm" className="h-8 gap-1.5 shadow-xs" disabled={busy}>
              <Plus className="size-3.5" />
              {t('settings.remote.mesh.addMenu.button')}
            </Button>
          </MeshAddDeviceMenu>
        </div>
      </header>

      <div className="pointer-events-none absolute top-16 right-4 left-4 z-20 flex flex-col items-center gap-2">
        {mesh.frozen && (
          <div className="pointer-events-auto flex max-w-xl items-center gap-2 rounded-lg border border-destructive/40 bg-background/95 px-3 py-2 text-xs text-destructive shadow-sm backdrop-blur-md">
            <AlertTriangle className="size-3.5 shrink-0" />
            <span>{t('settings.remote.mesh.status.frozenWarning')}</span>
          </div>
        )}

        {!mesh.inMesh && (
          <div className="pointer-events-auto flex max-w-xl flex-wrap items-center gap-2.5 rounded-lg border border-border/80 bg-background/95 px-3.5 py-2 text-xs shadow-sm backdrop-blur-md">
            <span className="text-muted-foreground">{t('settings.remote.mesh.status.notInMesh')}</span>
            <Button size="sm" className="h-6 px-2.5 text-xs" disabled={busy} onClick={() => setCreateOpen(true)}>
              {t('settings.remote.mesh.status.createMesh')}
            </Button>
            <Button size="sm" variant="outline" className="h-6 px-2.5 text-xs" disabled={busy} onClick={() => setJoinOpen(true)}>
              {t('settings.remote.mesh.status.joinMesh')}
            </Button>
          </div>
        )}
      </div>

      {viewMode === 'grid' ? (
        <MeshDeviceGridView
          tree={tree}
          inMesh={mesh.inMesh === true}
          selectedId={selectedNode?.id ?? null}
          relayConnected={remoteStatus.relayConnected}
          lanActive={remoteStatus.lanActive}
          onSelect={setSelectedNodeId}
        />
      ) : (
        <MeshRadialGraph
          tree={tree}
          inMesh={mesh.inMesh === true}
          selectedId={selectedNode?.id ?? null}
          relayConnected={remoteStatus.relayConnected}
          lanActive={remoteStatus.lanActive}
          busy={busy}
          onSelect={setSelectedNodeId}
          canAdmit={canAdmit}
          onAddDevice={onAddDevice}
        />
      )}

      <MeshNodeDrawer
        node={selectedNode}
        mesh={mesh}
        localHarnessIds={localHarnessIds}
        selfName={tree.root.name}
        controlSwitch={{ checked: config?.enabled ?? false, covers: mesh.inMesh && !personal ? 'all' : 'paired', onChange: allowControl }}
        busy={busy || refreshing}
        onReconnect={(key) => void refreshDevices(key)}
        onClose={() => setSelectedNodeId(null)}
        actions={{
          onCreateMesh: () => setCreateOpen(true),
          onAddDevice,
          onOpenJoinMesh: () => setJoinOpen(true),
          onRequestLeaveMesh: () => void openLeaveDialog(),
          onToggleOfferedCapability: (capId, enabled) => {
            const next = new Set(mesh.disabledCapabilities ?? [])
            if (enabled) next.delete(capId)
            else next.add(capId)
            void runMeshAction(() => window.app.setMeshDisabledCapabilities([...next]))
          },
          onLoadRemoteGrants: (memberFingerprint: string) => window.app.getMeshRemoteGrants(memberFingerprint),
          onSaveRemoteGrants: (memberFingerprint: string, grants: GrantDraftItem[]) =>
            window.app.setMeshRemoteGrants({ memberFingerprint, grants }),
          onSaveGrants: (memberFingerprint: string, grants: GrantDraftItem[], originMember?: string) => {
            void runMeshAction(() => window.app.setMeshGrants({
              memberFingerprint,
              ...(originMember ? { originMember } : {}),
              grants,
            }))
          },
          onSetMemberAdmin: (memberFingerprint, admin) => {
            void runMeshAction(() => window.app.setMeshMemberAdmin(memberFingerprint, admin))
          },
          onSetMemberBlocks: (memberFingerprint, blocked) => {
            void runMeshAction(() => window.app.setMeshMemberBlocks(memberFingerprint, blocked))
          },
          onToggleSuspendMember: (memberFingerprint, suspended) => {
            void runMeshAction(() => window.app.setMeshMemberSuspended(memberFingerprint, suspended))
          },
          onSetWorker: (worker) => {
            void runMeshAction(() => window.app.setMeshWorker(worker))
          },
          onSetMemberController: (memberFingerprint, controller) => {
            void runMeshAction(() => window.app.setMeshMemberController(memberFingerprint, controller))
          },
          onRemovePersonalMember: (memberFingerprint) => void showMesh(() => window.app.removeMeshMember(memberFingerprint)),
          onLeavePersonal: () => void showMesh(() => window.app.leaveMesh()),
          onRequestRemoveMember: (node) => setConfirmAction({ type: 'remove', node }),
          onRequestHandover: (node) => setConfirmAction({ type: 'handover', node }),
          onSetLegacyPhoneEnabled: (id, enabled) => {
            void window.app.setPairedDeviceEnabled(id, enabled).then(() => refreshAll())
          },
          onRemoveLegacyPhone: (id) => {
            void window.app.removePairedDevice(id).then(() => refreshAll())
          },
          onSetLegacyControllerEnabled: (id, enabled) => {
            void window.app.setNodeHostControllerEnabled(id, enabled).then(() => refreshAll())
          },
          onRemoveLegacyController: (id) => {
            void window.app.removeNodeHostController(id).then(() => refreshAll())
          },
          onConnectEnv: (connectionId) => {
            void window.environment.connect(connectionId).then(() => refreshAll(true)).catch((err) => toast.error(String(err)))
          },
          onDisconnectEnv: (connectionId) => {
            void window.environment.disconnect(connectionId).then(() => refreshAll(true)).catch((err) => toast.error(String(err)))
          },
          onRetryEnv: (connectionId) => {
            void window.environment.retryNow(connectionId).then(() => refreshAll(true)).catch((err) => toast.error(String(err)))
          },
          onUpgradeEnv: (connectionId) => {
            void window.environment.upgradeNode(connectionId).then(() => refreshAll(true)).catch((err) => toast.error(String(err)))
          },
          onJoinSshEnv: (connectionId) => {
            void runMeshAction(async () => {
              const next = await window.app.joinSshNodeToMesh(connectionId)
              toast.success(t('settings.remote.mesh.admit.admittedSuccess'))
              void refreshAll(true)
              return next
            })
          },
          onForgetEnv: (connectionId, label) => {
            if (!window.confirm(t('settings.environments.forgetConfirm', { label }))) return
            void window.environment.forget(connectionId).then(() => refreshAll(true)).catch((err) => toast.error(String(err)))
          },
        }}
      />

      <Dialog open={mobileAppOpen} onOpenChange={setMobileAppOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('settings.remote.thisDevice.mobileApp.title')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('settings.remote.thisDevice.mobileApp.title')}
            </DialogDescription>
          </DialogHeader>
          <MobileAppDownloadSection hasPairedPhones={false} />
        </DialogContent>
      </Dialog>

      <MeshAdmitDialog
        kind={admitKind}
        adminPhoneQr={mesh.meshType !== 'personal' && mesh.roster.some((member) => member.kind === 'phone' && member.admin === true)}
        state={admitState}
        {...(personal ? { controller: {
          checked: admitController,
          onChange: (controller: boolean) => {
            setAdmitController(controller)
            void window.app.setMeshAdmitController(controller)
          },
        } } : {})}
        onClose={closeAdmitDialog}
        onRetry={() => void openAdmitDialog(admitKind)}
      />

      <MeshJoinDialog
        open={joinOpen}
        replaces={(mesh.meshes ?? []).some((row) => row.type === 'managed' && !row.left) || (mesh.inMesh === true && !personal)}
        busy={busy}
        carryable={carryable}
        onOpenChange={setJoinOpen}
        onSubmit={handleJoinSubmit}
      />

      <MeshCreateDialog open={createOpen} onOpenChange={setCreateOpen} onCreate={createMesh} />

      <MeshLeaveDialog
        open={leavePreview !== undefined}
        busy={busy}
        preview={leavePreview ?? null}
        onOpenChange={(open) => { if (!open) setLeavePreview(undefined) }}
        onConfirm={(mode) => void confirmLeave(mode)}
      />

      <MeshConfirmDialog
        open={confirmAction !== null}
        title={confirmCopy.title}
        description={confirmCopy.description}
        confirmLabel={confirmCopy.confirm}
        destructive={confirmAction?.type !== 'handover'}
        busy={busy}
        onOpenChange={(open) => { if (!open) setConfirmAction(null) }}
        onConfirm={() => void runConfirmed()}
      />

      <AddEnvironmentDialog
        open={addSshOpen}
        onOpenChange={setAddSshOpen}
        title={t('settings.remote.mesh.addSsh.title')}
        description={t('settings.remote.mesh.addSsh.description')}
        afterAdd={{ run: joinSshNode, progressLabel: t('settings.remote.mesh.addSsh.joining') }}
        onAdded={(warnings) => {
          toast.success(t('settings.remote.mesh.admit.admittedSuccess'))
          for (const w of warnings) toast.warning(w)
          void refreshAll(true)
        }}
      >
        {personal && (
          <MeshRoleOptions
            label={t('settings.remote.mesh.roles.title')}
            options={[{ role: 'controller', checked: sshRoles.controller }, { role: 'worker', checked: sshRoles.worker }]}
            onChange={(role, checked) => setSshRoles((prev) => ({ ...prev, [role]: checked }))}
          />
        )}
      </AddEnvironmentDialog>
    </div>
  )
}
