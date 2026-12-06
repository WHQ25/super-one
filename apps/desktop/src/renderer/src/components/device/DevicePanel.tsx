import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import type { DeviceDescriptor, DeviceState } from '@superone/shared/device'
import { formatDeviceId } from '@superone/shared/device'
import type { DeviceSetupOption } from '@superone/shared/device-setup'
import type { IosSimulatorDevice, IosSimulatorStatus } from '@superone/shared/ios-simulator'
import { Button } from '@superone/ui/components/ui/button'
import { devicesTakenByOtherInstances, useDeviceInstanceStore } from '@/stores/device-instances'
import { DeviceStage } from './DeviceStage'
import { useDeviceSetupChoice } from './DeviceSetupMenu'
import { labelKey } from './device-setup-copy'
import { pickDefaultDevice } from './device-default-selection'
import { useDeviceTabActions } from './device-tab-actions'
import { messageOf, notifyDevice, reportDeviceError } from './device-report'

interface DevicePanelProps {
  /**
   * The TAB, not the device and not the session. It survives the user picking a
   * different device in this panel, which is what keeps the dock tab in its place
   * instead of being removed and re-added on every switch.
   */
  instanceId: string
  /** `preview` / `overlay` reshape the stage around the device — see `DeviceStage`. */
  variant?: 'panel' | 'preview' | 'overlay'
}

export function DevicePanel({ instanceId, variant }: DevicePanelProps) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<IosSimulatorStatus | null>(null)
  const [devices, setDevices] = useState<DeviceDescriptor[]>([])
  const [setupOptions, setSetupOptions] = useState<DeviceSetupOption[]>([])
  const [sessionState, setSessionState] = useState<DeviceState | null>(null)
  // Which session this tab belongs to and what it is pointed at both live in the
  // instance store rather than here, because the OTHER tabs need to read them: a
  // second panel in the same session must not offer the device this one is on.
  const sessionId = useDeviceInstanceStore((state) => state.byId[instanceId]?.sessionId ?? '')
  const selectedDeviceId = useDeviceInstanceStore((state) => state.byId[instanceId]?.deviceId ?? '')
  const takenElsewhere = useDeviceInstanceStore(
    useShallow((state) => devicesTakenByOtherInstances(state.byId, instanceId)),
  )
  const point = useDeviceInstanceStore((state) => state.point)
  // One view, always the stage. Nothing boots until a device is chosen from the
  // header menu, so opening the panel still does not commandeer a simulator — it
  // just shows an empty stage with that menu instead of a page of its own.
  const [operation, setOperation] = useState<'loading' | 'booting' | null>('loading')

  // Read by `refresh`, which the mount effect depends on: taking either as a real
  // dependency there would re-run the panel-open restore pass on every device switch,
  // and the restore pass fights the user for which device is on screen.
  const selectedIdRef = useRef(selectedDeviceId)
  useEffect(() => { selectedIdRef.current = selectedDeviceId }, [selectedDeviceId])
  const takenRef = useRef(takenElsewhere)
  useEffect(() => { takenRef.current = takenElsewhere }, [takenElsewhere])

  /**
   * Point the panel at a device without starting it. Booting is always the user's
   * call, made on the device's own glass — so the only thing done silently here is
   * stepping into a device that is already up and unclaimed, which starts nothing.
   */
  const preview = useCallback(async (target: DeviceDescriptor | null) => {
    point(instanceId, target?.id ?? null)
    setSessionState(
      target?.running && !target.boundSessionId
        ? await window.environment.deviceBind(sessionId, target.id)
        : null,
    )
  }, [instanceId, point, sessionId])

  /**
   * `restore` is the panel-open pass. It is the only one allowed to reach for the
   * REMEMBERED device: a manual Refresh right after a deliberate Disconnect would
   * otherwise walk straight back onto the device the user just let go of. What is
   * already on screen survives either way — re-reading the list is how you pick up a
   * simulator Xcode just created or a phone that was just plugged in, and losing your
   * place for it would be absurd.
   */
  const loadDevices = useCallback(async (force: boolean, restore: boolean) => {
    try {
      // All three, always, and in parallel. The device list spans platforms, so it is
      // the answer to "is there anything to show"; the Xcode probe only explains an
      // EMPTY list on a Mac without one, and gating the list behind it would hide
      // every Android device on a machine that has no Xcode at all. The setup probe
      // answers the other question — what could be here and isn't — which is most
      // needed exactly when the list comes back empty.
      const [nextStatus, nextDevices, nextSetup] = await Promise.all([
        window.environment.iosSimulatorStatus(force),
        window.environment.deviceList(),
        // Advice is a nicety; a failed probe must not cost the user their devices.
        window.environment.deviceSetupOptions().catch(() => [] as DeviceSetupOption[]),
      ])
      setStatus(nextStatus)
      setDevices(nextDevices)
      setSetupOptions(nextSetup)

      // THIS tab's device, not any device the session holds. A session with two tabs
      // open holds two, and picking "whichever one is bound" would have both panels
      // race to draw the same one.
      const held = nextDevices.find((device) => device.id === selectedIdRef.current) ?? null
      if (held?.boundSessionId === sessionId) {
        setSessionState(await window.environment.deviceBind(sessionId, held.id))
        return
      }
      setSessionState(null)
      // Whatever is on screen stays on screen, as long as it still exists. Only an
      // empty panel reaches for a default, and only on open: showing a device is not
      // the same as taking it, so a shut-down one is merely drawn, with its own
      // Launch button.
      const opening = restore
        ? pickDefaultDevice(nextDevices, sessionId, takenRef.current)
        : null
      await preview(held ?? opening)
    } catch (cause) {
      reportDeviceError(messageOf(cause))
    } finally {
      setOperation(null)
    }
  }, [preview, sessionId])
  const refresh = useCallback(async (force = false, restore = false) => {
    setOperation('loading')
    await loadDevices(force, restore)
  }, [loadDevices])

  // The open pass shows loading from the first render; another panel identity starts it over.
  const [openPassFor, setOpenPassFor] = useState({ instanceId, sessionId })
  if (openPassFor.instanceId !== instanceId || openPassFor.sessionId !== sessionId) {
    setOpenPassFor({ instanceId, sessionId })
    setOperation('loading')
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loadDevices sets state only after awaiting the device list
    void loadDevices(false, true)
  }, [loadDevices])

  // Refresh lives on the dockview tab, not in this panel's header: it acts on the
  // device list rather than on the device, and the header's pixels belong to the
  // device. The tab only draws it while it is the active tab, so at rest it costs
  // nothing at all.
  const register = useDeviceTabActions((state) => state.register)
  const unregister = useDeviceTabActions((state) => state.unregister)
  const selectedDevice = useMemo(
    () => devices.find((device) => device.id === selectedDeviceId) ?? null,
    [devices, selectedDeviceId],
  )

  useEffect(() => {
    register(instanceId, {
      refresh: () => { void refresh(true) },
      busy: operation === 'loading',
      // Name and shape both, because the tab needs both and only this side has them.
      // A session can hold two devices at once, and two tabs each labelled "Device"
      // are two tabs the user has to click to tell apart.
      device: selectedDevice
        ? {
          name: selectedDevice.name,
          provider: selectedDevice.provider,
          kind: selectedDevice.kind,
        }
        : null,
    })
    return () => unregister(instanceId)
  }, [instanceId, operation, refresh, register, selectedDevice, unregister])

  /**
   * Menu pick. Whatever this session held is given up first — it keeps running, just
   * unowned — because otherwise the panel would show one device while the binding,
   * and so Disconnect and Shut Down, still pointed at another.
   */
  const select = useCallback(async (deviceId: string) => {
    if (deviceId === selectedDeviceId) return
    setOperation('loading')
    try {
      if (sessionState?.device) await window.environment.deviceDetach(sessionState.deviceId)
      setSessionState(null)
      const nextDevices = await window.environment.deviceList()
      setDevices(nextDevices)
      await preview(nextDevices.find((device) => device.id === deviceId) ?? null)
    } catch (cause) {
      reportDeviceError(messageOf(cause))
    } finally {
      setOperation(null)
    }
  }, [preview, selectedDeviceId, sessionState])

  const launch = useCallback(async (deviceId: string) => {
    // Drop the old state before the new device answers. `boot` rebinds the session
    // for us, but until it returns `sessionState` still describes the device being
    // left — and the stage would go on streaming and drawing chrome for it.
    if (deviceId !== selectedDeviceId) setSessionState(null)
    point(instanceId, deviceId)
    setOperation('booting')
    try {
      // `boot` binds the session to the device itself, so no separate bind call.
      const next = await window.environment.deviceBoot(sessionId, deviceId)
      setSessionState(next)
      setDevices(await window.environment.deviceList())
    } catch (cause) {
      reportDeviceError(messageOf(cause))
    } finally {
      setOperation(null)
    }
  }, [instanceId, point, selectedDeviceId, sessionId])

  /**
   * Both endings drop the binding, so both leave the stage empty with its device menu
   * ready. Detach leaves the device running and unowned; terminate takes it down.
   */
  const finish = useCallback(async (mode: 'detach' | 'terminate') => {
    const held = sessionState?.deviceId
    if (!held) return
    setOperation('loading')
    try {
      await (mode === 'detach'
        ? window.environment.deviceDetach(held)
        : window.environment.deviceShutdown(held))
      setSessionState(null)
      point(instanceId, null)
      setDevices(await window.environment.deviceList())
      notifyDevice(t(`activity.device.${mode === 'detach' ? 'detached' : 'terminated'}`))
    } catch (cause) {
      reportDeviceError(messageOf(cause))
    } finally {
      setOperation(null)
    }
  }, [instanceId, point, sessionState, t])

  // Also mounted here, not only inside the picker. The empty state below REPLACES the
  // whole stage — menu and all — and a machine with no platform at all is precisely
  // the one that needs to be told where to get one.
  const setup = useDeviceSetupChoice(useCallback((next: IosSimulatorDevice) => {
    void select(formatDeviceId('ios-sim', next.udid))
  }, [select]))

  // Only when the list is ALSO empty. On a Mac with no Xcode but an Android SDK the
  // panel has real devices to offer, and a page saying iOS is unavailable would be
  // both true and useless.
  if (status && !status.supported && devices.length === 0 && operation === null) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <AlertTriangle className="size-8 text-amber-500" />
          <h2 className="text-sm font-semibold">{t('activity.device.unsupportedTitle')}</h2>
          <p className="text-xs leading-5 text-muted-foreground">{status.error || t('activity.device.unsupportedDetail')}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {setupOptions.map((option) => (
              <Button
                key={option.kind}
                size="sm"
                variant="outline"
                onClick={() => setup.choose(option)}
              >
                {t(labelKey(option.kind))}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => { void refresh(true) }}>
              <RefreshCw data-icon />
              {t('activity.device.refresh')}
            </Button>
          </div>
        </div>
        {setup.dialogs}
      </div>
    )
  }

  return (
    <DeviceStage
      sessionId={sessionId}
      variant={variant}
      devices={devices}
      unavailableDeviceIds={takenElsewhere}
      device={selectedDevice}
      sessionState={sessionState}
      busy={operation !== null}
      // The very first pass, before simctl has answered at all. The stage draws a
      // blank device body around the message rather than a bare centred spinner.
      checking={operation === 'loading' && status === null}
      launching={operation === 'booting'}
      setupOptions={setupOptions}
      onSelectDevice={(deviceId) => { void select(deviceId) }}
      onLaunchDevice={(deviceId) => { void launch(deviceId) }}
      onDetach={() => { void finish('detach') }}
      onTerminate={() => { void finish('terminate') }}
    />
  )
}
