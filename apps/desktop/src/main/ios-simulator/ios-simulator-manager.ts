import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type {
  IosSimulatorCapture,
  IosSimulatorCaptureKind,
  IosSimulatorChrome,
  IosSimulatorCreateRequest,
  IosSimulatorDevice,
  IosSimulatorFoldPosition,
  IosSimulatorFoldState,
  IosSimulatorFrame,
  IosSimulatorHelperProbe,
  IosSimulatorInput,
  IosSimulatorInputResult,
  IosSimulatorOrientation,
  IosSimulatorPreviewQuality,
  IosSimulatorRuntimeOption,
  IosSimulatorSessionState,
  IosSimulatorStatus,
} from '@superone/shared/ios-simulator'
import {
  DEFAULT_IOS_SIMULATOR_PREVIEW_QUALITY,
  IOS_SIMULATOR_FOLD_FORM_ORIENTATION,
  IOS_SIMULATOR_FOLD_MAX_DEGREES,
  IOS_SIMULATOR_INPUT_ERROR,
  IOS_SIMULATOR_LAPTOP_MAX_DEGREES,
  IOS_SIMULATOR_LAPTOP_MIN_DEGREES,
  IOS_SIMULATOR_TENT_MAX_DEGREES,
  iosSimulatorFoldForm,
  iosSimulatorFoldPanel,
  isIosSimulatorTextTypeable,
  splitIosSimulatorText,
} from '@superone/shared/ios-simulator'
import type { IosSimulatorAccessibilityDump } from './a11y-tree'
import type {
  IosSimulatorFrameHash,
  IosSimulatorFrameOcr,
  IosSimulatorFrameOcrOptions,
  NativeFramePacket,
} from './helper-client'
import {
  SimctlCapture,
  type IosSimulatorCapturePort,
  type IosSimulatorRecording,
} from './capture'
import { captureFileName } from '../device/capture-path'
import { producerDir } from '../media/media-output-paths'
import { abandonZoneFile, reserveZoneFile, sealZoneFile } from '../environment/zone-delivery'
import { ensureZoneDir, type ZoneOwner } from '../environment/zone-owner'
import { currentCallOwner } from '../mcp/artifact-registry'
import { SimctlClient } from './simctl'
import type { IosSimulatorFoldLayout } from './device-chrome'
import type {
  IosSimulatorChromePort,
  IosSimulatorManagerOptions,
  IosSimulatorNativePort,
  IosSimulatorPort,
} from './ios-simulator-ports'
import log from '../logger'

export type { IosSimulatorChromePort, IosSimulatorNativePort, IosSimulatorPort } from './ios-simulator-ports'

/**
 * How long a full 0-180 sweep takes; a shorter move takes its share, so a hinge
 * dragged a few degrees at a time keeps up. SpringBoard needs a real sweep, never
 * zero; see FoldTool.m.
 */
const FOLD_SWEEP_MS = 600
const FOLD_MIN_SWEEP_MS = 120
const CLOSED: IosSimulatorFoldPosition = { hingeDegrees: 0, tent: false, laptop: false }
/**
 * A preview that dies in a tight loop is left stopped after this many reopens.
 * Each reopen costs a new encoder and up to a second before the next keyframe,
 * and a helper that cannot hold a socket would otherwise do that forever.
 * A frame that actually paints clears the count.
 */
const PREVIEW_RESTART_LIMIT = 3

interface NativeSession {
  udid: string
  client: IosSimulatorNativePort
}

interface RecordingSession {
  /**
   * The start is held as a promise, not a handle: a stop that lands before simctl
   * has announced itself still has to wait for the child so it can signal it.
   */
  flight: Promise<IosSimulatorRecording>
  capture: IosSimulatorCapture
}

interface PreviewStream {
  listeners: Set<(frame: IosSimulatorFrame) => void>
  sequence: number
  started: boolean
  preferredMode: 'native-framebuffer' | 'native-h264'
  activeMode: 'native-framebuffer' | 'native-h264'
  quality: IosSimulatorPreviewQuality
  /**
   * The H.264 config frame, kept so a listener that joins a running stream can be
   * handed one. Both the helper and the encoder send it exactly once, and a decoder
   * that never receives it is never configured — it just stays black.
   */
  lastConfigFrame: IosSimulatorFrame | null
}

const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

export class IosSimulatorManager {
  private readonly simctl: IosSimulatorPort
  private readonly capture: IosSimulatorCapturePort
  /** Explicit override; without one the owning session's zone is used per capture. */
  private readonly captureRoot: string | null
  private readonly chromeLoader: IosSimulatorChromePort | null
  private readonly helperProbe: () => Promise<IosSimulatorHelperProbe | null>
  private readonly nativeFactory: () => Promise<IosSimulatorNativePort>
  private readonly attachAttempts: number
  private readonly attachRetryMs: number
  /**
   * Device (udid) -> the session holding it. The single source of truth for ownership.
   *
   * One simulator belongs to at most one session; a session may hold several. Every
   * other map here is keyed by udid for the same reason: an attachment, a stream and
   * a recording belong to a DEVICE, not to whoever is watching it.
   */
  private readonly owners = new Map<string, string>()
  /**
   * udid -> whose zone the owning session's captures belong to, read from the
   * call scope at bind time. A capture the person takes from the panel runs in
   * no scope, and the zone still has to be marked for the node that bound.
   */
  private readonly zoneOwners = new Map<string, ZoneOwner | undefined>()

  /** udid -> the name the last listing saw. For messages only; see `withOwnership`. */
  private readonly deviceNames = new Map<string, string>()
  private readonly superOneBooted = new Set<string>()
  // Physical device orientation, independent of whether the app follows it. Kept
  // across a detach, rebind or panel remount; shutdown puts it back to portrait.
  private readonly orientations = new Map<string, IosSimulatorOrientation>()
  // Same reasoning, same lifetime: the guest keeps a keyboard plugged or unplugged
  // until something tells it otherwise, and the helper plugs one in on every attach.
  private readonly hardwareKeyboards = new Map<string, boolean>()
  // And again for a foldable's hinge, which no CoreSimulator call reports either.
  private readonly folds = new Map<string, IosSimulatorFoldPosition>()
  // Boot records every device closed, which is not a sweep. Only a sweep that
  // landed leaves a pose SpringBoard will keep, and only then do rotation events stop.
  private readonly hingePosed = new Set<string>()
  /** udid -> its device type's bundle. A device never changes type, so read once. */
  private readonly deviceTypeBundles = new Map<string, { identifier: string; bundlePath: string }>()
  /** udid -> its fold layout, null for a single-screen device. Settled before attach. */
  private readonly foldLayouts = new Map<string, IosSimulatorFoldLayout | null>()
  private readonly nativeSessions = new Map<string, NativeSession>()
  private readonly nativeFlights = new Map<string, Promise<NativeSession>>()
  private readonly streams = new Map<string, PreviewStream>()
  /** udid -> how many times the current preview has been reopened after an interruption. */
  private readonly previewRestarts = new Map<string, number>()
  // Start and stop must not interleave: both end up calling into one helper that
  // rejects a second `stream.start`, and a late stop would close the stream its
  // successor just opened.
  private readonly streamFlights = new Map<string, Promise<void>>()
  private readonly recordings = new Map<string, RecordingSession>()
  private readonly onStreamError: (udid: string, error: unknown) => void
  private readonly watchExternalSimulator: () => () => void
  /** Non-null exactly while the watcher is running, so it is started only once. */
  private stopExternalSimulatorWatch: (() => void) | null = null
  private readonly focusConfirmMs: number
  private readonly focusPollMs: number
  // Host-owned state changes reach the renderer through here. Without it a rotation
  // the agent asked for never left the main process, so the panel kept drawing the
  // device upright around a guest that had turned.
  private readonly stateListeners = new Set<(state: IosSimulatorSessionState) => void>()
  private statusFlight: Promise<IosSimulatorStatus> | null = null

  constructor(options: IosSimulatorManagerOptions) {
    this.simctl = options.simctl ?? new SimctlClient()
    this.capture = options.capture ?? new SimctlCapture()
    this.captureRoot = options.captureRoot ?? null
    this.chromeLoader = options.chrome ?? null
    this.helperProbe = options.helperProbe
    this.nativeFactory = options.nativeFactory
    this.attachAttempts = options.attachAttempts ?? 20
    this.attachRetryMs = options.attachRetryMs ?? 250
    this.onStreamError = options.onStreamError ?? (() => undefined)
    this.watchExternalSimulator = options.watchExternalSimulator ?? (() => () => undefined)
    this.focusConfirmMs = options.focusConfirmMs ?? 600
    this.focusPollMs = options.focusPollMs ?? 50
  }

  /**
   * Watch host-owned session state — the two readings CoreSimulator has no getter
   * for, orientation and hardware keyboard, which only this process knows.
   *
   * Everything else the panel shows is pulled on demand, but these change under the
   * renderer's feet whenever an agent drives the device, and a panel that missed the
   * change draws the shell at the wrong angle and maps the user's next touch with it.
   */
  onSessionState(listener: (state: IosSimulatorSessionState) => void): () => void {
    this.stateListeners.add(listener)
    return () => { this.stateListeners.delete(listener) }
  }

  status(force = false): Promise<IosSimulatorStatus> {
    if (!this.statusFlight || force) {
      this.statusFlight = Promise.all([
        this.simctl.status(),
        this.helperProbe().catch((error): IosSimulatorHelperProbe => ({
          protocolVersion: 0,
          developerDirectory: '',
          simulatorKitPath: null,
          capabilities: {
            coreSimulator: false,
            framebuffer: false,
            hid: false,
            rotation: false,
            accessibility: false,
            videoEncoder: false,
          },
          missingSymbols: [],
          error: error instanceof Error ? error.message : String(error),
        })),
      ]).then(([base, helper]) => ({
        ...base,
        previewMode: helper?.capabilities.videoEncoder
          ? 'native-h264' as const
          : 'native-framebuffer' as const,
        helper,
      }))
    }
    return this.statusFlight
  }

  async listDevices(): Promise<IosSimulatorDevice[]> {
    const devices = await this.simctl.listDevices()
    return devices.map((device) => this.withOwnership(device))
  }

  /**
   * Stamp host-owned facts onto a simctl row. Ownership lives here, not in simctl,
   * so a row read a moment before a binding changed has to be stamped again rather
   * than re-fetched — which is why the old value is dropped rather than spread over.
   */
  private withOwnership(device: IosSimulatorDevice): IosSimulatorDevice {
    const owner = this.owners.get(device.udid)
    // Recorded on the way past so a device can be NAMED without a second `simctl
    // list` — the agent's target resolution runs on every action and cannot afford
    // one. Only ever used in messages; nothing routes on it.
    this.deviceNames.set(device.udid, device.name)
    const { boundSessionId: _previous, ...rest } = device
    return {
      ...rest,
      ownedBySuperOne: this.superOneBooted.has(device.udid),
      ...(owner ? { boundSessionId: owner } : {}),
    }
  }

  listRuntimes(): Promise<IosSimulatorRuntimeOption[]> {
    return this.simctl.listRuntimes()
  }

  /**
   * Apple's artwork for a specific simulator, or null when Xcode does not ship
   * any — the panel then falls back to its CSS shell.
   */
  async chrome(udid: string): Promise<IosSimulatorChrome | null> {
    if (!this.chromeLoader) return null
    const type = await this.deviceTypeBundle(udid)
    if (!type) return null
    const layout = await this.foldLayoutOf(udid)
    const { xcodeVersion } = await this.status()
    // Each panel of a foldable wears its own chrome, so this follows the hinge.
    const screenId = layout ? this.foldPanel(udid, layout).screenId : null
    return this.chromeLoader.load(type.identifier, type.bundlePath, xcodeVersion, screenId)
  }

  private async deviceTypeBundle(udid: string): Promise<{ identifier: string; bundlePath: string } | null> {
    const known = this.deviceTypeBundles.get(udid)
    if (known) return known
    const device = (await this.simctl.listDevices()).find((entry) => entry.udid === udid)
    if (!device?.deviceTypeIdentifier) return null
    const bundlePath = (await this.simctl.listDeviceTypeBundles()).get(device.deviceTypeIdentifier)
    if (!bundlePath) return null
    const type = { identifier: device.deviceTypeIdentifier, bundlePath }
    this.deviceTypeBundles.set(udid, type)
    return type
  }

  /** Read once per device; a failure reads as single-screen rather than blocking attach. */
  private async foldLayoutOf(udid: string): Promise<IosSimulatorFoldLayout | null> {
    if (this.foldLayouts.has(udid)) return this.foldLayouts.get(udid)!
    const type = this.chromeLoader?.foldLayout ? await this.deviceTypeBundle(udid).catch(() => null) : null
    const layout = type ? await this.chromeLoader!.foldLayout!(type.identifier, type.bundlePath) : null
    this.foldLayouts.set(udid, layout)
    return layout
  }

  /** The screen a capture should read: the lit panel of a foldable, else simctl's default. */
  private async shownScreenId(udid: string): Promise<number | undefined> {
    const layout = await this.foldLayoutOf(udid)
    return layout ? this.foldPanel(udid, layout).screenId : undefined
  }

  private foldPanel(udid: string, layout: IosSimulatorFoldLayout): IosSimulatorFoldLayout['cover'] {
    return layout[iosSimulatorFoldPanel(this.folds.get(udid) ?? CLOSED)]
  }

  private foldState(udid: string, layout: IosSimulatorFoldLayout): IosSimulatorFoldState {
    const position = this.folds.get(udid) ?? CLOSED
    return {
      ...position,
      panel: iosSimulatorFoldPanel(position),
      panelRotation: this.foldPanel(udid, layout).panelRotation,
    }
  }

  /** Where a foldable's hinge was last moved to; null for a single-screen device. */
  async foldPosition(udid: string): Promise<IosSimulatorFoldPosition | null> {
    return await this.foldLayoutOf(udid) ? this.folds.get(udid) ?? CLOSED : null
  }

  /**
   * Move a foldable's hinge and show the panel the guest moves to.
   *
   * The guest is the only thing that can move the hinge, and it also decides which
   * panel paints: the cover while closed or standing as a tent, the inner panel once a
   * sweep leaves the cover. So the helper sweeps first and switches display after, and
   * the stream is reopened on the panel that is now lit.
   */
  async setFoldPosition(
    udid: string,
    target: IosSimulatorFoldPosition,
    /** Hold the device the form's own way even within one form: a named posture is a form, not an angle. */
    options: { hold?: boolean } = {},
  ): Promise<void> {
    if (!Number.isFinite(target.hingeDegrees) || target.hingeDegrees < 0 || target.hingeDegrees > 180) {
      throw new Error('The hinge angle must be between 0 and 180 degrees.')
    }
    if (target.tent !== (iosSimulatorFoldForm(target.hingeDegrees) === 'tent')) {
      throw new Error(`A tent is any opening from ${IOS_SIMULATOR_FOLD_MAX_DEGREES + 1} to ${IOS_SIMULATOR_TENT_MAX_DEGREES} degrees, and only those.`)
    }
    if (target.laptop !== (iosSimulatorFoldForm(target.hingeDegrees) === 'laptop')) {
      throw new Error(`A laptop is any opening from ${IOS_SIMULATOR_LAPTOP_MIN_DEGREES} to ${IOS_SIMULATOR_LAPTOP_MAX_DEGREES} degrees, and only those.`)
    }
    const layout = await this.foldLayoutOf(udid)
    if (!layout) {
      throw new Error(`UNSUPPORTED: ${this.nameOf(udid) ?? udid} is not a foldable simulator.`)
    }
    const native = await this.ensureNativeSession(udid)
    const panel = this.foldPanel(udid, layout)
    const current = this.folds.get(udid) ?? CLOSED
    const form = iosSimulatorFoldForm(target.hingeDegrees)
    const turned = (options.hold || form !== iosSimulatorFoldForm(current.hingeDegrees))
      && this.holdAs(udid, IOS_SIMULATOR_FOLD_FORM_ORIENTATION[form])
    // A sweep lands held the new way; a form reached without one is turned here.
    if (!await this.moveHinge(udid, native, layout, target) && turned) await this.applyHold(udid, native)
    // Only a panel swap changes what the stream reads; a move within one panel keeps it.
    if (this.foldPanel(udid, layout) !== panel) await this.startStream(udid, true)
    await this.publishSessionState(udid)
  }

  /** True when the guest has landed held the host's way. */
  private async moveHinge(
    udid: string,
    native: NativeSession,
    layout: IosSimulatorFoldLayout,
    target: IosSimulatorFoldPosition,
  ): Promise<boolean> {
    const known = this.folds.get(udid)
    const current = known ?? CLOSED
    // The guest's poses have no angle of their own (each reads half open), so a tent or
    // a laptop opened wider or narrower is the host's reading alone: the 3D body and the state.
    if ((current.tent && target.tent) || (current.laptop && target.laptop)) { this.folds.set(udid, target); return false }
    // Already there. An unknown hinge is never "there": it is what closing is for.
    if (known && !known.tent && !target.tent && known.hingeDegrees === target.hingeDegrees) return false
    // The guest swaps panels only when a sweep crosses its swap point, so a tent swept
    // straight to another open angle would keep its cover lit. Closing first crosses it,
    // still face down: turned upright at the tent's angle, the guest starts the
    // continuous panel swap that never finishes (see `Guest/FoldTool.m`).
    if (current.tent) {
      await this.sweepHinge(udid, native, layout, CLOSED, false)
      // Closed already shows the cover; landed face down, it is turned the way it is held.
      if (target.hingeDegrees === 0) { await this.applyHold(udid, native); return true }
    }
    await this.sweepHinge(udid, native, layout, target)
    return true
  }

  private async sweepHinge(
    udid: string,
    native: NativeSession,
    layout: IosSimulatorFoldLayout,
    target: IosSimulatorFoldPosition,
    /** Land held as `holdAs` settled; false keeps the guest's pose's own orientation. */
    held = true,
  ): Promise<void> {
    // A tent is stood up from closed, and the pose it sets puts the hinge at its angle.
    // From an open device the change to the tent is a panel swap that never finishes;
    // see `Guest/FoldTool.m`.
    const degrees = target.tent ? 0 : target.hingeDegrees
    const share = Math.abs(degrees - (this.folds.get(udid) ?? CLOSED).hingeDegrees) / 180
    const sweepMs = Math.max(FOLD_MIN_SWEEP_MS, Math.round(FOLD_SWEEP_MS * share))
    const screenId = layout[iosSimulatorFoldPanel(target)].screenId
    const pose = target.tent ? 'tent' : target.laptop ? 'laptop' : undefined
    // Held as `holdAs` settled: the sweep sets the guest's orientation, and so does a laptop's pose.
    await native.client.fold(degrees / 180, sweepMs, screenId, held ? this.orientations.get(udid) ?? 'portrait' : undefined, pose)
    this.folds.set(udid, target)
    this.hingePosed.add(udid)
  }

  /**
   * Hold the device the way a new form is held; true when that is a turn. The sweep
   * that follows lands held this way, whether or not the app on screen turns with it,
   * since this is how the device is held: a home screen that stays upright is then
   * drawn on its side, as it would be on a nightstand. Within one form the hinge
   * leaves alone whatever turn the user gave it.
   */
  private holdAs(udid: string, orientation: IosSimulatorOrientation): boolean {
    if ((this.orientations.get(udid) ?? 'portrait') === orientation) return false
    this.orientations.set(udid, orientation)
    return true
  }

  /**
   * Turn a swept foldable to how the host holds it.
   *
   * A sweep leaves a pose behind, and SpringBoard then ignores rotation events.
   * The pose it keeps is the sweep's own orientation, or a laptop's tabletop pose.
   * An open or closed device therefore sweeps again to the hinge it is already at:
   * a tabletop pose of 0 is rewritten back to portrait, which is why a turn at 180°
   * only sometimes landed. A tent stays face down. A device that has not been
   * swept, including one boot recorded closed, still turns from rotation events.
   */
  private async applyHold(udid: string, native: NativeSession): Promise<void> {
    const fold = this.folds.get(udid)
    if (!this.hingePosed.has(udid) || !fold || fold.tent) return
    if (fold.laptop) {
      await native.client.stand('laptop', this.orientations.get(udid) ?? 'portrait')
      return
    }
    const layout = await this.foldLayoutOf(udid)
    if (!layout) throw new Error(`${this.nameOf(udid) ?? udid} is not a foldable simulator.`)
    await this.sweepHinge(udid, native, layout, fold)
  }

  async createDevice(request: IosSimulatorCreateRequest): Promise<IosSimulatorDevice> {
    const udid = await this.simctl.create(request)
    // Read the row back rather than synthesising one: simctl fills in the runtime
    // name, availability, and state that the launcher renders.
    const created = (await this.listDevices()).find((device) => device.udid === udid)
    if (!created) throw new Error(`Simulator ${udid} was created but is not listed.`)
    return created
  }

  async bind(sessionId: string, udid: string): Promise<IosSimulatorSessionState> {
    const owner = this.owners.get(udid)
    if (owner && owner !== sessionId) {
      throw new Error(`Simulator ${udid} is already bound to session ${owner}.`)
    }
    const device = (await this.listDevices()).find((candidate) => candidate.udid === udid)
    if (!device) throw new Error(`Simulator ${udid} was not found.`)
    if (!device.available) throw new Error(device.availabilityError ?? `Simulator ${udid} is unavailable.`)

    // No "previous device" to give up: a session may hold several at once, so
    // letting one go is a decision its holder makes explicitly, through `detach`.
    this.owners.set(udid, sessionId)
    this.zoneOwners.set(udid, currentCallOwner())
    if (device.booted) await this.ensureNativeSession(udid)
    // The row read above, not a fresh one: nothing between here and there changes what
    // simctl would say about this device — attaching the helper does not boot it — and
    // the only field that DID change is the ownership this session just took.
    return this.announce(this.sessionStateFor(udid, this.withOwnership(device)))
  }

  async boot(sessionId: string, udid: string): Promise<IosSimulatorSessionState> {
    const before = (await this.listDevices()).find((candidate) => candidate.udid === udid)
    if (!before) throw new Error(`Simulator ${udid} was not found.`)
    await this.bind(sessionId, udid)
    if (!before.booted) {
      await this.powerOn(before)
      await this.ensureNativeSession(udid)
    }
    return this.announce(await this.getSessionState(udid))
  }

  /**
   * Turn a simulator on without taking it.
   *
   * Split out of `boot` because starting a device and being allowed to DRIVE it are
   * two different questions: the agent may boot one on its own, while the binding
   * that follows still has to be granted. Deliberately does none of what `bind` does
   * — no ownership, no helper attach — so a simulator powered on here is exactly what
   * a simulator the user started themselves is, plus an entry in `superOneBooted` so
   * shutdown still knows we are the ones who started it.
   */
  async power(udid: string): Promise<IosSimulatorDevice> {
    const device = (await this.listDevices()).find((candidate) => candidate.udid === udid)
    if (!device) throw new Error(`Simulator ${udid} was not found.`)
    if (!device.available) {
      throw new Error(device.availabilityError ?? `Simulator ${udid} is unavailable.`)
    }
    if (device.booted) return device
    await this.powerOn(device)
    // Re-read rather than patching `booted` in: the caller renders this row, and
    // simctl is the only thing that can say the device actually came up.
    return (await this.listDevices()).find((candidate) => candidate.udid === udid)
      ?? { ...device, booted: true }
  }

  /** The power half of `boot`, given a row `listDevices` just produced. */
  private async powerOn(device: IosSimulatorDevice): Promise<void> {
    if (device.booted) return
    await this.simctl.boot(device.udid)
    this.superOneBooted.add(device.udid)
    // A foldable boots closed, so its hinge is known without moving it.
    this.folds.set(device.udid, CLOSED)
    this.syncExternalSimulatorWatch()
  }

  /**
   * Closes the preview and gives the simulator up without stopping it. Ownership is
   * dropped too, so neither closing the panel nor quitting the app takes it down
   * later — it becomes an ordinary running simulator the launcher can attach to.
   */
  async detach(udid: string): Promise<IosSimulatorSessionState> {
    await this.teardownSession(udid)
    this.unbind(udid)
    this.superOneBooted.delete(udid)
    this.syncExternalSimulatorWatch()
    return this.announce(this.emptyState(udid))
  }

  /** Shuts the device down for real, whoever booted it, and unbinds the session. */
  async shutdown(udid: string): Promise<IosSimulatorSessionState> {
    await this.teardownSession(udid)
    await this.simctl.shutdown(udid)
    this.superOneBooted.delete(udid)
    this.syncExternalSimulatorWatch()
    this.forgetGuestState(udid)
    this.unbind(udid)
    return this.announce(this.emptyState(udid))
  }

  /** A shutdown puts the guest back upright, keyboard plugged in, hinge closed. */
  private forgetGuestState(udid: string): void {
    this.orientations.delete(udid)
    this.hardwareKeyboards.delete(udid)
    this.folds.delete(udid)
    this.hingePosed.delete(udid)
  }

  /** Whether this app booted the simulator, so `release` knows to stop it again. */
  bootedBySuperOne(udid: string): boolean {
    return this.superOneBooted.has(udid)
  }

  /** Put the device back the way it was found. See `DeviceSurface.release`. */
  async releaseDevice(udid: string): Promise<void> {
    await this.teardownSession(udid)
    this.unbind(udid)
    // Closing the panel puts the simulator back the way it was found: shut down
    // what we booted, leave an externally booted simulator running.
    if (this.superOneBooted.has(udid)) {
      this.superOneBooted.delete(udid)
      this.syncExternalSimulatorWatch()
      this.forgetGuestState(udid)
      await this.simctl.shutdown(udid)
    }
    this.announce(this.emptyState(udid))
  }

  /**
   * `devices` is an already-read catalog. `simctl list devices --json` is a process
   * spawn against CoreSimulatorService — a quarter of a second on an idle Mac — and a
   * caller that has just listed them (`device_list`, `device_request_control`) would
   * otherwise pay for a second identical one.
   */
  /**
   * Every simulator this session holds, in no particular order.
   *
   * Read off `owners` rather than a per-session index: ownership is the fact, and a
   * second structure alongside it is a second thing to get out of step.
   */
  devicesOf(sessionId: string): string[] {
    return [...this.owners].filter(([, owner]) => owner === sessionId).map(([udid]) => udid)
  }

  /**
   * The one simulator this session holds, when it holds exactly one.
   *
   * Null for none AND for several: with two in hand there is no default that is not
   * a guess, and guessing wrong means driving the wrong app.
   */
  /** The name the last listing saw for this simulator, if any. */
  nameOf(udid: string): string | null {
    return this.deviceNames.get(udid) ?? null
  }

  soleDeviceOf(sessionId: string): string | null {
    const held = this.devicesOf(sessionId)
    return held.length === 1 ? held[0]! : null
  }

  async getSessionState(
    udid: string,
    devices?: IosSimulatorDevice[],
  ): Promise<IosSimulatorSessionState> {
    if (!this.owners.has(udid)) return this.emptyState(udid)
    const catalog = devices ?? await this.listDevices()
    const device = catalog.find((candidate) => candidate.udid === udid) ?? null
    return this.sessionStateFor(udid, device)
  }

  /**
   * The same reading, from a device row the caller has ALREADY read.
   *
   * `simctl list devices --json` is a process spawn that talks to CoreSimulatorService
   * — a quarter of a second on an idle Mac and worse with a simulator running. `bind`
   * used to read the list for its own checks and then call `getSessionState`, which
   * read it again, so opening the panel cost three of these back to back before the
   * preview could show anything. Everything below this line is synchronous; the list
   * was the only reason the reading had to be awaited at all.
   */
  private sessionStateFor(
    udid: string,
    device: IosSimulatorDevice | null,
  ): IosSimulatorSessionState {
    const attachment = this.nativeSessions.get(udid)?.client.attachment
    const layout = this.foldLayouts.get(udid)
    return {
      udid,
      sessionId: this.owners.get(udid) ?? '',
      device,
      phase: device?.booted ? 'ready' : 'idle',
      previewMode: this.streams.get(udid)?.activeMode ?? 'native-h264',
      interactive: device?.booted === true && attachment?.inputAvailable === true,
      orientation: this.orientations.get(udid) ?? 'portrait',
      // The helper connects one on every attach, so an attachment with no entry of
      // its own has a keyboard plugged in.
      hardwareKeyboardConnected: this.hardwareKeyboards.get(udid) ?? true,
      hardwareKeyboardAvailable: attachment?.keyboardAvailable === true,
      ...(attachment
        ? { pixelWidth: attachment.pixelWidth, pixelHeight: attachment.pixelHeight }
        : {}),
      ...(layout ? { fold: this.foldState(udid, layout) } : {}),
      ...(!device?.booted ? { message: 'Boot the selected simulator to start the preview.' } : {}),
      ...(device?.booted && attachment?.inputError ? { message: attachment.inputError } : {}),
    }
  }

  /**
   * Raw input, as a PERSON produces it. `{type:'text'}` here is keystrokes.
   *
   * Deliberately not routed the way `enterText` routes: someone typing in the panel
   * with a Pinyin keyboard selected is typing Pinyin ON PURPOSE, and sending their
   * letters past the composer would take away the only way to type Chinese by hand.
   * Their keys should also reach a control that is not a text field at all.
   */
  async input(udid: string, input: IosSimulatorInput): Promise<IosSimulatorInputResult> {
    if (!this.owners.has(udid)) return { ok: false, error: `${udid} is not bound to a session.` }
    try {
      const native = await this.ensureNativeSession(udid)
      if (input.type === 'insertText') return this.insertText(udid, native, input)
      // Open, closed, and laptop holds are the sweep or the laptop pose. A rotation
      // event would be ignored, and failing it would skip the sweep that does land.
      if (input.type === 'rotate' && this.rotationFollowsHinge(udid)) {
        return this.settleHingeRotation(udid, native, input.orientation)
      }
      const result = await native.client.input(input)
      if (input.type === 'rotate') return this.settleRotation(udid, native, input.orientation, result)
      if (input.type === 'keyboard' && result.ok) {
        this.hardwareKeyboards.set(udid, input.connected)
        await this.publishSessionState(udid)
      }
      return result
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * Enter text the way an AGENT means it, choosing a channel per character class.
   *
   * Text goes through accessibility and control characters go through the keyboard.
   * The old rule sent anything short and ASCII as HID usage codes, which is the one
   * channel the guest's input method sits on: with Pinyin selected, `check` reached
   * the composer and arrived as `chee c k`, while Chinese — which HID cannot spell, so
   * it took the other path — was always correct. Nothing about that was a property of
   * the text; it was a property of the channel.
   *
   * Separate from `input` because the two callers want opposite things from the same
   * keystrokes: an agent asked for the string to end up in the field, a person at the
   * panel asked for the keys to be pressed. Only the first is a mistake to compose.
   *
   * Sent in order and awaited one at a time. Android measured that splitting a string
   * across two transports lets the second overtake the first (`hi 中文` landed as
   * `hi中文 `); here the accessibility write is a synchronous round trip to the guest,
   * so it has already been applied before the next segment is built.
   */
  async enterText(udid: string, text: string): Promise<IosSimulatorInputResult> {
    if (!this.owners.has(udid)) return { ok: false, error: `${udid} is not bound to a session.` }
    try {
      return await this.deliverText(udid, await this.ensureNativeSession(udid), text)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async deliverText(
    udid: string,
    native: NativeSession,
    text: string,
  ): Promise<IosSimulatorInputResult> {
    let result: IosSimulatorInputResult = { ok: true }
    for (const segment of splitIosSimulatorText(text)) {
      result = segment.kind === 'key'
        ? await native.client.input({ type: 'text', text: segment.text })
        : await this.insertText(udid, native, { type: 'insertText', text: segment.text })
      if (!result.ok) return result
    }
    return result
  }

  /**
   * Write text into the focused control, waiting out a focus that has not landed yet.
   *
   * Only `NOT_FOCUSED` is retried, and only `NOT_EDITABLE` falls back to the keyboard.
   * Those are opposite situations wearing the same shape: one is a race that a beat
   * later resolves itself, the other is a control that will never take a value. Before
   * the helper reported codes this had to be guessed from the message, and falling
   * back on the wrong one is worse than failing — HID accepts keystrokes with nothing
   * focused, so the text goes nowhere and the tool still reports success.
   */
  private async insertText(
    udid: string,
    native: NativeSession,
    input: Extract<IosSimulatorInput, { type: 'insertText' }>,
  ): Promise<IosSimulatorInputResult> {
    const deadline = Date.now() + this.focusConfirmMs
    let result = await native.client.input(input)
    while (!result.ok && result.code === IOS_SIMULATOR_INPUT_ERROR.NOT_FOCUSED) {
      if (Date.now() >= deadline) {
        return {
          ...result,
          error: 'No guest input is focused. If a tap or press earlier in this batch was '
            + 'meant to focus a field, the screen had not settled yet — split the batch, '
            + 'so the tap runs in one device_act and the typing in the next.',
        }
      }
      await delay(this.focusPollMs)
      result = await native.client.input(input)
    }
    if (result.ok || result.code !== IOS_SIMULATOR_INPUT_ERROR.NOT_EDITABLE) return result
    // Secure and custom controls commonly refuse AXValue while ordinary keystrokes
    // still work. Slower and exposed to the guest's input method, but a control that
    // can only be typed into must not become one that cannot be typed into at all.
    if (!isIosSimulatorTextTypeable(input.text)) return result
    const typed = await native.client.input({ type: 'text', text: input.text })
    if (!typed.ok) return typed
    // The keystrokes went out, but on a guest with a composing input method they are
    // not what arrives. Reported as a failure rather than a warning because there is
    // nowhere for a warning to go — `perform` returns void, so a caveat attached to a
    // success is a caveat nobody reads — and because silently mangled text is the
    // exact failure this whole path exists to stop.
    const composing = await this.composingKeyboardMode(udid)
    if (!composing) return typed
    return {
      ok: false,
      error: `That control refuses direct text, so it can only be typed into with `
        + `keystrokes — and this guest's keyboard is ${composing}, which composes `
        + 'keystrokes through its input method, so what landed in the field is probably '
        + 'not what was sent. Switch the simulator\'s keyboard to English '
        + '(Settings › General › Keyboard) and try again.',
    }
  }

  /**
   * The guest's current input mode, when it is one that composes keystrokes.
   *
   * Read off the guest's own preferences on disk — no guest interaction and no simctl
   * spawn. It is whatever cfprefsd last flushed rather than live state, which is why
   * it only ever annotates an answer and never decides one.
   */
  private async composingKeyboardMode(udid: string): Promise<string | null> {
    try {
      const raw = await readFile(join(
        homedir(), 'Library/Developer/CoreSimulator/Devices', udid,
        'data/Library/Preferences/com.apple.keyboard.preferences.plist',
      ))
      // Scanned rather than parsed: it is a binary plist, and the only thing wanted
      // from it is one ASCII run. This file holds the current and last-used modes and
      // not the installed list, so the first match is a mode the guest is actually on.
      const mode = /[a-z]{2}_[A-Za-z]+(?:-[A-Za-z]+)?@sw=[A-Za-z-]+/
        .exec(raw.toString('latin1'))?.[0]
      // A Roman layout passes keystrokes through untouched; every other one is a
      // candidate for eating them.
      return mode && !/^en[_-]/i.test(mode) ? mode : null
    } catch {
      return null
    }
  }

  /** A swept foldable whose hold is the hinge sweep or the laptop pose, not a rotation event. */
  private rotationFollowsHinge(udid: string): boolean {
    const fold = this.folds.get(udid)
    return this.hingePosed.has(udid) && fold !== undefined && !fold.tent
  }

  /**
   * Turn the 3D hold onto a swept device. The orientation is published only after
   * the sweep or the laptop pose lands, so a refusal puts the shell back.
   */
  private async settleHingeRotation(
    udid: string,
    native: NativeSession,
    orientation: IosSimulatorOrientation,
  ): Promise<IosSimulatorInputResult> {
    const previous = this.orientations.get(udid) ?? 'portrait'
    this.orientations.set(udid, orientation)
    let result: IosSimulatorInputResult = { ok: true }
    try {
      await this.applyHold(udid, native)
    } catch (error) {
      this.orientations.set(udid, previous)
      result = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    await this.publishSessionState(udid)
    return result
  }

  /**
   * Keep the device's physical turn when delivery succeeds. An app may lock its
   * content orientation; the unchanged framebuffer then turns with the shell.
   *
   * A tent still takes this path: its pose stays face down, and the rotation event
   * turns the shell. Every other swept form is `settleHingeRotation`.
   */
  private async settleRotation(
    udid: string,
    native: NativeSession,
    orientation: IosSimulatorOrientation,
    result: IosSimulatorInputResult,
  ): Promise<IosSimulatorInputResult> {
    if (result.ok) {
      this.orientations.set(udid, orientation)
      try {
        await this.applyHold(udid, native)
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    // Publish failures too, so an optimistic panel rolls back a failed delivery.
    await this.publishSessionState(udid)
    return result
  }

  /**
   * Hand the state back to the caller and tell every renderer about it at once.
   *
   * Lifecycle transitions used to answer only their caller, which was enough while
   * every bind and boot came from the panel that made the IPC call. `device_request_control`
   * broke that: the agent boots a device no renderer asked for, so a window with no
   * return value to read has no other way to learn it now has something to show.
   */
  private announce(state: IosSimulatorSessionState): IosSimulatorSessionState {
    for (const listener of this.stateListeners) listener(state)
    return state
  }

  private async publishSessionState(udid: string): Promise<void> {
    if (this.stateListeners.size === 0) return
    try {
      this.announce(await this.getSessionState(udid))
    } catch (error) {
      log.warn('[ios-simulator] could not publish session state', udid, error)
    }
  }

  /**
   * Read the guest's semantic tree.
   *
   * Unlike `input` this has no fallback path. A device whose accessibility channel
   * refused to bind cannot be observed semantically, and returning an empty tree
   * would read to a caller as "the screen is blank" rather than "I cannot see".
   */
  async accessibilityDump(
    udid: string,
    options: { maxDepth?: number; maxNodes?: number } = {},
  ): Promise<IosSimulatorAccessibilityDump> {
    const native = await this.requireNativeSession(udid)
    return native.client.dumpAccessibility(options)
  }

  /**
   * A perceptual fingerprint of what the screen shows right now.
   *
   * The second source for "did anything change", and the only one for an app with no
   * accessibility tree. Unlike `accessibilityDump` this cannot be refused by the
   * guest -- it reads the same pixels the user is looking at.
   */
  async frameHash(udid: string): Promise<IosSimulatorFrameHash> {
    const native = await this.requireNativeSession(udid)
    return native.client.frameHash()
  }

  /** Recognized text with boxes, for screens the accessibility tree does not describe. */
  async frameOcr(
    udid: string,
    options: IosSimulatorFrameOcrOptions,
  ): Promise<IosSimulatorFrameOcr> {
    const native = await this.requireNativeSession(udid)
    return native.client.frameOcr(options)
  }

  /**
   * Drive a control through accessibility rather than touch.
   *
   * `generation` is the dump the uid came from; the helper refuses a mismatch
   * instead of acting on whatever now occupies that slot.
   */
  async accessibilityPerform(
    udid: string,
    action: string,
    generation: number,
    uid: number,
  ): Promise<void> {
    const native = await this.requireNativeSession(udid)
    await native.client.performAccessibility(action, generation, uid)
  }

  private async requireNativeSession(udid: string) {
    if (!this.owners.has(udid)) throw new Error(`${udid} is not bound to a session.`)
    return this.ensureNativeSession(udid)
  }

  /** Writes a PNG of the device's own display, at its native resolution. */
  async screenshot(udid: string): Promise<IosSimulatorCapture> {
    const { deviceName } = await this.requireCaptureTarget(udid)
    const capture = this.captureFor(udid, deviceName, 'screenshot', 'png')
    try {
      await this.capture.screenshot(udid, capture.path, await this.shownScreenId(udid))
    } catch (error) {
      this.abandonCapture(udid, capture)
      throw error
    }
    this.sealCapture(udid, capture)
    return capture
  }

  isRecording(udid: string): boolean {
    return this.recordings.has(udid)
  }

  /** Resolves once simctl confirms the recording is running, not merely spawned. */
  async startRecording(udid: string): Promise<IosSimulatorCapture> {
    if (this.recordings.has(udid)) throw new Error('This simulator is already recording.')
    const { deviceName } = await this.requireCaptureTarget(udid)
    const capture = this.captureFor(udid, deviceName, 'video', 'mp4')
    const flight = this.shownScreenId(udid).then((screenId) => this.capture.startRecording(udid, capture.path, screenId))
    // Registered before the await so a stop arriving mid-start still finds it.
    this.recordings.set(udid, { flight, capture })
    try {
      await flight
    } catch (error) {
      this.recordings.delete(udid)
      this.abandonCapture(udid, capture)
      throw error
    }
    return capture
  }

  /** Returns the finished file, or null when this session was not recording. */
  async stopRecording(udid: string): Promise<IosSimulatorCapture | null> {
    const current = this.recordings.get(udid)
    if (!current) return null
    this.recordings.delete(udid)
    // A start that already failed has nothing to signal, and its rejection was
    // reported to whoever pressed record — and its reservation given back.
    const recording = await current.flight.catch(() => null)
    if (!recording) return null
    try {
      await recording.stop()
    } catch (error) {
      this.abandonCapture(udid, current.capture)
      throw error
    }
    this.sealCapture(udid, current.capture)
    return current.capture
  }

  /** A control request needs a current keyframe even when the guest is static. */
  subscribePreview(udid: string, listener: (frame: IosSimulatorFrame) => void): () => void {
    return this.subscribe(udid, listener, 'native-h264', DEFAULT_IOS_SIMULATOR_PREVIEW_QUALITY, true)
  }

  subscribe(
    udid: string,
    listener: (frame: IosSimulatorFrame) => void,
    preferredMode: 'native-framebuffer' | 'native-h264' = 'native-h264',
    quality: IosSimulatorPreviewQuality = DEFAULT_IOS_SIMULATOR_PREVIEW_QUALITY,
    fresh = false,
  ): () => void {
    let stream = this.streams.get(udid)
    if (!stream) {
      stream = {
        listeners: new Set(), sequence: 0, started: false,
        preferredMode, activeMode: preferredMode, quality, lastConfigFrame: null,
      }
      this.streams.set(udid, stream)
    }
    stream.listeners.add(listener)
    // Joining a stream that is already running: the config frame went out before
    // this listener existed, and the helper will not send another until the stream
    // is torn down and reopened. Replaying it is the only way a second window's
    // decoder ever gets configured.
    if (!fresh && stream.lastConfigFrame) listener(stream.lastConfigFrame)
    void this.startStream(udid, fresh)
    return () => {
      const current = this.streams.get(udid)
      current?.listeners.delete(listener)
      if (current?.listeners.size === 0) void this.stopStream(udid, false)
    }
  }

  async dispose(): Promise<void> {
    await Promise.allSettled([...this.recordings.keys()].map((id) => this.stopRecording(id)))
    for (const udid of [...this.streams.keys()]) await this.stopStream(udid)
    await Promise.allSettled([...this.nativeSessions.keys()].map((id) => this.disposeNativeSession(id)))
    await Promise.allSettled([...this.superOneBooted].map((udid) => this.simctl.shutdown(udid)))
    this.superOneBooted.clear()
    this.syncExternalSimulatorWatch()
    this.owners.clear()
  }

  /**
   * Run the external-Simulator watcher exactly while this app owns a device it booted.
   *
   * Keyed on `superOneBooted` rather than on bindings: a simulator the USER already
   * had running is one they were plausibly watching in Simulator.app on purpose, and
   * taking over its preview here is not a reason to pull their window out from under
   * them. Idempotent, so every caller can just say "resync" after touching the ledger.
   */
  private syncExternalSimulatorWatch(): void {
    const wanted = this.superOneBooted.size > 0
    if (wanted === (this.stopExternalSimulatorWatch !== null)) return
    if (wanted) {
      this.stopExternalSimulatorWatch = this.watchExternalSimulator()
      return
    }
    this.stopExternalSimulatorWatch?.()
    this.stopExternalSimulatorWatch = null
  }

  /**
   * Everything this session holds on the device, released in the one order that
   * works: simctl can only finalise a movie while the device it reads from is still
   * up, and a stream left marked `started` would never reopen on whatever comes
   * next. Every caller that lets go of a binding goes through here.
   */
  private async teardownSession(udid: string): Promise<void> {
    await this.stopRecording(udid)
    await this.stopStream(udid)
    await this.disposeNativeSession(udid)
  }

  private async requireCaptureTarget(udid: string): Promise<{ udid: string; deviceName: string }> {
    if (!this.owners.has(udid)) throw new Error(`${udid} is not bound to a session.`)
    const device = (await this.listDevices()).find((entry) => entry.udid === udid)
    if (!device?.booted) throw new Error('The simulator is not running.')
    return { udid, deviceName: device.name }
  }

  /**
   * Where a capture lands. Filed under the DEVICE, not the session that took it:
   * a session may hold several devices, and their screenshots in one folder could
   * not be told apart.
   *
   * The root is the owning session's sync zone, so a remote agent can read the
   * path the tool reply gives it (`docs/architecture/session-sync-zone.md` §6).
   * `owners` is the ownership fact already, so the session is read from there
   * rather than threaded through every capture call; an injected `captureRoot`
   * (tests, the manual live harness) still wins.
   */
  private captureFor(
    udid: string,
    deviceName: string,
    kind: IosSimulatorCaptureKind,
    extension: string,
  ): IosSimulatorCapture {
    const fileName = captureFileName(deviceName, extension, new Date())
    if (this.captureRoot) return { kind, fileName, path: join(this.captureRoot, udid, fileName) }
    const sessionId = this.owners.get(udid) ?? null
    const root = join(producerDir(sessionId, 'ios-simulator'), udid)
    // Created here, with the owner recorded at bind, because the capture port
    // creating it later runs in whatever scope the caller has — none, from
    // the panel — and an unknown owner marks nothing.
    ensureZoneDir(root, this.zoneOwners.get(udid))
    const path = join(root, fileName)
    // Spoken for before simctl opens it: the recorder fills the file over the
    // whole recording, and a mirror in that window must find it owned rather
    // than prunable. The destination is the one recorded at bind, since the
    // panel calls from no scope at all; a refusal is the capture's failure.
    if (sessionId) reserveZoneFile({ sessionId, path, origin: 'produced', ...this.captureDestination(udid) })
    return { kind, fileName, path }
  }

  private captureDestination(udid: string): { connectionId?: ZoneOwner } {
    const owner = this.zoneOwners.get(udid)
    return owner === undefined ? {} : { connectionId: owner }
  }

  /** The bytes are in: the capture is a delivery from here on. */
  private sealCapture(udid: string, capture: IosSimulatorCapture): void {
    const sessionId = this.owners.get(udid)
    if (!sessionId || this.captureRoot) return
    sealZoneFile({ sessionId, path: capture.path, origin: 'produced', ...this.captureDestination(udid) })
  }

  /** The capture is not going to exist: give the reservation back. */
  private abandonCapture(udid: string, capture: IosSimulatorCapture): void {
    const sessionId = this.owners.get(udid)
    if (sessionId) abandonZoneFile(sessionId, capture.path)
  }

  private unbind(udid: string): void {
    this.owners.delete(udid)
    this.zoneOwners.delete(udid)
  }

  /** Serialises every open/close for one session behind the previous one. */
  private queueStreamWork(udid: string, work: () => Promise<void>): Promise<void> {
    const previous = this.streamFlights.get(udid) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    this.streamFlights.set(udid, next)
    void next.catch(() => undefined).then(() => {
      if (this.streamFlights.get(udid) === next) this.streamFlights.delete(udid)
    })
    return next
  }

  private async ensureNativeSession(udid: string): Promise<NativeSession> {
    const existing = this.nativeSessions.get(udid)
    // `alive` and not just the udid: a helper that exited left this session holding a
    // runtime that answers every request with "HID input is unavailable", and without
    // this check the only way out was for the user to hit Refresh.
    if (existing?.udid === udid && existing.client.alive) return existing
    const inflight = this.nativeFlights.get(udid)
    if (inflight) return inflight
    // The dead helper took its frame stream with it. Clearing `started` is what lets
    // the reopen below reach `startFrames` again, and the cached config frame
    // describes an encoder that no longer exists.
    const crashed = existing !== undefined && !existing.client.alive
    if (crashed) {
      const stream = this.streams.get(udid)
      if (stream) {
        stream.started = false
        stream.lastConfigFrame = null
      }
    }
    const flight = (async () => {
      if (existing) await this.disposeNativeSession(udid)
      const layout = await this.foldLayoutOf(udid)
      const client = await this.nativeFactory()
      client.watchExit?.((error) => this.onHelperExit(udid, error))
      client.watchFrameStream?.((reason) => this.onFrameSocketClosed(udid, reason))
      let lastError: unknown
      for (let attempt = 0; attempt < this.attachAttempts; attempt++) {
        try {
          await client.attach(udid, layout ? this.foldPanel(udid, layout).screenId : undefined)
          const session = { udid, client }
          // A foldable this app did not boot may have been left open: the hinge has no
          // getter, and the cover it attached to would then stay black. Closing it is
          // the one state the host can be sure of afterwards.
          if (layout && !this.folds.has(udid)) await this.moveHinge(udid, session, layout, CLOSED)
          this.nativeSessions.set(udid, session)
          return session
        } catch (error) {
          lastError = error
          if (attempt + 1 < this.attachAttempts) await delay(this.attachRetryMs)
        }
      }
      await client.dispose()
      throw lastError instanceof Error ? lastError : new Error('Could not attach the native iOS helper.')
    })().finally(() => this.nativeFlights.delete(udid))
    this.nativeFlights.set(udid, flight)
    // Queued after the rebuild rather than inside it: `openStream` awaits this very
    // flight, so starting it from within would have it wait on itself.
    if (crashed) void flight.then(() => this.startStream(udid), () => undefined)
    return flight
  }

  private startStream(udid: string, fresh = false): Promise<void> {
    return this.queueStreamWork(udid, () => this.openStream(udid, fresh))
  }

  private async openStream(udid: string, fresh = false, retry = true): Promise<void> {
    const stream = this.streams.get(udid)
    if (!stream || !this.owners.has(udid) || stream.listeners.size === 0) return
    if (!fresh && stream.started && this.nativeSessions.get(udid)?.client.alive) return
    try {
      if (fresh && stream.started) {
        await this.nativeSessions.get(udid)?.client.closeFrames()
        stream.started = false
        stream.lastConfigFrame = null
      }
      const native = await this.ensureNativeSession(udid)
      if (!this.streams.has(udid)) return
      const info = await native.client.startFrames(
        stream.preferredMode,
        stream.quality,
        (frame) => this.emitFrame(udid, frame),
      )
      if (this.streams.get(udid) !== stream || stream.listeners.size === 0) {
        await native.client.closeFrames()
        return
      }
      stream.activeMode = info.codec === 'h264' ? 'native-h264' : 'native-framebuffer'
      stream.started = true
    } catch (error) {
      // Swallowing this used to strand the panel on its loading spinner with no
      // trace anywhere: the stream simply never produced a frame.
      stream.started = false
      this.onStreamError(udid, error)
      // A live process can hold an invalid display. Reattach once instead of
      // retrying stream.start forever against the same cached native session.
      if (retry) {
        stream.lastConfigFrame = null
        await this.disposeNativeSession(udid)
        await this.openStream(udid, false, false)
      }
    }
  }

  private emitFrame(udid: string, packet: NativeFramePacket): void {
    const stream = this.streams.get(udid)
    if (!stream) return
    // The negotiated size, not the attachment size: a scaled preview encodes
    // smaller than the device's framebuffer, and this is what configures the decoder.
    const negotiated = this.nativeSessions.get(udid)?.client.streamInfo
    const codecConfig = packet.kind === 'h264-config'
    const codec = codecConfig ? packet.data.toString('utf8') : undefined
    const frame: IosSimulatorFrame = {
      deviceId: udid,
      sequence: ++stream.sequence,
      timestampMs: Math.floor(packet.timestampUs / 1_000),
      timestampUs: packet.timestampUs,
      mimeType: packet.kind === 'png' ? 'image/png' : 'video/avc',
      keyframe: packet.keyframe,
      codecConfig,
      ...(codec ? { codec } : {}),
      ...(codecConfig && negotiated ? {
        codedWidth: negotiated.pixelWidth,
        codedHeight: negotiated.pixelHeight,
      } : {}),
      // A view, not a copy: the parser hands every record its own exactly-sized,
      // unpooled buffer, so structured clone has nothing to copy but the payload
      // and the 16 header bytes in front of it.
      data: codecConfig
        ? new Uint8Array()
        : new Uint8Array(packet.data.buffer, packet.data.byteOffset, packet.data.byteLength),
    }
    if (codecConfig) stream.lastConfigFrame = frame
    else this.previewRestarts.delete(udid)
    for (const callback of stream.listeners) callback(frame)
  }

  /**
   * The helper process is gone. Rebuilding waits on the next `ensureNativeSession`,
   * which nothing calls until the next tap, so a panel that is only watching stays
   * on the last frame. This is that call.
   */
  private onHelperExit(udid: string, error: Error): void {
    this.reopenPreview(udid, `helper exited: ${error.message}`, false)
  }

  /**
   * Frames stopped and the process did not. A dead process closes the socket too;
   * that close is ignored so the exit path is the one that rebuilds.
   */
  private onFrameSocketClosed(udid: string, reason: string): void {
    if (this.nativeSessions.get(udid)?.client.alive === false) return
    this.reopenPreview(udid, reason, true)
  }

  private reopenPreview(udid: string, reason: string, recycleFrames: boolean): void {
    if (!this.owners.has(udid)) return
    const stream = this.streams.get(udid)
    if (!stream || stream.listeners.size === 0) {
      log.warn('[ios-simulator] preview stream interrupted', udid, reason)
      return
    }
    const count = this.previewRestarts.get(udid) ?? 0
    if (count > PREVIEW_RESTART_LIMIT) return
    if (count === PREVIEW_RESTART_LIMIT) {
      this.previewRestarts.set(udid, count + 1)
      stream.started = false
      stream.lastConfigFrame = null
      log.warn('[ios-simulator] preview stream left stopped after repeated interruptions', udid, reason)
      this.onStreamError(udid, new Error(reason))
      return
    }
    this.previewRestarts.set(udid, count + 1)
    log.warn('[ios-simulator] preview stream interrupted', udid, reason)
    stream.lastConfigFrame = null
    // Leave `started` set when the process is still up, so the reopen closes the
    // old socket before `stream.start`. A dead process skips that and is rebuilt.
    if (!recycleFrames) stream.started = false
    void this.startStream(udid, recycleFrames)
  }

  /**
   * `force` distinguishes the two callers: unbinding always tears the stream down,
   * whereas the last unsubscribe only asks for it, because a remount can re-subscribe
   * before the request reaches the front of the queue.
   */
  private stopStream(udid: string, force = true): Promise<void> {
    return this.queueStreamWork(udid, () => this.closeStream(udid, force))
  }

  private async closeStream(udid: string, force: boolean): Promise<void> {
    const stream = this.streams.get(udid)
    if (!stream) return
    if (!force && stream.listeners.size > 0) return
    this.streams.delete(udid)
    this.previewRestarts.delete(udid)
    stream.listeners.clear()
    await this.nativeSessions.get(udid)?.client.closeFrames()
  }

  private async disposeNativeSession(udid: string): Promise<void> {
    const inflight = this.nativeFlights.get(udid)
    if (inflight) await inflight.catch(() => undefined)
    const native = this.nativeSessions.get(udid)
    this.nativeSessions.delete(udid)
    await native?.client.dispose()
  }

  private emptyState(udid: string): IosSimulatorSessionState {
    return {
      udid,
      sessionId: this.owners.get(udid) ?? '',
      device: null,
      phase: 'idle',
      previewMode: 'native-h264',
      interactive: false,
      orientation: 'portrait',
      hardwareKeyboardConnected: true,
      hardwareKeyboardAvailable: false,
      message: 'Select a simulator to begin.',
    }
  }
}
