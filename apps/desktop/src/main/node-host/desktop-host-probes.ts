import { defaultHostProbes, type HostProbes } from '@superone/shared/environment'

/** How this desktop finds the tooling its `device` capability drives. */
export interface DeviceRuntimeDetectors {
  /** `simctl` can drive iOS simulators: a full Xcode is selected. */
  xcode(): Promise<boolean>
  /** The Android SDK's `adb` is installed. */
  adb(): Promise<boolean>
}

export const detectDeviceRuntimes: DeviceRuntimeDetectors = {
  xcode: async () => {
    if (process.platform !== 'darwin') return false
    const { SimctlClient, selectedDeveloperDirectory } = await import('../ios-simulator/simctl')
    // `xcode-select -p` first: on a Mac without developer tools, `xcodebuild` and `xcrun`
    // open the install prompt, and this runs unasked. Only a full Xcode drives simctl.
    const developer = await selectedDeveloperDirectory().catch(() => '')
    if (!developer.includes('.app/Contents/Developer')) return false
    // simctl's own status, not the simulator manager's: that one also builds and runs the preview helper.
    return (await new SimctlClient().status()).supported
  },
  adb: async () => (await import('../device/android/adb')).adbPath() !== null,
}

/** How long a probe that found no Xcode waits before it looks again. */
const XCODE_RECHECK_MS = 5 * 60_000

export interface DesktopHostProbeOptions {
  /** Told when a runtime is found after an exchange already read the probes. */
  changed(): void
  /** Members reach `device` only through the mesh; with it off nothing is looked for. */
  meshEnabled(): boolean
  detect?: DeviceRuntimeDetectors
  now?(): number
}

/**
 * The host probes this desktop's offered capabilities are derived from
 * (`hostProbes` hook). They are read on every descriptor and offers
 * exchange, so a read only returns what was found: the first one with the
 * mesh on starts detection in the background, and `changed` is told when a
 * runtime is found, so members exchange offers again. A missing Xcode is
 * looked for again at most every few minutes (the simulator panel can be
 * refreshed after installing one); adb is read once, as the Android device
 * manager reads its SDK once.
 */
export function desktopHostProbes({
  changed,
  meshEnabled,
  detect = detectDeviceRuntimes,
  now = Date.now,
}: DesktopHostProbeOptions): () => HostProbes {
  let current = defaultHostProbes()
  let checking = false
  let checkedAt: number | null = null
  const check = () => {
    const first = checkedAt === null
    checking = true
    checkedAt = now()
    void Promise.all([
      detect.xcode().catch(() => false),
      first ? detect.adb().catch(() => false) : Promise.resolve(current.adb),
    ]).then(([xcode, adb]) => {
      checking = false
      if (xcode === current.xcode && adb === current.adb) return
      current = { ...current, xcode, adb }
      changed()
    })
  }
  return () => {
    if (!checking && !current.xcode && meshEnabled() && (checkedAt === null || now() - checkedAt >= XCODE_RECHECK_MS)) check()
    return current
  }
}
