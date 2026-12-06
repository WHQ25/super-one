import type { ReactNode } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronLeft, Circle, Home, Keyboard, KeyboardOff, Loader2, LockKeyhole, Play, Plug, Power, RotateCcw, RotateCw, Smartphone, Square, Unplug, Volume1, Volume2 } from 'lucide-react'
import type {
  DeviceDescriptor,
  DeviceOrientation,
  DeviceState,
} from '@superone/shared/device'
import type { DeviceSetupOption } from '@superone/shared/device-setup'
import {
  IOS_SIMULATOR_FOLD_FORM_ORIENTATION,
  iosSimulatorFoldAt,
  iosSimulatorFoldForm,
  iosSimulatorFoldPanel,
  type IosSimulatorChrome,
  type IosSimulatorFoldState,
  type IosSimulatorPreviewQuality,
} from '@superone/shared/ios-simulator'
import {
  parseDeviceId,
  DEVICE_CAPABILITIES,
  deviceRecordingMaxDurationMs,
  stepDeviceOrientation,
} from '@superone/shared/device'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Tabs, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { cn } from '@superone/ui/lib/utils'
import { DeviceBareScreen, deviceScreenAspect } from './DeviceBareScreen'
import { DeviceCaptureControls } from './DeviceCaptureControls'
import { DeviceEnvironmentControls } from './DeviceEnvironmentControls'
import { DeviceHingeControl } from './DeviceHingeControl'
import { DevicePreviewMenu } from './DevicePreviewMenu'
import { IosSimulatorDeviceChrome } from './ios/IosSimulatorDeviceChrome'
import { DeviceMenu } from './DeviceMenu'
import { DeviceModelView, type DeviceModelColors } from './DeviceModelView'
import {
  deviceModelKey,
  readDeviceBodyColor,
  readDeviceView3d,
  useDeviceModelAvailable,
  writeDeviceBodyColor,
  writeDeviceView3d,
} from './device-3d'
import type { DeviceFrameProjector } from './device-input'
import { DeviceTouchPointer, useDeviceTouchPointer } from './DeviceTouchPointer'
import { deviceLayoutRotation } from './device-layout-rotation'
import { readPreviewQuality, writePreviewQuality } from './device-preview-quality'
import { attachDeviceSurface, onDeviceSurfaceFrame } from './device-surface'
import { useDeviceInput } from './use-device-input'

/** Every hardware key either platform's toolbar can offer. */
type HardwareButton =
  | 'home' | 'lock' | 'side' | 'volume-up' | 'volume-down'
  | 'back' | 'app-switch'

/**
 * Apple's shipped device artwork where the local Xcode has it, and the bare glass
 * where it does not — which on Android is always, since there is no DeviceKit
 * equivalent to ship. Nothing is drawn in between: a hand-made body would be a guess
 * at the one thing a real device is recognised by.
 */
function DeviceShell({
  chrome,
  device,
  ...shell
}: {
  chrome: IosSimulatorChrome | null
  device: DeviceDescriptor | null
  ref?: React.Ref<HTMLDivElement>
  onButton?: (button: HardwareButton) => void
  children: React.ReactNode
}) {
  if (chrome) return <IosSimulatorDeviceChrome chrome={chrome} {...shell} />
  const { onButton: _unused, ...rest } = shell
  return <DeviceBareScreen device={device} {...rest} />
}

/**
 * The hardware keys the toolbar can offer, in the order a phone carries them.
 *
 * Apple's artwork makes most of these pressable on the body itself, so the toolbar
 * only draws the ones this device's shell does NOT already carry -- otherwise every
 * key would appear twice. It cannot be dropped outright: the drawn fallback shell's
 * side buttons are decoration, and most models ship no artwork at all (every iPad,
 * every Apple TV, iPhone 11-14, SE), so on those the toolbar is the only way in.
 * `home` in particular is never in the artwork -- chrome.json stopped listing it
 * once the home button stopped existing -- so it survives on every modern phone.
 */
interface HardwareKey {
  input: HardwareButton
  icon: typeof Home
  /** Key under `activity.device`. */
  label: string
}

/**
 * The longest a fold's blur waits for the new panel's first frame. The helper encodes
 * a keyframe at least every second, so past this the stream itself has stalled.
 */
const FOLD_SWAP_MAX_MS = 2_500
/** The least a swap stays blurred, so it reads as a transition rather than a flicker. */
const FOLD_SWAP_HOLD_MS = 400

const IOS_HARDWARE_KEYS = [
  { input: 'home', icon: Home, label: 'home' },
  { input: 'lock', icon: LockKeyhole, label: 'lock' },
  { input: 'volume-down', icon: Volume1, label: 'volumeDown' },
  { input: 'volume-up', icon: Volume2, label: 'volumeUp' },
] as const satisfies readonly HardwareKey[]

/**
 * Android's navigation trio, in the order the system bar draws it.
 *
 * Back and Recents have no iOS counterpart and are not optional there the way a
 * home button is: gesture navigation hides the bar, so on a modern handset these
 * three buttons are the only way to leave an app at all.
 */
const ANDROID_HARDWARE_KEYS = [
  { input: 'back', icon: ChevronLeft, label: 'back' },
  { input: 'home', icon: Circle, label: 'home' },
  { input: 'app-switch', icon: Square, label: 'appSwitch' },
  { input: 'lock', icon: LockKeyhole, label: 'lock' },
  { input: 'volume-down', icon: Volume1, label: 'volumeDown' },
  { input: 'volume-up', icon: Volume2, label: 'volumeUp' },
] as const satisfies readonly HardwareKey[]

function deviceLabel(device: DeviceDescriptor): string {
  return `${device.name} · ${device.platformVersion}`
}

/**
 * The glass, whenever the guest is not painting it: black, at the right proportions,
 * holding whatever the panel has to say. Drawing the body first and filling it second
 * is what keeps the panel from jumping between a line of centred text and a phone —
 * from the environment probe onward there is always a device on screen, it is just
 * not on yet.
 */
function DeviceScreen({ aspect, children }: { aspect?: number; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex max-h-full max-w-full flex-col items-center justify-center gap-3 bg-black text-center',
        // Mirrors the canvas it stands in for: the artwork shell hands over an exact
        // rect, the drawn shell takes its width from what sits in the glass.
        aspect ? 'h-full' : 'size-full',
      )}
      {...(aspect ? { style: { aspectRatio: aspect } } : {})}
    >
      {children}
    </div>
  )
}

/** Progress, on the glass. White at low alpha — `muted-foreground` vanishes on black. */
function GlassNote({ label }: { label?: string }) {
  return (
    <>
      <Loader2 className="size-7 animate-spin text-white/40" />
      {label && <span className="max-w-[80%] text-xs text-white/50">{label}</span>}
    </>
  )
}

function LaunchButton({
  running,
  disabled,
  label,
  message,
  onLaunch,
}: {
  running: boolean
  disabled: boolean
  label: string
  message: string | null
  onLaunch: () => void
}) {
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={onLaunch}
        className={cn(
          'flex size-14 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white',
          'transition-colors hover:bg-white/25 disabled:pointer-events-none disabled:opacity-40',
        )}
      >
        {/* No optical nudge here: lucide's `Play` is already off-centre on purpose —
            its polygon runs 6→20 in a 24 box, so the glyph sits 1px right of the icon
            box, which is the correction a right-pointing triangle wants. Adding
            `translate-x-0.5` on top applied it twice, for a measured 3px drift. */}
        {running ? <Plug className="size-6" /> : <Play className="size-6" />}
      </button>
      {message && <span className="max-w-[80%] text-xs text-white/50">{message}</span>}
    </>
  )
}

/** The same note, laid over a canvas that has not painted its first frame yet. */
function GlassOverlay({ label }: { label: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black">
      <GlassNote label={label} />
    </div>
  )
}

interface DeviceStageProps {
  sessionId: string
  /** The whole catalog, for the header's device menu. */
  devices: DeviceDescriptor[]
  /** Devices another tab is already on, greyed out in the menu. See `DeviceMenu`. */
  unavailableDeviceIds?: readonly string[]
  device: DeviceDescriptor | null
  sessionState: DeviceState | null
  busy: boolean
  /** True while the local Xcode / simctl probe is still out, before any device is known. */
  checking: boolean
  /** True while a chosen device is booting, so the stage can say so instead of going blank. */
  launching: boolean
  /** Every way a device could still be added — see `DeviceMenu`. */
  setupOptions?: readonly DeviceSetupOption[]
  /**
   * `preview` is the floating picture-in-picture: the device body and its glass, with
   * no header, no toolbar, no gutter and no input. Everything this drops is a control,
   * and the preview is not a place to operate the device from — it is a place to see
   * it from, which is why the box around it is the device's own outline.
   *
   * `overlay` is that preview expanded: the device becomes operable and the toolbar
   * comes back, but as a bar the width of the device rather than of the window, and
   * the header stays gone. What the header carried is management — pick a device,
   * change quality, disconnect, shut down — which belongs to the Activity panel; the
   * overlay is for working the device that is already in front of you.
   */
  variant?: 'panel' | 'preview' | 'overlay'
  /** Points the panel at another device. Draws it; does not start it. */
  onSelectDevice: (deviceId: string) => void
  /** Boots the drawn device, or attaches to it when it is already running. */
  onLaunchDevice: (deviceId: string) => void
  /** Closes the preview and leaves the simulator running. */
  onDetach: () => void
  /** Shuts the simulator down for real. */
  onTerminate: () => void
}

/**
 * The panel itself: the device menu in the header, the framebuffer canvas, the
 * hardware-button toolbar, and the input pipeline bound to them. It is the only view
 * — with nothing bound it shows the same menu over an empty stage rather than handing
 * off to a launcher page. Mounting opens the frame stream and unmounting closes it,
 * so a torn-down panel cannot leave a renderer drawing into a detached canvas.
 */
export function DeviceStage({
  sessionId,
  devices,
  unavailableDeviceIds,
  device,
  sessionState,
  busy,
  checking,
  launching,
  setupOptions,
  onSelectDevice,
  onLaunchDevice,
  onDetach,
  onTerminate,
  variant = 'panel',
}: DeviceStageProps) {
  const { t } = useTranslation()
  const preview = variant === 'preview'
  const overlay = variant === 'overlay'
  const [hasFrame, setHasFrame] = useState(false)
  // Apple's own artwork for this exact model, when the local Xcode ships it — tagged
  // with the device it was read for, because WHICH device it describes is the whole
  // question. `chrome` below derives from it: `undefined` there means the lookup for
  // the device currently on screen has not answered, which is not the same as the
  // `null` that means this device has no artwork (every Android one, and the iOS
  // models Xcode ships no bundle for).
  const [artwork, setArtwork] = useState<{ key: string; chrome: IosSimulatorChrome | null } | null>(null)
  const [quality, setQuality] = useState<IosSimulatorPreviewQuality>(readPreviewQuality)
  const [orientation, setOrientation] = useState<DeviceOrientation>('portrait')
  // The guest keeps a keyboard plugged or unplugged across a remount, and
  // CoreSimulator has a setter but no getter, so the host state IS the reading.
  const [keyboardConnected, setKeyboardConnected] = useState(true)
  // A foldable's hinge, host-pushed like the two above. Null on every other device.
  const [fold, setFold] = useState<IosSimulatorFoldState | null>(null)
  // The angle the hinge slider is being dragged to; the 3D body runs ahead of the guest to it.
  const [hingePreview, setHingePreview] = useState<number | null>(null)
  // True only while that drag is held. The pose and the camera wait until it ends;
  // `hingePreview` stays on after a release that does not send the guest.
  const [hingeScrubbing, setHingeScrubbing] = useState(false)
  const [formPreview, setFormPreview] = useState<number | null>(null)
  // The stage turn on screen before a drag. Kept as state, not a ref written while
  // rendering: a drag must not follow a form the guest adopts underneath it.
  const [pinnedRotation, setPinnedRotation] = useState(0)
  const ready = sessionState?.phase === 'ready'
  // The preview is look-only, and the input pipeline has to know it: a hidden keyboard
  // sink that can still take focus, or a touch pointer drawn over a device nobody can
  // reach, are both worse than not wiring them up at all.
  const interactive = !preview && ready && sessionState?.interactive === true
  const platform = device?.platform ?? 'ios'
  /**
   * How this device is reached, which is what its behaviour keys on — not what it
   * runs. Two iOS devices can differ here; see `DEVICE_CAPABILITIES`.
   */
  const provider = device?.provider ?? 'ios-sim'
  const capabilities = DEVICE_CAPABILITIES[provider]
  /**
   * How far the picture is turned on screen, which every consumer below takes: the CSS
   * transform, the pointer un-rotation in `useDeviceInput`, the touch dot, and the
   * overlay toolbar's width measurement.
   *
   * Not the device's orientation as a reading. A simulator's framebuffer keeps its
   * shape when the device turns, so the host turns artwork and picture together as one
   * rigid object, and an unfolded Duo's sideways panel is one more such turn. Android
   * re-shapes its framebuffer instead — scrcpy re-sends its session packet with the
   * axes swapped — so the picture already ARRIVES upright, this is zero, and the canvas
   * simply changes size. See `deviceLayoutRotation`.
   */
  const layoutRotation = deviceLayoutRotation(provider, orientation, fold)
  const hardwareKeys: readonly HardwareKey[] =
    platform === 'android' ? ANDROID_HARDWARE_KEYS : IOS_HARDWARE_KEYS
  // Handed over by `attachDeviceSurface` below rather than created here: the
  // picture outlives this component, so the element is borrowed, not owned.
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null)
  const canvasHostRef = useRef<HTMLDivElement | null>(null)
  const deviceId = device?.id ?? ''
  const [view3d, setView3d] = useState(readDeviceView3d)
  const modelAvailable = useDeviceModelAvailable(device)
  const modelViewAvailable = modelAvailable && (platform !== 'android' || orientation === 'portrait')
  const modelKey = deviceModelKey(device)
  // The finishes the shown body offers, tagged with its model so a switch drops them.
  const [bodyColors, setBodyColors] = useState<{ model: string; colors: DeviceModelColors } | null>(null)
  // A pick is written straight to storage; bumping this re-reads it.
  const [bodyColorPicks, setBodyColorPicks] = useState(0)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- bodyColorPicks is the re-read signal for the stored pick, which the memo reads from storage
  const bodyColor = useMemo(() => modelKey ? readDeviceBodyColor(modelKey) : undefined, [modelKey, bodyColorPicks])
  const reportBodyColors = useCallback((colors: DeviceModelColors | null) => {
    setBodyColors(colors && modelKey ? { model: modelKey, colors } : null)
  }, [modelKey])
  const pickBodyColor = useCallback((color: string) => {
    if (!modelKey) return
    writeDeviceBodyColor(modelKey, color)
    setBodyColorPicks((picks) => picks + 1)
  }, [modelKey])
  // Where the 3D view maps pointers onto the glass; null while its model loads.
  const [projector, setProjector] = useState<DeviceFrameProjector | null>(null)
  const subscribeFrames = useCallback((listener: () => void) => onDeviceSurfaceFrame(deviceId, listener), [deviceId])
  const { shellRef, sendInput, canvasHandlers, keyboard: { ref: keyboardRef, handlers: keyboardHandlers } } = useDeviceInput({
    deviceId: sessionState?.deviceId ?? '',
    enabled: interactive,
    rotationDegrees: layoutRotation,
    canvas,
    projector,
  })
  /**
   * Derived, not stored, so it can never describe the PREVIOUS device.
   *
   * Held as state, the answer for the device being left stayed on screen through the
   * first render of the next one. That is a real window, not a theoretical one: when
   * `bind` answers in the same batch that names the device — a warm simulator, or a
   * fast host — `ready` went true while `chrome` still held the last device's `null`,
   * so the canvas mounted inside the fallback shell, the stream opened against it,
   * and the artwork arriving a tick later swapped the shell, replaced the canvas, and
   * made main tear the helper's encoder down and renegotiate it. Comparing the id
   * collapses that window to nothing and saves the extra render a reset effect cost.
   */
  // Each panel of a foldable wears its own artwork, so the panel is part of the key.
  const artworkKey = `${deviceId}#${fold?.panel ?? ''}`
  // No device, or a platform that ships no artwork, is a settled `null` with no lookup.
  const artworkLookup = device?.platform === 'ios'
  const chrome = !artworkLookup ? null : artwork?.key === artworkKey ? artwork.chrome : undefined
  // The glance-only preview stays flat: it is a thumbnail, not a place to turn a device.
  // Android's framebuffer changes shape in landscape; this portrait shell has
  // no rotated-glass mapping for that stream, so use the flat view until upright.
  const wants3d = view3d && modelViewAvailable && !preview
  // The canvas mounts only once the shell it hangs in is final. Under the fallback
  // body first and Apple's artwork second, it would be replaced — and a replaced
  // canvas costs a stream restart for a purely cosmetic upgrade. The 3D body wears no
  // artwork, so it never waits on it: a foldable changing panels re-asks for the flat
  // shell's, and waiting would tear the body down and load it again mid-fold.
  const live = ready && (wants3d || chrome !== undefined)
  const show3d = wants3d && live
  // What the picture hangs in: the 3D view's hidden host, or the flat shell, which
  // changes with the artwork.
  const surfaceShell = show3d ? '3d' : chrome
  // The dot is drawn in the flat glass's own layout, which the 3D view does not have.
  const { ref: touchPointerRef, canvasHandlers: touchPointerHandlers } = useDeviceTouchPointer({
    enabled: interactive && !show3d,
    rotationDegrees: layoutRotation,
    handlers: canvasHandlers,
    canvas,
  })
  // Whether this session actually holds a device. A restored-but-shut-down simulator
  // is drawn and named without ever being bound, so `device` is the wrong test for
  // the two controls that give a binding back — and a stopped-but-still-bound device
  // is the wrong test for `ready`.
  const bound = Boolean(sessionState?.device)
  const takenByOther = Boolean(device?.boundSessionId && device.boundSessionId !== sessionId)
  const boundDeviceId = sessionState?.device?.id ?? null

  /**
   * Adopt what the host already knows about the guest — how it is lying, and whether
   * it has a keyboard plugged in. Both are host-pushed state that survives a detach,
   * a rebind, or a panel remount, and CoreSimulator offers no getter for either.
   *
   * Keyed on the bound device rather than a `useState` seed: the panel mounts this
   * stage with a null session and fills it in once `bind` answers, so a seed only ever
   * read the defaults. That left a device the user had turned drawn upright with its
   * landscape picture lying on its side inside it. Only when the bound device changes:
   * tracking `sessionState` itself would fight the user, as every list refresh would
   * snap the device back off a fresh rotation.
   */
  const [seededFor, setSeededFor] = useState<string | null | undefined>(undefined)
  if (seededFor !== boundDeviceId) {
    setSeededFor(boundDeviceId)
    if (boundDeviceId && sessionState) {
      setOrientation(sessionState.orientation)
      // Only iOS reports one; on Android the switch does not exist and the toolbar key
      // is hidden, so leaving the flag at its default costs nothing.
      if (sessionState.ios) setKeyboardConnected(sessionState.ios.hardwareKeyboardConnected)
      setFold(sessionState.ios?.fold ?? null)
    }
  }

  /**
   * Follow the host once it starts changing these underneath us.
   *
   * The seed above deliberately fires only on a rebind, so it cannot carry a
   * rotation an agent performed while the panel was already open. Main pushes those
   * as they happen, and only as they happen, so adopting them here cannot fight a
   * rotation the user is in the middle of.
   */
  useEffect(() => {
    if (!boundDeviceId) return
    return window.environment.onDeviceState(boundDeviceId, (state) => {
      setOrientation(state.orientation)
      if (state.ios) setKeyboardConnected(state.ios.hardwareKeyboardConnected)
      setFold(state.ios?.fold ?? null)
    })
  }, [boundDeviceId])

  /**
   * Take the session's decoded picture and put it in this view's host element.
   *
   * A layout effect, not an effect: the canvas is moved by `appendChild`, and doing
   * that after paint shows one frame of empty glass on every handover.
   *
   * `quality` and `deviceId` are dependencies because both settle in `stream.start`
   * — but the registry renegotiates around the SAME canvas, so unlike the old effect
   * this no longer means the picture disappears while it happens.
   */
  useLayoutEffect(() => {
    const host = canvasHostRef.current
    if (!live || !host) return
    return attachDeviceSurface(
      deviceId,
      host,
      { quality, framed: surfaceShell !== '3d' && surfaceShell != null },
      setHasFrame,
      setCanvas,
    )
    // `show3d` swaps the host element: the 3D view parks the canvas out of sight.
  }, [surfaceShell, live, quality, deviceId, show3d])

  // `chrome` is `undefined` while the artwork lookup is still out and `null` when
  // the model has none; both mean nothing is covered yet, so the toolbar stays whole.
  // Only the drawn shell's buttons press: the 3D body's are part of the model, so
  // with it on screen every key is the toolbar's again.
  const shellInputs = useMemo(
    () => new Set<HardwareButton>(show3d ? [] : (chrome?.buttons ?? [])
      .map((button) => button.input)
      .filter((input): input is NonNullable<typeof input> => input != null)),
    [chrome, show3d],
  )

  /**
   * How wide the device is drawn, so the overlay's toolbar can be that wide too.
   *
   * `offsetWidth`, not `getBoundingClientRect()`: the shell is turned with a 300ms CSS
   * transform, and a rect read the moment the rotation is requested still describes the
   * old angle. The layout box ignores transforms, so swapping it by hand on a quarter
   * turn is both exact and immediate.
   *
   * The observer alone is not enough either — a quarter turn does change the layout box
   * (the wrapper swaps its container-query axes), but nothing tells it which way the
   * result is then rotated, which is what `layoutRotation` is doing in the deps. On a
   * platform that resizes rather than rotates it is always zero, and the observer
   * alone is then the whole mechanism.
   */
  const [shellWidth, setShellWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!overlay) return
    const element = shellRef.current
    if (!element) return
    const measure = () => {
      const { offsetWidth, offsetHeight } = element
      setShellWidth(layoutRotation % 180 === 0 ? offsetWidth : offsetHeight)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
    // `chrome` and `live` both swap the shell element out from under the ref.
  }, [overlay, layoutRotation, chrome, live, shellRef])

  const rotate = useCallback((direction: 'left' | 'right') => {
    const next = stepDeviceOrientation(orientation, direction)
    setOrientation(next)
    void sendInput({ type: 'rotate', orientation: next })
  }, [orientation, sendInput])

  /**
   * A foldable changing panels blurs the picture across the swap, as the device does.
   * Neither panel's framebuffer carries that blur — the guest goes from one picture to
   * the other — so it is drawn here: from the moment the device is sent past the other
   * panel's angle, through the guest's sweep, until the new panel has painted.
   */
  const panel = fold?.panel
  const held = formPreview === null ? null : iosSimulatorFoldAt(formPreview)!
  const heldPanel = held && iosSimulatorFoldPanel(held)
  // An unfold, on either side of a laptop, is a book. Pose it that way once the drag
  // ends, before the guest arrives: kept in the form it left, the body stays tipped
  // over. While the pointer is down the body only scrubs, so this waits.
  const scrubbing = hingeScrubbing && hingePreview !== null
  const aimed = hingePreview === null ? null : iosSimulatorFoldAt(hingePreview)
  const book = aimed && iosSimulatorFoldForm(aimed.hingeDegrees) === 'open' ? aimed : null
  const [litPanel, setLitPanel] = useState(panel)
  const [panelSwap, setPanelSwap] = useState(false)
  // Adjusted during render: an effect would leave one unblurred frame between the
  // drag letting go and the swap taking over.
  if (litPanel !== panel) {
    setLitPanel(panel)
    if (litPanel && panel) setPanelSwap(true)
  }
  useEffect(() => {
    if (!panelSwap) return
    // State arrives once main has reopened the stream on the new panel, so the next
    // painted frame is already the new panel's; it then comes into focus.
    const started = performance.now()
    let timeout: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = onDeviceSurfaceFrame(deviceId, () => {
      unsubscribe()
      clearTimeout(timeout)
      timeout = setTimeout(() => setPanelSwap(false), Math.max(0, FOLD_SWAP_HOLD_MS - (performance.now() - started)))
    })
    timeout = setTimeout(() => { unsubscribe(); setPanelSwap(false) }, FOLD_SWAP_MAX_MS)
    return () => { unsubscribe(); clearTimeout(timeout) }
  }, [panelSwap, panel, deviceId])
  const blurred = panelSwap || (heldPanel !== null && panel !== undefined && heldPanel !== panel)
  /**
   * While the hinge is held — a drag, or a click still travelling — the body only scrubs
   * its clip, and the half without the cover stays where it stands: no pose, no tilt, no
   * camera angle. The frame slides so the phone stays centered, and pulls back only when
   * that centered phone does not fit. When the hold ends the view turns once, by the
   * smallest angle, to the form the device is sent to —
   * an unfold, the book — ahead of the guest.
   * Laid down, and turned the way the host holds that form, so it is in place before the
   * new panel's picture lands. A send past the other panel's angle turns that panel to
   * the camera, dark until the guest swaps to it.
   */
  const shown = scrubbing ? null : (book ?? held)
  const shownPanel = shown ? iosSimulatorFoldPanel(shown) : null
  const shownForm = shown && iosSimulatorFoldForm(shown.hingeDegrees)
  const modelFold = fold && hingePreview !== null
    ? {
        ...fold,
        hingeDegrees: hingePreview,
        ...(shown ? { laptop: shown.laptop, facing: shownPanel! } : {}),
        ...(scrubbing ? { hold: true } : {}),
      }
    : fold
  const posedRotation = fold && shownForm && shownForm !== iosSimulatorFoldForm(fold.hingeDegrees)
    ? deviceLayoutRotation(provider, IOS_SIMULATOR_FOLD_FORM_ORIENTATION[shownForm], fold)
    : layoutRotation
  // Remember the turn while nothing is dragging, the same way a panel swap is recorded
  // above. The drag then keeps that turn: the guest, or the book, can change it underneath.
  if (!scrubbing && pinnedRotation !== posedRotation) setPinnedRotation(posedRotation)
  const modelRotation = scrubbing ? pinnedRotation : posedRotation

  // Unplugging the simulated hardware keyboard is the only way to raise the guest's
  // on-screen one -- iOS shows that exactly when a field has focus and no hardware
  // keyboard is attached. It costs host typing while it is up, which is the same
  // trade Simulator.app's Connect Hardware Keyboard makes.
  const toggleKeyboard = useCallback(() => {
    const next = !keyboardConnected
    setKeyboardConnected(next)
    void sendInput({ type: 'keyboard', connected: next })
  }, [keyboardConnected, sendInput])

  const changeViewMode = useCallback((mode: string) => {
    const next = mode === '3d'
    setView3d(next)
    writeDeviceView3d(next)
  }, [])

  const changeQuality = useCallback((next: IosSimulatorPreviewQuality) => {
    setQuality(next)
    writePreviewQuality(next)
  }, [])

  useEffect(() => {
    // Two settled answers that need no round trip: no device at all, and a device on
    // a platform that ships no artwork. Both draw the bare shell, and answering
    // synchronously is what keeps `live` from waiting on a lookup that cannot happen
    // — an Android panel would otherwise sit at a spinner forever.
    if (!device || !artworkLookup) return
    let cancelled = false
    const udid = parseDeviceId(device.id)?.native ?? device.id
    // Main answers for the panel the hinge shows now, so a fold re-asks.
    void window.environment.iosSimulatorChrome(udid)
      .then((next) => { if (!cancelled) setArtwork({ key: artworkKey, chrome: next }) })
      // Missing artwork is not an error worth a toast — the CSS shell covers it.
      .catch(() => { if (!cancelled) setArtwork({ key: artworkKey, chrome: null }) })
    return () => { cancelled = true }
  }, [device, artworkKey, artworkLookup])

  // Where the host keyboard actually lands. It has to be a real editable element for
  // macOS to run an input method against it, and it has to be invisible without being
  // `display: none` or `hidden`, because either one makes it unfocusable. Kept at the
  // device's own centre so the macOS IME candidate window opens over the device
  // rather than in a corner of the panel.
  const keyboardSink = (
    <textarea
      ref={keyboardRef}
      aria-label={t('activity.device.keyboardInput')}
      tabIndex={interactive ? 0 : -1}
      readOnly={!interactive}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      className="pointer-events-none absolute left-1/2 top-1/2 size-px resize-none border-0 bg-transparent p-0 text-transparent caret-transparent opacity-0 outline-none"
      {...keyboardHandlers}
    />
  )

  return (
    // Inherit the dockview group surface, do not repaint it.
    <div className={cn(
      'flex h-full min-h-0 flex-col',
      // The bar is a separate object under the device, not a strip welded to the
      // bottom edge of a panel, so it gets air above it and centres on the device.
      overlay && 'items-center gap-3 pb-4',
    )}>
      {variant === 'panel' && <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        {/* The device name IS the picker. There is no launcher page behind this panel
            any more, so the one label that always says which simulator you are looking
            at is also the one control that changes it. */}
        <DeviceMenu
          sessionId={sessionId}
          devices={devices}
          unavailableDeviceIds={unavailableDeviceIds}
          currentDeviceId={deviceId}
          disabled={busy}
          setupOptions={setupOptions}
          onSelect={onSelectDevice}
        >
          <Button
            variant="ghost"
            size="sm"
            className="min-w-0 flex-1 justify-start gap-1 px-2 font-medium"
          >
            <span className="min-w-0 truncate">
              {device ? deviceLabel(device) : t('activity.device.picker.placeholder')}
            </span>
            <ChevronDown className="size-3.5 shrink-0 opacity-60" />
          </Button>
        </DeviceMenu>
        {/* Scale and frame rate are settled when the frame stream starts, and only
            the simulator's helper takes them — scrcpy fixes its own when its video
            socket opens. Hidden rather than greyed on Android: a control that will
            never become usable is not a disabled control, it is the wrong control. */}
        {capabilities.previewQuality && (
          <DevicePreviewMenu
            quality={quality}
            nativeWidth={sessionState?.pixelWidth ?? 0}
            nativeHeight={sessionState?.pixelHeight ?? 0}
            disabled={busy || !ready}
            onChange={changeQuality}
          />
        )}
        {/* Offered only where this machine has the model's body; the choice itself is
            remembered either way. Header-only like preview quality: the overlay is for
            working the device, and the glance-only preview is always flat. */}
        {modelViewAvailable && (
          <Tabs value={view3d ? '3d' : '2d'} onValueChange={changeViewMode}>
            <TabsList aria-label={t('activity.device.viewMode')}>
              <TabsTrigger value="2d">2D</TabsTrigger>
              <TabsTrigger value="3d">3D</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        {/* Both act on the binding, so neither has anything to do until there is one. */}
        <IconButton
          tooltip={t('activity.device.detach')}
          onClick={onDetach}
          disabled={busy || !bound}
        >
          <Unplug />
        </IconButton>
        <IconButton
          tooltip={t('activity.device.terminate')}
          variant="destructive"
          onClick={onTerminate}
          disabled={busy || !bound}
        >
          <Power />
        </IconButton>
      </div>}

      {/* Unpainted, like the header and the toolbar: the dockview group surface runs
          edge to edge behind all three, so the device sits on one continuous ground
          with only the two hairline rules dividing it.

          A size container so the device can be sized off both axes at once. Given only
          `height: 100%` plus `max-width`, a narrow panel clamps the width while the
          height stays put and the whole device — artwork and framebuffer — squashes
          sideways. Measured at 200px wide: 38% too narrow.

          Padding scales with the panel instead of sitting at a flat 1rem. The device
          fits to its shortest axis, so in a narrow panel that axis is the width and
          every padding pixel comes straight off the device — 32px of gutter is a
          rounding error at 900px and a sixth of the device at 200px. Percentages
          resolve against the panel's width on all four sides, and `min()` keeps the
          roomy 1rem once there is width to spend (from ~640px up). Container query
          units are not an option here: this element is itself the size container. */}
      <div
        className={cn(
          'relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden [container-type:size]',
          // The preview's box IS the device's outline, so a gutter there is not
          // breathing room — it is the amount by which the device fails to fill the
          // window the user sized for it.
          preview ? 'p-0' : 'p-[min(1rem,2.5%)]',
        )}
      >
        {!device && !checking && !launching ? (
          // Only reachable with nothing to restore — no session binding and no
          // remembered simulator. The one state with no device to draw a body for,
          // so it says so and offers the control the header already carries.
          <div className="flex flex-col items-center gap-3 text-center text-muted-foreground">
            <span className="text-sm">{t('activity.device.picker.placeholder')}</span>
            <DeviceMenu
              sessionId={sessionId}
              devices={devices}
              unavailableDeviceIds={unavailableDeviceIds}
              currentDeviceId={deviceId}
              disabled={busy}
              setupOptions={setupOptions}
              onSelect={onSelectDevice}
            >
              <Button size="sm" variant="outline">
                <Smartphone data-icon />
                {t('activity.device.picker.placeholder')}
              </Button>
            </DeviceMenu>
          </div>
        ) : show3d && device ? (
          // The body is the model, and the camera does the fitting the size container
          // does for the flat shell. The canvas still has to live somewhere — the
          // surface registry owns it — so it is parked in a hidden host and read as a
          // texture; the input pipeline reads the glass through `projector`.
          <div ref={shellRef} className="size-full">
            <DeviceModelView
              model={modelKey!}
              color={bodyColor}
              onColors={reportBodyColors}
              canvas={canvas}
              subscribeFrames={subscribeFrames}
              rotationDegrees={modelRotation}
              // The 3D body bends at the same hinge; it places the lit screen itself.
              fold={modelFold}
              interactive={interactive}
              onProjector={setProjector}
              pointerHandlers={canvasHandlers}
            >
              {keyboardSink}
              <div ref={canvasHostRef} className="hidden" />
            </DeviceModelView>
          </div>
        ) : (
          // On a rigid-rotation platform the shell turns as one piece, artwork and
          // framebuffer together, so the device reads as a physical object being
          // turned rather than a picture being reflowed. Swapping the box first is
          // what keeps it fitting: a quarter-turned device is bounded by the
          // container's other axis, and this wrapper is the size container the shell
          // measures itself against. Centred as well as sized, because the shell fits
          // itself to whichever axis runs out first and would otherwise sit against
          // this box's top-left corner -- which the rotation then throws into a
          // different corner of the panel each turn.
          //
          // Where the framebuffer re-shapes instead (Android), `layoutRotation` is
          // zero and this whole mechanism goes quiet: the box stays square with the
          // container, no transform is applied, and the turn shows up as the canvas
          // changing size when scrcpy re-sends its session packet with the axes
          // swapped. Turning it here as well would lay the picture on its side.
          <div
            className="flex items-center justify-center [container-type:size] transition-transform duration-300 ease-out motion-reduce:transition-none"
            style={{
              width: layoutRotation % 180 === 0 ? '100cqw' : '100cqh',
              height: layoutRotation % 180 === 0 ? '100cqh' : '100cqw',
              transform: `rotate(${layoutRotation}deg)`,
            }}
          >
            <DeviceShell
              ref={shellRef}
              // `undefined` means the artwork lookup is still out; draw the fallback
              // body meanwhile. Swapping it for Apple's a moment later is free while
              // the glass only holds a spinner — it is the CANVAS that must not be
              // replaced, which `live` below is what guards.
              chrome={chrome ?? null}
              device={device}
              {...(ready && !preview ? { onButton: (button: HardwareButton) => { void sendInput({ type: 'button', button }) } } : {})}
            >
              {live ? (
                <>
                  {keyboardSink}
                  {/* Where the session's canvas is parked while this view is the one
                      showing it. The element inside is created and owned by
                      `device-surface`, so everything React still controls —
                      the fade-in, the cursor, the pointer handlers — lives out here
                      on the host instead. Sizing stays on the canvas itself, since
                      the drawn fallback shell measures itself against the picture. */}
                  <div
                    ref={canvasHostRef}
                    aria-label={device?.name ?? t('activity.device.title')}
                    className={cn(
                      'flex max-h-full max-w-full items-center justify-center',
                      chrome ? 'h-full w-full' : 'h-full w-auto',
                      !hasFrame && 'opacity-0',
                      'transition-[filter] duration-500 ease-out motion-reduce:transition-none',
                      blurred && 'blur-xl',
                      // The dot IS the cursor here — leaving the host arrow on top of it
                      // draws two pointers for one finger.
                      interactive && 'cursor-none touch-none',
                    )}
                    {...touchPointerHandlers}
                  />
                  {interactive && <DeviceTouchPointer ref={touchPointerRef} />}
                  {/* macOS's own sentence when it has one — "iPhone in Use", paused,
                      locked. Already in the user's language, and far more use than a
                      generic wait: it names something they can act on. */}
                  {!hasFrame && (
                    <GlassOverlay
                      label={sessionState?.mirror?.reason ?? t('activity.device.waitingForFrame')}
                    />
                  )}
                </>
              ) : (
                <DeviceScreen
                  // Apple's artwork hands the screen an exact rect; the drawn shell has
                  // no idea how wide the device is until a frame tells it, so before one
                  // exists the device family's own proportions stand in.
                  {...(chrome ? {} : { aspect: deviceScreenAspect(device) })}
                >
                  {checking ? (
                    <GlassNote label={t('activity.device.checking')} />
                  ) : launching ? (
                    <GlassNote label={t('activity.device.picker.launching')} />
                  ) : !device || chrome === undefined ? (
                    // Between devices, or waiting on the artwork lookup. Both are
                    // sub-second and neither is worth a sentence.
                    <GlassNote />
                  ) : (
                    <LaunchButton
                      running={device.running}
                      disabled={busy || takenByOther}
                      message={takenByOther
                        ? t('activity.device.picker.busy')
                        : sessionState?.error ?? null}
                      label={device.running
                        ? t('activity.device.picker.attach')
                        : t('activity.device.picker.launch')}
                      onLaunch={() => onLaunchDevice(device.id)}
                    />
                  )}
                </DeviceScreen>
              )}
            </DeviceShell>
          </div>
        )}
      </div>

      {/* Whatever the device body cannot be clicked for, plus rotation and capture.
          Always mounted, greyed until the guest can hear it: the bar is part of the
          panel's shape, and having it appear on boot moved the device up by its own
          height at the exact moment the user was watching the screen come on. */}
      {!preview && <div
        className={cn(
          'flex items-center justify-center gap-1',
          overlay
            // Never wraps. A wrapping bar would grow taller, shrink the device area,
            // narrow the device, narrow the bar, and wrap again — the width of this
            // bar is derived from a box whose height this bar takes away from.
            ? 'w-auto max-w-full shrink-0 flex-nowrap overflow-x-auto rounded-xl border border-border bg-card px-2 py-1.5 shadow-sm'
            : 'flex-wrap border-t px-3 py-2',
        )}
        {...(overlay && shellWidth ? { style: { width: shellWidth } } : {})}
      >
        {hardwareKeys.filter((key) => !shellInputs.has(key.input)).map(({ input, icon: Icon, label }) => (
          <IconButton
            key={input}
            tooltip={t(`activity.device.${label}`)}
            disabled={!interactive}
            onClick={() => { void sendInput({ type: 'button', button: input }) }}
          >
            <Icon />
          </IconButton>
        ))}
        {/* Hidden rather than disabled where there is no such switch — every Android
            device, and the simulators whose CoreSimulator refused it. A greyed-out key
            the user can never reach explains nothing. Before a device answers there is
            no reading either way, and a key that only appears on some devices is
            better shown greyed than made to pop in on boot; on Android there is never
            going to be one, so it is dropped outright rather than teased. */}
        {capabilities.hardwareKeyboard && (!ready || sessionState?.ios?.hardwareKeyboardAvailable) && (
          <IconButton
            tooltip={t(`activity.device.${keyboardConnected ? 'showSoftwareKeyboard' : 'hideSoftwareKeyboard'}`)}
            aria-pressed={!keyboardConnected}
            disabled={!interactive}
            onClick={toggleKeyboard}
          >
            {keyboardConnected ? <Keyboard /> : <KeyboardOff />}
          </IconButton>
        )}
        {/* Rotation does not go through the input transport where it exists at all —
            the simulator takes it on CoreSimulator's workspace port and Android as a
            setting — so it stays available on a device whose touch channel refused.
            Absent entirely on a mirrored iPhone: a real phone turns when its owner
            turns it, so these are not disabled controls, they are controls with
            nothing behind them. */}
        {capabilities.rotation && (
          <>
            <IconButton tooltip={t('activity.device.rotateLeft')} disabled={!ready} onClick={() => rotate('left')}>
              <RotateCcw />
            </IconButton>
            <IconButton tooltip={t('activity.device.rotateRight')} disabled={!ready} onClick={() => rotate('right')}>
              <RotateCw />
            </IconButton>
          </>
        )}
        {/* Hinge, like rotation, is a guest setting rather than input. */}
        {fold && (
          <DeviceHingeControl
            deviceId={deviceId}
            fold={fold}
            disabled={busy || !ready}
            onPreview={setHingePreview}
            onFormPreview={setFormPreview}
            onScrubbing={setHingeScrubbing}
          />
        )}
        {/* Capture only needs the device running, not interactive: both platforms
            read the display directly rather than through the input transport. */}
        <DeviceCaptureControls
          deviceId={deviceId}
          disabled={!ready}
          canRecord={capabilities.recording}
          maxDurationMs={device ? deviceRecordingMaxDurationMs(device) ?? undefined : undefined}
        />
        {device && (provider !== 'ios-sim' || device.kind === 'iphone' || device.kind === 'ipad')
          && <DeviceEnvironmentControls deviceId={deviceId} provider={provider} disabled={busy || !ready}
            // Only the 3D body has a finish to choose; the flat artwork comes in one.
            bodyColor={show3d && bodyColors && bodyColors.model === modelKey ? {
              options: bodyColors.colors.options,
              value: bodyColor && bodyColors.colors.options.includes(bodyColor) ? bodyColor : bodyColors.colors.selected,
              onChange: pickBodyColor,
            } : undefined} />}
      </div>}
    </div>
  )
}
