# Device integration

### Device Platforms (iOS Simulator + Android)

Touch devices reach the app through **three seams**, each with a different audience.
Adding a platform means satisfying the three; nothing above them names a platform.

| Seam | File | Covers |
|---|---|---|
| `TouchDeviceBackend` | `main/device-agent/types.ts` | The AGENT driving a device it already holds — `observe` / `capture` / `perform` |
| `DevicePlatformPort` | `main/device/platform-port.ts` | Finding a device and being granted it — the catalog and the control prompt |
| `DeviceSurface` | `main/device/surface.ts` | A PERSON watching and touching — live frames and raw input |

They are separate because the audiences are: the agent takes one action and waits for
the screen to settle, while a person emits a hundred contact updates a second.

Platform-neutral code lives in `main/device/` (settle, tree reading, gesture synthesis,
perceptual hash, capture naming). Platform-specific code lives beside its backend —
`main/ios-simulator/` and `main/device/android/`. Anything only one platform can use
stays there: OCR fallback, DeviceKit artwork, runtime lists and simulator creation are
all iOS-only by nature, and giving Android an empty version would be a lie the UI then
has to check for.

`DeviceDescriptor` (`@superone/shared/device`) is the currency. Ids carry their
platform — `ios:<udid>`, `android:avd:<name>`, `android:<serial>` — so one string
routes to the right backend. Classification (`kind` / `model` / `versionRank` /
`kindRank`) is computed by the platform that owns the device and carried as data, which
is what lets one set of catalog tiers serve a model×runtime matrix and a list of AVDs
without either learning the other's vocabulary.

**Android registration is capability-gated, not flagged.** `detectAndroidToolchain()`
returns null when there is no SDK, the Android port is never constructed, and the
catalog output is byte-identical to before Android existed.

The simulator port is always registered. `simctl list` runs only when `xcode-select`
points at a full Xcode (`fullXcodeSelected`). Command Line Tools include `xcrun` and
not `simctl`; that error used to fail `device_list` and `device_request_control`
before Android or iPhone Mirroring were read. A platform whose listing still throws
is omitted from that answer (`listDevicesSafely`). The others stay.

The same tooling decides whether this desktop offers `device` to its mesh members:
with the mesh on, `node-host/desktop-host-probes.ts` checks `xcode-select -p` (so a Mac
without developer tools gets no install prompt), then simctl's status (not the simulator
manager's, which builds the preview helper), and `adbPath()`, in the background on the
first offers exchange, and tells members when it finds one. Without either, members get no
`device_*` tools for this desktop.

Two platform differences that are load-bearing rather than cosmetic:

- **Settling.** iOS samples tree + pixels together every 150ms. Android cannot:
  `uiautomator dump` costs 2.4–2.5s. It settles on `screencap` instead (170ms, and
  losslessly deterministic so equality needs no tolerance), then reads the tree once.
- **Rotation.** A simulator draws its rotated UI into a framebuffer that never changes
  shape, so the host turns the whole device as one rigid CSS rotation. Android
  re-shapes the framebuffer and scrcpy re-sends a session packet with the axes swapped
  — whatever draws it must RESIZE, not rotate.
  A delivered iOS rotation updates the device's physical orientation even if the
  foreground app locks its content orientation. Keep that framebuffer unchanged and
  turn it with the shell; an app orientation lock is not an input error.

The renderer consumes the neutral `environment:device*` IPC channels and `DeviceDescriptor`.
Shared panel, stream, input, PiP and catalog code lives under `components/device/`;
only simulator creation and DeviceKit artwork stay under `components/device/ios/`.
The stage uses `DEVICE_CAPABILITIES[provider].rigidRotation` (`deviceLayoutRotation`) to keep the iOS shell rotation model while
letting Android follow the dimensions published by scrcpy.

### iOS foldable simulators (iPhone Duo)

The Duo device type declares two integrated displays in its `capabilities.plist`:
screen 1 is the cover (chrome `phone15`) and screen 3 the inner panel (`phone14`,
`nativeRotation` 270). It boots closed. Screen power does not follow the fold, so the
host tracks the hinge angle itself (`IosSimulatorManager`, closed on boot) and streams,
captures and touches the lit panel by screen id. The angle alone picks the form
(`iosSimulatorFoldAt`): 0–30° closed on the cover, 31–60° a tent on the cover, 61–80°
an open book on the inner screen, 81–120° a laptop, and 121–180° an open book again. The toolbar's
hinge control is one 0-180° slider whose stops are the named postures' angles (0, 45,
90, 180); a drag snaps to a stop within 3°. While the slider is held, the 3D body only
scrubs its fold clip and leaves the half without the cover where it stands. The view does not turn.
It slides so the body stays centered, and the distance changes only to fit that centered size.
Clicking a mark or the track is that same hold, travelling at 180°/s, and lets go when it arrives;
a wider click takes longer. It finishes in the form that angle belongs to, so 55° is a tent as 45° then 55° would be, and it does not adopt the stops it only passes. Letting go turns once, by the smallest angle, to that form's view. The guest moves on release, or when the drag rests on a stop
for 0.5s, one move at a time with the latest target next. The emulator's posture ids stay as named stops for
`device_configure`.
- **Tent** (posture 5, 45° by default) is not an angle to the guest, which reads any
  tent as half open; its angle is the host's, for the 3D body. SpringBoard lights the cover at a partial
  angle only under its tent policy, which keys on CoreMotion's tabletop pose
  `PartiallyOpenFaceDown`. The fold tool's `tent` mode sets it through
  `-[SBSTestAutomationService setDevicePoseOverride:]` (entitlement
  `com.apple.springboard.testautomation`) after the sweep, since every sweep resets
  the pose, and that sweep closes the device first. From closed the cover is already
  primary and the tent switch is `.nonAnimated`; from open it is a cover swap styled
  `.continuousLive`, which only hinge travel finishes, so it never ends and every later
  sweep is refused ("a display swap is already in flight") until an app launch drives
  it out. The guest swaps panels only when a sweep crosses its swap point, so a
  sweep out of a tent to an open angle would keep the cover lit; the manager closes
  first. The hinge runs down the cover's left edge, so a tent is also turned
  `landscape-right` to put it on top, whether or not the foreground app turns.
- **Laptop** (posture 6, 90° by default; Android has no such id) is, like the tent, a
  pose the angle picks: 81-120°. The fold tool's `laptop` mode sets CoreMotion's tabletop
  pose `PartiallyOpen<hold>` for the way the host holds it (`Guest/FoldTool.m`; tabletop
  3-6 are portrait, upside down, landscape left, landscape right) after the sweep;
  SpringBoard keeps the inner panel lit and apps lay out for the panel turned upright.
  It is no panel swap, so unlike the tent it is safe from any open angle and later sweeps
  still run, and a turned laptop is stood again the new way (`fold.pose`), since
  CoreMotion reports the pose, not the turn. A laptop's angle within the range is the
  host's alone; leaving it sweeps, which clears the pose.
- **Orientation follows the form.** Changing between closed, tent, open and laptop turns
  the device to that form's hold (`IOS_SIMULATOR_FOLD_FORM_ORIENTATION`): closed and open upright, the
  open inner panel then landscape; a tent and a laptop `landscape-right`. Within one form
  a hinge move keeps the user's turn. A boot records the hinge closed without a sweep,
  so a rotation event still turns the device until the first one. Turning an open or
  closed device sweeps again to the angle it is already at, and that sweep carries the hold. A tabletop pose of 0 is
  not written: SpringBoard rewrites it back to portrait, so a turn at 180° only
  sometimes landed. A laptop is stood again instead. A tent stays face down, and the
  rotation event still turns its shell.

- **Moving the hinge** is a guest call: SpringBoard's `SBSDisplayToolService`
  swap with `targetMode = 1` and an absolute position (0 closed, 0.5 = 90°, 1 open).
  The helper runs it through `Sources/Guest/FoldTool.m`, built for the simulator SDK
  with the `com.apple.springboard.sbdisplay.service` entitlement in a
  `__TEXT,__entitlements` section; a code-signature claim is refused at spawn. A zero
  duration takes an instant path that cannot leave a closed device, hence the sweep.
- **Touch** goes to `screenID | 0x40000000`, in framebuffer ratios.
- **Panel swap blur**: neither panel's framebuffer carries one (recorded: the cover
  paints until the sweep ends, the inner panel goes from black to its picture), so the
  2D stage blurs the picture from the lit panel changing until the new panel's first
  frame paints.
- **Rotation**: the inner framebuffer is portrait under a landscape panel. The stage
  turns it by `fold.panelRotation` as one more rigid quarter turn.
- **Artwork**: both chromes ship placeholder nine-slices, so the composite is drawn,
  sized from its own box. `phone14` draws button art across its anchored edge; the
  loader turns such art a quarter.
- **3D** uses Xcode's skinned `V68.usdz` (DeviceKit's `CoreDevicePopDeviceKitExtension`)
  in place, nothing copied. Its `book_close` clip is scrubbed to the hinge angle. A drag
  scrubs that clip alone and keeps the half without the cover where it stands. A click does
  the same, at 180°/s, and lets go in the form that angle belongs to. The frame slides to
  keep the body centered and pulls back only when that centered body does not fit. Letting go turns
  the view once, by the smallest angle, to that form's stance and refits the frame. Through 30° that
  stance stays the shut phone and only the clip opens; aiming the cover there is the tent's lean.
  Touches raycast the skinned glass by UV
  (`device-model-body.ts`). Apple maps the inner glass landscape, so the picture turns
  onto it and the stage does not. A laptop is the open pose with the hinge levelled by
  the stage's turn, then tipped about the view's horizontal so the lower half lies flat
  (`foldTilt` in `device-model-renderer.ts`).
- **Body color**: a model whose root declares a `color`/`Color` variant set (V68: `Light`,
  `Dark`; Apple's iPhone 18 Pro scene: four) is composed in the finish asked for, and
  reports its options. The device environment popover offers them while the 3D view is
  on; the pick is a per-model local preference (`device-3d.ts`), not a device setting.
- **Known gap**: accessibility returns one tree holding both panels' elements; agent
  observation on an unfolded device is not filtered per panel.

The helper encodes High profile with `constraint_set3_flag` set. VideoToolbox writes
no VUI, and without that flag Chromium's hardware decoder assumed a full DPB of
reordering and held pictures back: a still screen stayed black after a stream restart.

Live checks against a real device: `src/main/device/android/live.manual.test.ts`,
skipped unless `ANDROID_LIVE=1`. adb binds a daemon port, so it needs to run outside
the sandbox.

### Computer Use background input

macOS Computer Use drives apps without bringing them to the front. The helper
(`apps/desktop/native/computer-use-helper`) posts events to the target pid and makes
the app believe it is active (`SyntheticActivation.swift`); these facts shape it:

- **Chromium windows swallow the first click.** Web content refuses first mouse,
  so a click into a window that is not key only makes it key. The helper makes the
  window key first, at a point that is not replayed: the title label, the frame left
  of the close button when a hit-test says that point is the window itself, else an
  off-screen click for windows hosting an `AXWebArea`
  (`SyntheticActivation#keyMakingPoint`). Under a hidden title bar (Electron,
  Cursor) the strip beside the traffic lights is web content, so the frame point
  does not apply.
- **Menu commands in a background app need activation.** AppKit validates menus
  only for an active app with a key window. The helper presses the command under
  synthetic activation; if that fails it activates the app for real, presses, and
  hands the front back in the same call (`AxActions.swift#axPressMenuCommand`).
- **A focus-steal guard is required.** A driven app can activate itself for real
  (an Electron app opening a new `BrowserWindow`). `FocusStealGuard.swift` gives
  the front back when the app was driven in the last 3 s and no HID input arrived
  in the last 0.5 s; posted events do not count as HID, and activations the helper
  requests itself are registered first and left alone.
- **The window server picks a drag's drop target by real stacking order.** Posted
  pointer events reach a background window by number, but once the drag session
  starts the drop goes to the frontmost window at the drop point
  (`WindowCover.swift`). An exposed drop point lands in the background; under
  another app's window `main/computer-use/platform/macos-adapter.ts` asks the
  helper to activate the target around the drag and hand the front back; under
  SuperOne's own window only `computer_run` lowers that window
  (`main/jev/own-windows.ts`).
- **The host picks the delivery path per action.** `computer_act` has no delivery
  field. `macos-adapter.ts#applyOne` uses the AX action for press / select /
  open / setText, a ref's press capability for left clicks, a scroll bar's value
  for scrolls that have one, and events posted to the pid for everything else
  (right-clicks, coordinates, typing, keys, drags, wheel scrolls).
