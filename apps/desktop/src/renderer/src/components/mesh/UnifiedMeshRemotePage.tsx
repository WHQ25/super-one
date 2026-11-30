import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertTriangle, Download, LayoutGrid, Link2, Monitor, Orbit, Plus, QrCode, Smartphone, Sparkles, Terminal } from 'lucide-react'
import type { EnvironmentListItem } from '@superone/shared/environment'
import type { NodeHostController, PairedDevice } from '@superone/shared/agent-types'
import type { MeshDevicesSnapshot, MeshJoinInput } from '@superone/shared/mesh/devices-view'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { Switch } from '@superone/ui/components/ui/switch'
import { useAppStore } from '@/stores/app'
import { useRemoteStatus } from '@/hooks/useRemoteStatus'
import { invalidateEnvironmentList, loadEnvironmentItems, subscribeEnvironmentList } from '@/lib/environment-list'
import { MobileAppDownloadSection } from '../settings/MobileAppDownloadSection'
import { AddEnvironmentDialog } from '../settings/environments/AddEnvironmentDialog'
import { PairDesktopDialog } from '../settings/environments/PairDesktopDialog'
import { MeshDeviceGridView } from './MeshDeviceGridView'
import { LegacyPhonePairingDialog, useLegacyPhonePairing } from './LegacyPhonePairingDialog'
import {
  MeshAdmitDialog,
  MeshConfirmDialog,
  MeshJoinDialog,
  type MeshAdmitDialogState,
} from './MeshAdmissionDialogs'
import type { GrantDraftItem } from './MeshGrantsEditor'
import { MeshNodeDrawer } from './MeshNodeDrawer'
import { MeshRadialGraph } from './MeshRadialGraph'
import { buildReachableDeviceTree, type MeshTreeNode } from './mesh-tree-model'

const EMPTY_MESH: MeshDevicesSnapshot = { inMesh: false, roster: [], grants: [], dictation: [] }

type ConfirmAction =
  | { type: 'leave' }
  | { type: 'remove'; node: MeshTreeNode }
  | { type: 'handover'; node: MeshTreeNode }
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
  const [busy, setBusy] = useState(false)

  const [admitState, setAdmitState] = useState<MeshAdmitDialogState>({ step: 'idle' })
  const [joinOpen, setJoinOpen] = useState(false)
  const [mobileAppOpen, setMobileAppOpen] = useState(false)
  const [viewModeOverride, setViewModeOverride] = useState<'graph' | 'grid' | null>(null)
  const [addSshOpen, setAddSshOpen] = useState(false)
  const [addDesktopOpen, setAddDesktopOpen] = useState(false)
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

  const phonePairing = useLegacyPhonePairing({
    deviceId: config?.deviceId ?? '',
    onPaired: () => void refreshAll(),
  })

  useEffect(() => {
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
        setAdmitState((prev) => ({
          step: 'failed',
          hint: prev.step !== 'idle' ? prev.hint : undefined,
          message: event.reason === 'expired'
            ? t('settings.remote.mesh.admit.expired')
            : event.reason === 'rejected'
              ? t('settings.remote.mesh.admit.rejected')
              : t('settings.remote.mesh.admit.failed', { message: event.message ?? '' }),
        }))
      }
    })
    return () => {
      unsubEnv()
      unsubHost()
      unsubDevice()
      unsubAdmit?.()
    }
  }, [refreshAll, t])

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

  useEffect(() => {
    if (selectedNodeId && !tree.allNodes.has(selectedNodeId)) {
      setSelectedNodeId(null)
    }
  }, [tree.allNodes, selectedNodeId])

  const runMeshAction = useCallback(async (action: () => Promise<MeshDevicesSnapshot>) => {
    setBusy(true)
    try {
      const next = await action()
      setMesh(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [])

  const openAdmitDialog = useCallback(async (hint?: string) => {
    setAdmitState({ step: 'starting', hint })
    try {
      const session = await window.app.startMeshAdmit()
      setAdmitState({ step: 'ready', session, hint })
    } catch (err) {
      setAdmitState({
        step: 'failed',
        hint,
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }, [])

  const closeAdmitDialog = useCallback(() => {
    void window.app.cancelMeshAdmit?.()
    setAdmitState({ step: 'idle' })
  }, [])

  const handleUpgradeLegacy = useCallback(async (node: MeshTreeNode) => {
    if (node.nodeKind !== 'legacy-phone' && node.nodeKind !== 'legacy-controller') return
    const source = node.nodeKind === 'legacy-phone' ? 'phone' : 'controller'
    const id = node.nodeKind === 'legacy-phone' ? node.pairedPhone?.id : node.controller?.id
    if (!id) return
    setBusy(true)
    try {
      const result = await window.app.upgradeLegacyDeviceToMesh({ source, id, name: node.name })
      setMesh(result.snapshot)
      if (result.mode === 'converted') {
        toast.success(t('settings.remote.mesh.upgradeConverted', { name: node.name }))
        await refreshAll(true)
      } else {
        setAdmitState({
          step: 'ready',
          session: result.admit,
          hint: t('settings.remote.mesh.upgradeAdmitHint', { name: node.name }),
        })
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [refreshAll, t])

  const handleJoinSubmit = useCallback(async (input: MeshJoinInput) => {
    setBusy(true)
    try {
      const next = await window.app.joinMesh(input)
      setMesh(next)
      toast.success(t('settings.remote.mesh.join.joinedSuccess'))
      await refreshAll(true)
    } finally {
      setBusy(false)
    }
  }, [refreshAll, t])

  const runConfirmed = async () => {
    if (!confirmAction) return
    const action = confirmAction
    setConfirmAction(null)
    if (action.type === 'leave') {
      await runMeshAction(() => window.app.leaveMesh())
      setSelectedNodeId(null)
    } else if (action.type === 'remove' && action.node.fingerprint) {
      await runMeshAction(() => window.app.removeMeshMember(action.node.fingerprint!))
      setSelectedNodeId(null)
    } else if (action.type === 'handover' && action.node.fingerprint) {
      await runMeshAction(() => window.app.handoverMesh(action.node.fingerprint!))
    }
  }

  const controlAllowed = config?.enabled ?? false

  return (
    <div className="relative flex h-full min-h-[620px] w-full flex-col overflow-hidden bg-background">
      <header className="pointer-events-none absolute top-3 right-4 left-4 z-20 flex flex-wrap items-center justify-between gap-2">
        <div className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-border/75 bg-background/88 px-3 py-1.5 shadow-xs backdrop-blur-md">
          <h2 className="text-sm font-semibold text-foreground">{t('settings.remote.pageTitle')}</h2>
          <Badge variant="secondary" className="h-5 px-2 text-[11px] font-normal">
            {t('settings.remote.mesh.status.deviceCount', { count: tree.totalReachableCount })}
          </Badge>
          <span className="h-3.5 w-px bg-border" />
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{t('resources.remote.enableLabel')}</span>
            <Switch
              checked={controlAllowed}
              aria-label={t('resources.remote.enableLabel')}
              onCheckedChange={(enabled) => {
                if (config) setRemoteConfig({ ...config, enabled })
              }}
            />
          </div>
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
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
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" className="h-8 gap-1.5 shadow-xs" disabled={busy}>
                <Plus className="size-3.5" />
                {t('settings.remote.mesh.addMenu.button')}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onClick={() => void openAdmitDialog()}>
                <QrCode className="mr-2 size-3.5" />
                {t('settings.remote.mesh.addMenu.inviteMesh')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setJoinOpen(true)}>
                <Link2 className="mr-2 size-3.5" />
                {t('settings.remote.mesh.addMenu.joinMesh')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!controlAllowed} onClick={() => void phonePairing.start()}>
                <Smartphone className="mr-2 size-3.5" />
                {t('settings.remote.mesh.addMenu.pairLegacyPhone')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setAddDesktopOpen(true)}>
                <Monitor className="mr-2 size-3.5" />
                {t('settings.remote.mesh.addMenu.pairLegacyDesktop')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setAddSshOpen(true)}>
                <Terminal className="mr-2 size-3.5" />
                {t('settings.remote.mesh.addMenu.addSshNode')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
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
            <Button size="sm" className="h-6 px-2.5 text-xs" disabled={busy} onClick={() => void runMeshAction(() => window.app.createMesh())}>
              {t('settings.remote.mesh.status.createMesh')}
            </Button>
            <Button size="sm" variant="outline" className="h-6 px-2.5 text-xs" disabled={busy} onClick={() => setJoinOpen(true)}>
              {t('settings.remote.mesh.status.joinMesh')}
            </Button>
          </div>
        )}
      </div>

      {tree.onlineLegacyUpgradeCandidates.length > 0 && (
        <Button
          data-mesh-upgrade-banner=""
          size="sm"
          className="pointer-events-auto absolute right-4 bottom-15 z-20 gap-1.5 shadow-md"
          disabled={busy}
          onClick={() => {
            const first = tree.allNodes.get(tree.onlineLegacyUpgradeCandidates[0]!.nodeId)
            if (first) void handleUpgradeLegacy(first)
          }}
        >
          <Sparkles className="size-3.5" />
          {t('settings.remote.mesh.upgradeBannerAction')}
        </Button>
      )}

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
          onUpgradeLegacy={(node) => void handleUpgradeLegacy(node)}
          onInviteMesh={() => void openAdmitDialog()}
          onJoinMesh={() => setJoinOpen(true)}
        />
      )}

      <MeshNodeDrawer
        node={selectedNode}
        mesh={mesh}
        controlAllowed={controlAllowed}
        localHarnessIds={localHarnessIds}
        busy={busy}
        onClose={() => setSelectedNodeId(null)}
        actions={{
          onCreateMesh: () => void runMeshAction(() => window.app.createMesh()),
          onInviteMesh: () => void openAdmitDialog(),
          onOpenJoinMesh: () => setJoinOpen(true),
          onRequestLeaveMesh: () => setConfirmAction({ type: 'leave' }),
          onToggleOfferedCapability: (capId, enabled) => {
            const next = new Set(mesh.disabledCapabilities ?? [])
            if (enabled) next.delete(capId)
            else next.add(capId)
            void runMeshAction(() => window.app.setMeshDisabledCapabilities([...next]))
          },
          onSaveGrants: (memberFingerprint: string, grants: GrantDraftItem[], originMember?: string) => {
            void runMeshAction(() => window.app.setMeshGrants({
              memberFingerprint,
              ...(originMember ? { originMember } : {}),
              grants,
            }))
          },
          onToggleSuspendMember: (memberFingerprint, suspended) => {
            void runMeshAction(() => window.app.setMeshMemberSuspended(memberFingerprint, suspended))
          },
          onRequestRemoveMember: (node) => setConfirmAction({ type: 'remove', node }),
          onRequestHandover: (node) => setConfirmAction({ type: 'handover', node }),
          onUpgradeLegacy: (node) => void handleUpgradeLegacy(node),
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
        state={admitState}
        onClose={closeAdmitDialog}
        onRetry={() => void openAdmitDialog(admitState.step !== 'idle' ? admitState.hint : undefined)}
      />

      <MeshJoinDialog
        open={joinOpen}
        inMesh={mesh.inMesh === true}
        busy={busy}
        onOpenChange={setJoinOpen}
        onSubmit={handleJoinSubmit}
      />

      <MeshConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.type === 'leave'
            ? t('settings.remote.mesh.status.leaveConfirmTitle')
            : confirmAction?.type === 'handover'
              ? t('settings.remote.mesh.inspector.handoverTitle')
              : t('settings.remote.mesh.inspector.removeConfirmTitle', { name: confirmAction?.node.name ?? '' })
        }
        description={
          confirmAction?.type === 'leave'
            ? t('settings.remote.mesh.status.leaveConfirmDescription')
            : confirmAction?.type === 'handover'
              ? t('settings.remote.mesh.inspector.handoverDescription', { name: confirmAction.node.name })
              : t('settings.remote.mesh.inspector.removeConfirmDescription')
        }
        confirmLabel={
          confirmAction?.type === 'leave'
            ? t('settings.remote.mesh.status.leaveMesh')
            : confirmAction?.type === 'handover'
              ? t('settings.remote.mesh.inspector.handoverConfirm')
              : t('settings.remote.mesh.inspector.removeButton')
        }
        destructive={confirmAction?.type !== 'handover'}
        busy={busy}
        onOpenChange={(open) => { if (!open) setConfirmAction(null) }}
        onConfirm={() => void runConfirmed()}
      />

      <LegacyPhonePairingDialog pairing={phonePairing} />

      <AddEnvironmentDialog
        open={addSshOpen}
        onOpenChange={setAddSshOpen}
        onAdded={(warnings) => {
          toast.success(t('settings.environments.addSuccess'))
          for (const w of warnings) toast.warning(w)
          void refreshAll(true)
        }}
      />

      <PairDesktopDialog
        open={addDesktopOpen}
        onOpenChange={setAddDesktopOpen}
        onPaired={(nodeName) => {
          setAddDesktopOpen(false)
          toast.success(t('settings.remote.addDesktop.paired', { name: nodeName }))
          void refreshAll(true)
        }}
      />
    </div>
  )
}
