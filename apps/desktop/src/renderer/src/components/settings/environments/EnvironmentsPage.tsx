import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  ArrowUpCircle,
  CloudUpload,
  FlaskConical,
  Loader2,
  Monitor,
  Network,
  Plug,
  Plus,
  RefreshCw,
  Terminal,
  Unplug,
} from 'lucide-react'
import {
  canRedeployDevNode,
  canRepairOverSsh as canRepairOverSshShared,
  type EnvironmentInstallProgress,
  type EnvironmentListItem,
  type EndpointKind,
  type SupervisorState,
} from '@superone/shared/environment'
import { NODE_LAN_ENDPOINT_ID } from '@superone/shared/environment/node-pairing-code'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import {
  enabledRemoteChannels,
  type RemoteDeviceChannel,
} from '@/lib/remote-channel-flags'
import { PairDesktopDialog } from './PairDesktopDialog'
import { invalidateEnvironmentList, loadEnvironmentItems, notifyEnvironmentListChanged, subscribeEnvironmentList } from '@/lib/environment-list'
import { startEnvironmentLabelSync } from '@/lib/multi-host/sync-environment-labels'
import { nodeUpgradeVersions } from '@/lib/node-upgrade'
import { AddEnvironmentDialog } from './AddEnvironmentDialog'
import { useAppStore } from '@/stores/app'
import { DeviceRow, computerKind } from '../DeviceRow'
import { SettingsSection, settingsRowClassName } from '../SettingsSection'

/** Device rows are `li`s inside a card; the list carries the card's inset dividers. */
const deviceListClassName = 'rounded-[inherit]'

/** Supervisor states that mean "a socket is live right now". */
const LIVE_STATES: SupervisorState[] = ['connected', 'synchronizing']

/** Loopback HTTP(S)/WS targets — local remote-node lab, not LAN mesh. */
export function isLoopbackEnvironment(item: EnvironmentListItem): boolean {
  if (item.kind === 'local') return false
  const preferred =
    item.endpointProfiles.find((p) => p.endpointId === item.preferredEndpointId) ??
    item.endpointProfiles[0]
  const target = preferred?.target
  if (!target?.trim()) return false
  try {
    const raw = target.trim()
    const url = raw.includes('://') ? new URL(raw) : new URL(`http://${raw}`)
    const host = url.hostname.replace(/^\[|\]$/g, '')
    return host === '127.0.0.1' || host === 'localhost' || host === '::1'
  } catch {
    return /^(https?|wss?):\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(target)
  }
}

/** Map a remote environment to the connection-channel card it belongs on. */
export function channelForEnvironment(item: EnvironmentListItem): RemoteDeviceChannel | null {
  if (item.kind === 'local') return null
  // Local lab pairs as direct-wss on loopback; keep them out of the disabled desktop card.
  if (isLoopbackEnvironment(item)) return null
  const preferred =
    item.endpointProfiles.find((p) => p.endpointId === item.preferredEndpointId) ??
    item.endpointProfiles[0]
  const kind: EndpointKind | undefined = preferred?.kind
  if (kind === 'ssh-forward') return 'ssh'
  if (kind === 'tailscale') return 'tailscale'
  // Peer SuperOne desktops / direct mesh land on the desktop card.
  if (kind === 'direct-wss' || kind === 'relay') return 'desktop'
  return 'desktop'
}

/**
 * True when automated SSH repair may run. Aligns with
 * {@link selectSshRepairProfile}: preferred non-SSH endpoints do not auto-probe
 * a stale SSH backup — those fall through to manual token paste.
 */
export function canRepairOverSsh(item: EnvironmentListItem): boolean {
  return canRepairOverSshShared(item)
}

const CHANNEL_META: Record<
  RemoteDeviceChannel,
  { icon: typeof Monitor; titleKey: string }
> = {
  desktop: {
    icon: Monitor,
    titleKey: 'settings.remote.channels.desktop.title',
  },
  ssh: {
    icon: Terminal,
    titleKey: 'settings.remote.channels.ssh.title',
  },
  tailscale: {
    icon: Network,
    titleKey: 'settings.remote.channels.tailscale.title',
  },
}

/**
 * "Control other devices" panel: one card per connection channel (Desktop / SSH /
 * Tailscale). Only channels with REMOTE_CHANNEL_ENABLED are shown.
 * Section chrome matches Control This Mac (Mobile / Desktop) sections.
 */
export function EnvironmentsPage() {
  const { t } = useTranslation()
  const devBuild = useAppStore(s => s.appVariant) === 'dev'
  const [items, setItems] = useState<EnvironmentListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  /** Latest repair/upgrade progress for the row currently marked busy. */
  const [busyProgress, setBusyProgress] = useState<EnvironmentInstallProgress | null>(null)
  /** Ref mirrors busyId so progress events and begin/endBusy stay race-free. */
  const busyIdRef = useRef<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addDesktopOpen, setAddDesktopOpen] = useState(false)
  const channels = useMemo(() => enabledRemoteChannels(), [])
  const showLocalLab = import.meta.env.DEV
  const anyBusy = busyId != null

  const refresh = useCallback(async () => {
    try {
      setItems(await loadEnvironmentItems())
    } finally {
      setLoading(false)
    }
  }, [])

  // Status can arrive after this call returns. Drop the list first so a warm
  // cache cannot paint a host that was just paired or forgotten.
  const refreshFresh = useCallback(async () => {
    invalidateEnvironmentList()
    await refresh()
  }, [refresh])

  useEffect(() => {
    // Settings unmounts the sidebar. Keep its environment names in sync anyway.
    startEnvironmentLabelSync()
    void refresh()
    return subscribeEnvironmentList(() => void refresh())
  }, [refresh])

  useEffect(() => {
    return window.environment.onInstallProgress((progress) => {
      // Only drive the device row for upgrade/repair of a known connectionId.
      if (
        (progress.operation === 'repair' || progress.operation === 'upgrade') &&
        progress.connectionId &&
        progress.connectionId === busyIdRef.current
      ) {
        setBusyProgress(progress)
      }
    })
  }, [])

  const localItem = useMemo(
    () => items.find((item) => item.connectionId === 'local' || item.kind === 'local') ?? null,
    [items],
  )

  const labItems = useMemo(
    () => items.filter((item) => item.kind === 'remote' && isLoopbackEnvironment(item)),
    [items],
  )

  const byChannel = useMemo(() => {
    const map: Record<RemoteDeviceChannel, EnvironmentListItem[]> = {
      desktop: [],
      ssh: [],
      tailscale: [],
    }
    for (const item of items) {
      const channel = channelForEnvironment(item)
      if (channel) map[channel].push(item)
    }
    return map
  }, [items])

  /** Global single-flight: one environment operation at a time across all rows. */
  function beginBusy(connectionId: string): boolean {
    if (busyIdRef.current) return false
    busyIdRef.current = connectionId
    setBusyId(connectionId)
    setBusyProgress(null)
    return true
  }

  function endBusy(connectionId: string): void {
    if (busyIdRef.current !== connectionId) return
    busyIdRef.current = null
    setBusyId(null)
    setBusyProgress(null)
  }

  async function run(connectionId: string, action: () => Promise<unknown>): Promise<void> {
    if (!beginBusy(connectionId)) {
      toast.error(
        t('settings.environments.operationInProgress', {
          defaultValue: 'Another environment operation is already in progress',
        }),
      )
      return
    }
    try {
      await action()
      await refreshFresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      endBusy(connectionId)
    }
  }

  async function handleRename(item: EnvironmentListItem, name: string): Promise<void> {
    try {
      await window.environment.rename(item.connectionId, name)
      notifyEnvironmentListChanged(item.connectionId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      throw err
    }
  }

  function handleForget(item: EnvironmentListItem): void {
    if (!window.confirm(t('settings.environments.forgetConfirm', { label: item.label }))) return
    void run(item.connectionId, () => window.environment.forget(item.connectionId))
  }

  function handleUpgrade(item: EnvironmentListItem): void {
    void run(item.connectionId, async () => {
      const result = await window.environment.upgradeNode(item.connectionId)
      toast.success(item.nodeUpgrade?.canUpdateApp && !item.nodeUpgrade.canUpgradeOverSsh
        ? t('sidebar.hostDesktopUpdated', { label: item.label, version: result.version })
        : t(
          devBuild ? 'settings.environments.redeployDevNodeSuccess' : 'settings.environments.upgradeNodeSuccess',
          { version: result.version },
        ))
      for (const w of result.warnings) toast.warning(w)
    })
  }

  const handleDesktopPaired = useCallback((nodeName: string) => {
    setAddDesktopOpen(false)
    toast.success(t('settings.remote.addDesktop.paired', { name: nodeName }))
    void refreshFresh()
  }, [refreshFresh, t])

  function promptManualRepair(item: EnvironmentListItem): void {
    if (item.endpointProfiles.some((p) => p.kind === 'relay' || p.endpointId === NODE_LAN_ENDPOINT_ID)) {
      // A desktop node re-pairs through a phone like a new one; main keeps its connection.
      setAddDesktopOpen(true)
      return
    }
    const token = window.prompt(
      t('settings.environments.repairTokenPrompt', {
        defaultValue: 'Paste a fresh pairing token from the node',
      }),
    )
    if (!token?.trim()) return
    const base =
      item.endpointProfiles.find((p) => p.endpointId === item.preferredEndpointId)?.target ||
      item.endpointProfiles[0]?.target ||
      ''
    const baseUrl = window.prompt(
      t('settings.environments.repairBaseUrlPrompt', {
        defaultValue: 'Node base URL (http://host:port)',
      }),
      base.startsWith('http') ? base : '',
    )
    if (!baseUrl?.trim()) return
    void run(item.connectionId, async () => {
      await window.environment.repairPairing({
        connectionId: item.connectionId,
        baseUrl: baseUrl.trim(),
        pairingToken: token.trim(),
      })
      toast.success(
        t('settings.environments.repairPairingSuccess', {
          defaultValue: 'Pairing repaired',
        }),
      )
    })
  }

  function handleRepair(item: EnvironmentListItem): void {
    // SSH-reachable hosts: mint the token on the host and keep connectionId.
    // On failure, fall back to manual paste so a stale SSH backup never bricks recovery.
    if (!canRepairOverSsh(item)) {
      promptManualRepair(item)
      return
    }
    if (!beginBusy(item.connectionId)) {
      toast.error(
        t('settings.environments.operationInProgress', {
          defaultValue: 'Another environment operation is already in progress',
        }),
      )
      return
    }
    void (async () => {
      let failed = false
      try {
        await window.environment.repairPairingOverSsh(item.connectionId)
        toast.success(
          t('settings.environments.repairPairingSuccess', {
            defaultValue: 'Pairing repaired',
          }),
        )
        await refreshFresh()
      } catch (err) {
        failed = true
        const message = err instanceof Error ? err.message : String(err)
        toast.error(
          t('settings.environments.repairPairingSshFailed', {
            defaultValue:
              'Automatic SSH repair failed: {{message}}. Falling back to manual repair.',
            message,
          }),
        )
      } finally {
        endBusy(item.connectionId)
      }
      // Prompts after busy is cleared so they do not race a second run()'s spinner.
      if (failed) promptManualRepair(item)
    })()
  }

  function handleAdded(warnings: string[]): void {
    toast.success(t('settings.environments.addSuccess'))
    for (const w of warnings) toast.warning(w)
    void refreshFresh()
  }

  return (
    <div className="space-y-5">
      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          {localItem && (
            <SettingsSection title={t('settings.environments.thisComputer')}>
              <ul className={deviceListClassName}>
                <li>
                  <DeviceRow
                    kind={computerKind(localItem.platform?.os)}
                    name={localItem.label}
                    online
                    rename={{
                      label: t('settings.environments.rename'),
                      onSubmit: (name) => handleRename(localItem, name),
                    }}
                  />
                </li>
              </ul>
            </SettingsSection>
          )}
          {showLocalLab && (
            <LocalLabSection
              devices={labItems}
              busyId={busyId}
              anyBusy={anyBusy}
              onBeginBusy={beginBusy}
              onEndBusy={endBusy}
              onRefreshList={() => void refreshFresh()}
              onConnect={(id) =>
                void run(id, () => window.environment.connect(id))
              }
              onDisconnect={(id) =>
                void run(id, () => window.environment.disconnect(id))
              }
              onForget={handleForget}
              onUpgrade={handleUpgrade}
              onRename={handleRename}
            />
          )}

          {channels.map((channel) => {
            const meta = CHANNEL_META[channel]
            const Icon = meta.icon
            const devices = byChannel[channel]
            return (
              <SettingsSection
                key={channel}
                title={(
                  <span className="inline-flex items-center gap-1.5">
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    {t(meta.titleKey)}
                  </span>
                )}
                actions={channel === 'ssh' ? (
                  <IconButton
                    size="md"
                    tooltip={t('settings.remote.channels.addDevice')}
                    onClick={() => setAddOpen(true)}
                    disabled={anyBusy}
                  >
                    <Plus />
                  </IconButton>
                ) : channel === 'desktop' ? (
                  <IconButton
                    size="md"
                    tooltip={t('settings.remote.addDesktop.button')}
                    onClick={() => setAddDesktopOpen(true)}
                    disabled={anyBusy}
                  >
                    <Plus />
                  </IconButton>
                ) : null}
              >
                {devices.length === 0 ? (
                  <p className={cn(settingsRowClassName, 'text-xs text-muted-foreground')}>
                    {t('settings.remote.channels.empty')}
                  </p>
                ) : (
                  <ul className={deviceListClassName}>
                    {devices.map((item) => channel === 'desktop' ? (
                      <li key={item.connectionId}>
                        <DesktopNodeRow
                          item={item}
                          busy={busyId === item.connectionId}
                          actionsLocked={anyBusy && busyId !== item.connectionId}
                          onRetry={() =>
                            void run(item.connectionId, () => window.environment.connect(item.connectionId))
                          }
                          onRepair={() => handleRepair(item)}
                          onUpdate={() => handleUpgrade(item)}
                          onForget={() => handleForget(item)}
                          onRename={(name) => handleRename(item, name)}
                        />
                      </li>
                    ) : (
                      <li key={item.connectionId}>
                        <EnvironmentDeviceRow
                          item={item}
                          busy={busyId === item.connectionId}
                          actionsLocked={anyBusy && busyId !== item.connectionId}
                          onConnect={() =>
                            void run(item.connectionId, () =>
                              window.environment.connect(item.connectionId),
                            )
                          }
                          onDisconnect={() =>
                            void run(item.connectionId, () =>
                              window.environment.disconnect(item.connectionId),
                            )
                          }
                          onForget={() => handleForget(item)}
                          onUpgrade={() => handleUpgrade(item)}
                          onRetry={() =>
                            void run(item.connectionId, async () => {
                              const d = await window.environment.retryNow(item.connectionId)
                              if (d === 'blocked') {
                                toast.error(
                                  t('settings.environments.retryBlocked', {
                                    defaultValue: 'Connection is blocked — re-pair required',
                                  }),
                                )
                              }
                            })
                          }
                          onRepair={() => handleRepair(item)}
                          onRename={(name) => handleRename(item, name)}
                          busyProgress={
                            busyId === item.connectionId ? busyProgress : null
                          }
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </SettingsSection>
            )
          })}
        </>
      )}

      <AddEnvironmentDialog open={addOpen} onOpenChange={setAddOpen} onAdded={handleAdded} />
      <PairDesktopDialog
        open={addDesktopOpen}
        onOpenChange={setAddDesktopOpen}
        onPaired={handleDesktopPaired}
      />
    </div>
  )
}

interface LocalLabStatusView {
  available: boolean
  baseUrl: string
  label: string
  nodeHome: string
  reachable: boolean
  environmentId?: string
  error?: string
  startHint: string
}

interface LocalLabSectionProps {
  devices: EnvironmentListItem[]
  busyId: string | null
  anyBusy: boolean
  onBeginBusy: (id: string) => boolean
  onEndBusy: (id: string) => void
  onRefreshList: () => void
  onConnect: (connectionId: string) => void
  onDisconnect: (connectionId: string) => void
  onForget: (item: EnvironmentListItem) => void
  onUpgrade: (item: EnvironmentListItem) => void
  onRename: (item: EnvironmentListItem, name: string) => Promise<void>
}

/** Dev-only card: one-click pair to host-process lab on loopback. */
function LocalLabSection({
  devices,
  busyId,
  anyBusy,
  onBeginBusy,
  onEndBusy,
  onRefreshList,
  onConnect,
  onDisconnect,
  onForget,
  onUpgrade,
  onRename,
}: LocalLabSectionProps) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<LocalLabStatusView | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)
  const [pairing, setPairing] = useState(false)

  // Settles asynchronously even when the call throws, so starting it from an effect sets no state.
  const fetchStatus = useCallback(() => (async () => window.environment.localLabStatus())()
    .then(setStatus, (err: unknown) => {
      setStatus({
        available: false,
        baseUrl: 'http://127.0.0.1:7789',
        label: 'local-dev-lab',
        nodeHome: '',
        reachable: false,
        error: err instanceof Error ? err.message : String(err),
        startHint: 'bun run dev:cli:lab',
      })
    })
    .finally(() => setStatusLoading(false)), [])

  const refreshStatus = useCallback(() => {
    setStatusLoading(true)
    return fetchStatus()
  }, [fetchStatus])

  // statusLoading starts true for this first read.
  useEffect(() => {
    void fetchStatus()
  }, [fetchStatus])

  async function handlePair(): Promise<void> {
    if (!onBeginBusy('__local_lab__')) {
      toast.error(
        t('settings.environments.operationInProgress', {
          defaultValue: 'Another environment operation is already in progress',
        }),
      )
      return
    }
    setPairing(true)
    try {
      const result = await window.environment.pairLocalLab()
      toast.success(
        result.alreadyPaired
          ? t('settings.remote.channels.localLab.connectSuccessExisting')
          : t('settings.remote.channels.localLab.connectSuccess'),
      )
      onRefreshList()
      await refreshStatus()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      await refreshStatus()
    } finally {
      setPairing(false)
      onEndBusy('__local_lab__')
    }
  }

  const reachable = status?.reachable === true
  const busy = pairing || busyId === '__local_lab__'

  return (
    <SettingsSection
      title={(
        <span className="inline-flex items-center gap-1.5">
          <FlaskConical className="size-3.5 shrink-0 text-muted-foreground" />
          {t('settings.remote.channels.localLab.title')}
          {!statusLoading && status && (
            <span
              className={cn(
                'rounded px-1.5 py-0.5 text-[10px] font-medium',
                reachable
                  ? 'bg-success/15 text-success'
                  : 'bg-muted text-muted-foreground',
              )}
            >
              {reachable
                ? t('settings.remote.channels.localLab.online')
                : t('settings.remote.channels.localLab.offline')}
            </span>
          )}
        </span>
      )}
      actions={(
        <>
              <Button
                size="sm"
                variant="ghost"
                className="h-7"
                disabled={statusLoading || busy}
                onClick={() => void refreshStatus()}
                title={t('settings.remote.channels.localLab.refreshStatus')}
              >
                {statusLoading ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7"
                disabled={busy || statusLoading || (anyBusy && !busy)}
                onClick={() => void handlePair()}
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
                {devices.length > 0
                  ? t('settings.remote.channels.localLab.reconnect')
                  : t('settings.remote.channels.localLab.connect')}
              </Button>
        </>
      )}
    >
      <div className={cn(settingsRowClassName, 'space-y-1')}>
        <p className="text-xs text-muted-foreground">
          {t('settings.remote.channels.localLab.description')}
        </p>
        {status && (
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            {status.baseUrl}
            {status.environmentId ? ` · ${status.environmentId.slice(0, 8)}…` : ''}
          </p>
        )}
        {!reachable && status && (
          <p className="text-xs text-muted-foreground">
            {t('settings.remote.channels.localLab.startHint', { cmd: status.startHint })}
          </p>
        )}
      </div>

      {devices.length > 0 && (
        <ul className={deviceListClassName}>
          {devices.map((item) => (
            <li key={item.connectionId}>
              <EnvironmentDeviceRow
                item={item}
                busy={busyId === item.connectionId}
                actionsLocked={anyBusy && busyId !== item.connectionId}
                onConnect={() => onConnect(item.connectionId)}
                onDisconnect={() => onDisconnect(item.connectionId)}
                onForget={() => onForget(item)}
                onUpgrade={() => onUpgrade(item)}
                onRename={(name) => onRename(item, name)}
              />
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  )
}

/** The node turned this computer away because its user paused control (the node's auth refusal). */
export function isAccessPaused(item: EnvironmentListItem): boolean {
  return !!item.lastError && /client session suspended/i.test(item.lastError)
}

/**
 * A paired SuperOne desktop, shown like the controller rows on Control This
 * Mac: whether it is online and how, why not when it is not, and Retry. The
 * raw connection error stays in the status tooltip.
 */
export function DesktopNodeRow({
  item,
  busy,
  actionsLocked = false,
  onRetry,
  onRepair,
  onUpdate,
  onForget,
  onRename,
}: {
  item: EnvironmentListItem
  busy: boolean
  actionsLocked?: boolean
  onRetry: () => void
  onRepair: () => void
  /** Have this desktop update SuperOne to this computer's version. */
  onUpdate: () => void
  onForget: () => void
  onRename: (name: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const live = LIVE_STATES.includes(item.state)
  const blocked = item.state === 'blocked'
  const identityConflict = blocked && item.blockReason === 'identity_conflict'
  const authBlocked = blocked && (item.blockReason === 'auth' || item.blockReason === 'revoked')
  const paused = !live && isAccessPaused(item)
  const connecting = item.state === 'connecting'
  const status = identityConflict
    ? { text: t('settings.environments.identityConflict', { defaultValue: 'Identity mismatch — forget and re-add' }), tone: 'error' as const }
    : authBlocked
      ? { text: t(`settings.environments.blockReason.${item.blockReason}`, { defaultValue: item.blockReason ?? '' }), tone: 'error' as const }
      : paused
        ? { text: t('settings.environments.accessPaused'), tone: 'warning' as const, title: t('settings.environments.accessOff') }
        : live
          ? { text: t('settings.environments.state.connected'), tone: 'muted' as const }
          : connecting
            ? { text: t('settings.environments.state.connecting'), tone: 'muted' as const }
            : { text: t('settings.environments.offline'), tone: 'muted' as const, title: item.lastError }
  const retryLabel = authBlocked
    ? t('settings.environments.repairPairing', { defaultValue: 'Repair pairing' })
    : t('settings.environments.retryNow', { defaultValue: 'Retry' })
  const action = busy
    ? (
      <span className="inline-flex size-7 items-center justify-center">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      </span>
    )
    : actionsLocked || connecting || identityConflict
      ? null
      : live
        ? item.nodeUpgrade?.canUpdateApp
          ? (
            <IconButton size="md" tooltip={t('settings.environments.updateDesktop')} onClick={onUpdate}>
              <ArrowUpCircle />
            </IconButton>
          )
          : null
        : (
          <IconButton size="md" tooltip={retryLabel} onClick={authBlocked ? onRepair : onRetry}>
            <RefreshCw />
          </IconButton>
        )

  return (
    <DeviceRow
      kind={computerKind(item.platform?.os)}
      name={item.label}
      online={live}
      path={live ? item.activePath : null}
      status={status.text}
      statusTone={status.tone}
      statusTitle={'title' in status ? status.title : undefined}
      rename={{
        label: t('settings.environments.rename'),
        disabled: busy || actionsLocked,
        onSubmit: onRename,
      }}
      actions={action}
      removeLabel={t('settings.environments.forget')}
      onRemove={onForget}
      removeDisabled={busy || actionsLocked}
    >
      {item.credentialInMemoryOnly && (
        <p className="mt-1.5 text-xs text-destructive">
          {t('settings.environments.credentialInMemoryOnly')}
        </p>
      )}
      {live && item.nodeUpgrade && (
        <p className="mt-1.5 text-xs text-warning">
          {item.nodeUpgrade.canUpdateApp
            ? t('settings.environments.desktopOutdated', nodeUpgradeVersions(item.nodeUpgrade, t))
            : item.installationProfile === 'local-electron'
              ? t('settings.environments.desktopOutdatedManual', nodeUpgradeVersions(item.nodeUpgrade, t))
              // A CLI node reached without SSH lands on this card too.
              : `${t('settings.environments.nodeOutdated', nodeUpgradeVersions(item.nodeUpgrade, t))} ${t('settings.environments.nodeOutdatedManual')}`}
        </p>
      )}
    </DeviceRow>
  )
}

interface EnvironmentDeviceRowProps {
  item: EnvironmentListItem
  busy: boolean
  /** Another row owns the global environment operation — hide action buttons. */
  actionsLocked?: boolean
  busyProgress?: EnvironmentInstallProgress | null
  onConnect: () => void
  onDisconnect: () => void
  onForget: () => void
  onUpgrade: () => void
  onRetry?: () => void
  onRepair?: () => void
  onRename: (name: string) => Promise<void>
}

/** Card row aligned with paired phone/desktop rows on Control This Mac. */
function EnvironmentDeviceRow({
  item,
  busy,
  actionsLocked = false,
  busyProgress,
  onConnect,
  onDisconnect,
  onForget,
  onUpgrade,
  onRetry,
  onRepair,
  onRename,
}: EnvironmentDeviceRowProps) {
  const { t } = useTranslation()
  const live = LIVE_STATES.includes(item.state)
  const blocked = item.state === 'blocked'
  const authBlocked = blocked && (item.blockReason === 'auth' || item.blockReason === 'revoked')
  // Trust boundary: Connect cannot clear this, and existing repair refuses a
  // changed fingerprint. Only Forget (then re-add) is an honest recovery path.
  const identityConflict = blocked && item.blockReason === 'identity_conflict'
  const subtitle =
    item.endpointProfiles[0]?.target ||
    item.endpointProfiles[0]?.label ||
    (item.platform ? `${item.platform.os}/${item.platform.arch}` : null)
  const busyLabel =
    busy && busyProgress
      ? busyProgress.phase === 'installing'
        ? busyProgress.step
        : busyProgress.phase
      : null
  const controlsDisabled = busy || actionsLocked
  // A dev desktop redeploys its own build whatever the versions say.
  const devRedeploy = useAppStore(s => s.appVariant) === 'dev' && canRedeployDevNode(item)

  return (
    <DeviceRow
      kind={channelForEnvironment(item) === 'ssh' ? 'server' : computerKind(item.platform?.os)}
      name={item.label}
      online={live}
      path={live ? item.activePath : null}
      status={identityConflict
        ? t('settings.environments.identityConflict', { defaultValue: 'Identity mismatch — forget and re-add' })
        : subtitle}
      statusTone={identityConflict ? 'error' : 'muted'}
      removeLabel={t('settings.environments.forget')}
      onRemove={onForget}
      removeDisabled={controlsDisabled}
      rename={{
        label: t('settings.environments.rename'),
        disabled: controlsDisabled,
        onSubmit: onRename,
      }}
      actions={(
        <>
          {busy ? (
            <span className="inline-flex size-7 items-center justify-center" title={busyLabel ?? undefined}>
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            </span>
          ) : actionsLocked ? null : (
            <>
              {live ? (
                <IconButton size="md" tooltip={t('settings.environments.disconnect')} onClick={onDisconnect}>
                  <Unplug />
                </IconButton>
              ) : authBlocked && onRepair ? (
                <IconButton
                  size="md"
                  tooltip={t('settings.environments.repairPairing', { defaultValue: 'Repair pairing' })}
                  onClick={onRepair}
                >
                  <RefreshCw />
                </IconButton>
              ) : identityConflict ? null : (
                <>
                  {item.state === 'backoff' && onRetry ? (
                    <IconButton
                      size="md"
                      tooltip={t('settings.environments.retryNow', { defaultValue: 'Retry' })}
                      onClick={onRetry}
                    >
                      <RefreshCw />
                    </IconButton>
                  ) : null}
                  <IconButton size="md" tooltip={t('settings.environments.connect')} onClick={onConnect}>
                    <Plug />
                  </IconButton>
                </>
              )}
              {devRedeploy ? (
                <IconButton
                  size="md"
                  tooltip={t('settings.environments.redeployDevNode')}
                  disabled={controlsDisabled}
                  onClick={onUpgrade}
                >
                  <CloudUpload />
                </IconButton>
              ) : item.nodeUpgrade?.canUpgradeOverSsh ? (
                <IconButton
                  size="md"
                  tooltip={busy ? t('settings.environments.upgradingNode') : t('settings.environments.upgradeNode')}
                  disabled={controlsDisabled}
                  onClick={onUpgrade}
                >
                  <ArrowUpCircle />
                </IconButton>
              ) : null}
            </>
          )}
        </>
      )}
    >
      {item.lastError && (
        <p
          className={cn(
            'mt-1.5 text-xs break-words',
            item.state === 'blocked' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {item.blockReason
            ? t(`settings.environments.blockReason.${item.blockReason}`, {
                defaultValue: item.blockReason,
              })
            : null}
          {item.blockReason ? ' — ' : ''}
          {isAccessPaused(item) ? t('settings.environments.accessOff') : item.lastError}
        </p>
      )}

      {item.credentialInMemoryOnly && (
        <p className="mt-1.5 text-xs text-destructive">
          {t('settings.environments.credentialInMemoryOnly')}
        </p>
      )}

      {item.nodeUpgrade && (
        <div className="mt-1.5 space-y-1.5">
          <p className="text-xs text-warning">
            {t('settings.environments.nodeOutdated', nodeUpgradeVersions(item.nodeUpgrade, t))}
          </p>
          {item.nodeUpgrade.canUpgradeOverSsh ? null : (
            <p className="text-xs text-muted-foreground">
              {t('settings.environments.nodeOutdatedManual')}
            </p>
          )}
        </div>
      )}

    </DeviceRow>
  )
}
