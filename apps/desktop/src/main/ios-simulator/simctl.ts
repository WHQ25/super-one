import { execFile } from 'node:child_process'
import type {
  IosSimulatorCreateRequest,
  IosSimulatorDevice,
  IosSimulatorDeviceTypeOption,
  IosSimulatorRuntimeOption,
  IosSimulatorStatus,
} from '@superone/shared/ios-simulator'

export interface SimctlCommandRunner {
  /** `input` is written to the child's stdin, which is how `simctl pbcopy` is fed. */
  runText(args: string[], input?: string): Promise<string>
}

function execFileText(file: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file, args, {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        // simctl decodes anything it reads on stdin using the process locale, and
        // falls back to Mac Roman when there is none. Electron's children inherit
        // whatever the launching shell exported, which under Finder is nothing at
        // all, so `pbcopy` silently turned every UTF-8 byte of Chinese into its Mac
        // Roman lookalike -- 你好 arrived as `‰Ω†Â·Ω`. Measured both ways against a
        // booted device: identical bytes round-trip perfectly once this is set.
        ...(input === undefined ? {} : { env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }),
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).trim()))
          return
        }
        resolve(stdout)
      },
    )
    // Closing stdin matters even with nothing to say: pbcopy reads until EOF.
    if (input !== undefined) child.stdin?.end(input, 'utf8')
  })
}

const defaultRunner: SimctlCommandRunner = {
  runText: (args, input) => execFileText('/usr/bin/xcrun', args, input),
}

interface RawSimctlDevice {
  udid?: unknown
  name?: unknown
  deviceTypeIdentifier?: unknown
  state?: unknown
  isAvailable?: unknown
  availabilityError?: unknown
}

function runtimeDisplayName(identifier: string): string {
  const suffix = identifier.split('.').pop() ?? identifier
  return suffix
    .replace(/^SimRuntime\./, '')
    // xrOS is the identifier Apple ships; visionOS is what the product is called.
    .replace(/^xrOS-/, 'visionOS-')
    .replace(/-/g, ' ')
    // Every platform, not just iOS: the launcher shows these version numbers verbatim.
    .replace(/^([A-Za-z]+) (\d+) (\d+)$/, '$1 $2.$3')
}

export function parseSimctlDevices(raw: string): IosSimulatorDevice[] {
  const parsed = JSON.parse(raw) as { devices?: Record<string, RawSimctlDevice[]> }
  const rows: IosSimulatorDevice[] = []
  for (const [runtimeIdentifier, devices] of Object.entries(parsed.devices ?? {})) {
    if (!Array.isArray(devices)) continue
    for (const entry of devices) {
      if (typeof entry.udid !== 'string' || typeof entry.name !== 'string') continue
      const state = typeof entry.state === 'string' ? entry.state : 'Unknown'
      const available = entry.isAvailable !== false
      rows.push({
        udid: entry.udid,
        name: entry.name,
        runtimeIdentifier,
        runtimeName: runtimeDisplayName(runtimeIdentifier),
        state,
        booted: state === 'Booted',
        available,
        ...(typeof entry.deviceTypeIdentifier === 'string'
          ? { deviceTypeIdentifier: entry.deviceTypeIdentifier }
          : {}),
        ...(typeof entry.availabilityError === 'string'
          ? { availabilityError: entry.availabilityError }
          : {}),
        ownedBySuperOne: false,
      })
    }
  }
  return rows.sort((a, b) => {
    if (a.booted !== b.booted) return a.booted ? -1 : 1
    const runtime = b.runtimeName.localeCompare(a.runtimeName, undefined, { numeric: true })
    return runtime || a.name.localeCompare(b.name)
  })
}

interface RawSimctlRuntime {
  identifier?: unknown
  version?: unknown
  isAvailable?: unknown
  supportedDeviceTypes?: unknown
}

function parseDeviceTypes(raw: unknown): IosSimulatorDeviceTypeOption[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry: Record<string, unknown>) =>
    typeof entry?.identifier === 'string' && typeof entry.name === 'string'
      ? [{
        identifier: entry.identifier,
        name: entry.name,
        productFamily: typeof entry.productFamily === 'string' ? entry.productFamily : 'Other',
      }]
      : [])
}

export function parseSimctlRuntimes(raw: string): IosSimulatorRuntimeOption[] {
  const parsed = JSON.parse(raw) as { runtimes?: RawSimctlRuntime[] }
  const byIdentifier = new Map<string, IosSimulatorRuntimeOption>()
  for (const entry of parsed.runtimes ?? []) {
    if (typeof entry.identifier !== 'string' || entry.isAvailable === false) continue
    // Two Xcode installs can advertise the same runtime; the first wins.
    if (byIdentifier.has(entry.identifier)) continue
    byIdentifier.set(entry.identifier, {
      identifier: entry.identifier,
      name: runtimeDisplayName(entry.identifier),
      version: typeof entry.version === 'string' ? entry.version : '',
      deviceTypes: parseDeviceTypes(entry.supportedDeviceTypes),
    })
  }
  return [...byIdentifier.values()]
    .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
}

/** The Xcode developer directory `xcode-select` points at, e.g. `/Applications/Xcode.app/Contents/Developer`. */
export async function selectedDeveloperDirectory(): Promise<string> {
  return (await execFileText('/usr/bin/xcode-select', ['-p'])).trim()
}

/**
 * Whether `xcode-select -p` points at an Xcode.app.
 *
 * Command Line Tools ship `xcrun` and not `simctl`. Asking `xcrun` for it throws
 * "unable to find utility simctl", and on a Mac with no developer tools at all
 * `xcrun` / `xcodebuild` open the Xcode install prompt. This check is only
 * `xcode-select -p`, which does neither.
 */
export async function fullXcodeSelected(): Promise<boolean> {
  if (process.platform !== 'darwin') return false
  const developer = await selectedDeveloperDirectory().catch(() => '')
  return developer.includes('.app/Contents/Developer')
}

async function readDeveloperStatus(): Promise<Omit<IosSimulatorStatus, 'helper' | 'previewMode'>> {
  if (process.platform !== 'darwin') {
    return {
      supported: false,
      platform: process.platform,
      developerDirectory: null,
      xcodeVersion: null,
      xcodeBuild: null,
      simctlPath: null,
      error: 'iOS Simulator is available only on macOS.',
    }
  }
  try {
    const [developerDirectory, version, simctlPath] = await Promise.all([
      selectedDeveloperDirectory(),
      execFileText('/usr/bin/xcodebuild', ['-version']),
      execFileText('/usr/bin/xcrun', ['--find', 'simctl']),
    ])
    const lines = version.trim().split(/\r?\n/)
    const isFullXcode = developerDirectory.includes('.app/Contents/Developer')
    return {
      supported: isFullXcode,
      platform: process.platform,
      developerDirectory,
      xcodeVersion: lines[0] ?? null,
      xcodeBuild: lines.find((line) => line.startsWith('Build version '))?.slice('Build version '.length) ?? null,
      simctlPath: simctlPath.trim(),
      ...(!isFullXcode
        ? { error: 'xcode-select must point to a full Xcode installation, not CommandLineTools.' }
        : {}),
    }
  } catch (error) {
    return {
      supported: false,
      platform: process.platform,
      developerDirectory: null,
      xcodeVersion: null,
      xcodeBuild: null,
      simctlPath: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export class SimctlClient {
  private readonly canList: () => Promise<boolean>

  constructor(
    private readonly runner: SimctlCommandRunner = defaultRunner,
    canList?: () => Promise<boolean>,
  ) {
    // A stand-in runner already is simctl. The host check is only for the real
    // `xcrun`, so a test double is not skipped on a machine without Xcode.
    this.canList = canList ?? (runner === defaultRunner ? fullXcodeSelected : async () => true)
  }

  async appearance(udid: string): Promise<'light' | 'dark' | null> {
    const output = (await this.runner.runText(['simctl', 'ui', udid, 'appearance'])).trim().toLowerCase()
    return output === 'light' || output === 'dark' ? output : null
  }

  async setAppearance(udid: string, value: 'light' | 'dark'): Promise<void> {
    await this.runner.runText(['simctl', 'ui', udid, 'appearance', value])
  }

  async contentSize(udid: string): Promise<string> {
    return (await this.runner.runText(['simctl', 'ui', udid, 'content_size'])).trim().toLowerCase()
  }

  async setContentSize(udid: string, value: string): Promise<void> {
    await this.runner.runText(['simctl', 'ui', udid, 'content_size', value])
  }

  async setLocation(udid: string, latitude: number, longitude: number): Promise<void> {
    await this.runner.runText(['simctl', 'location', udid, 'set', `${latitude},${longitude}`])
  }

  async clearLocation(udid: string): Promise<void> {
    await this.runner.runText(['simctl', 'location', udid, 'clear'])
  }

  async status(): Promise<Omit<IosSimulatorStatus, 'helper' | 'previewMode'>> {
    return readDeveloperStatus()
  }

  async listDevices(): Promise<IosSimulatorDevice[]> {
    // No simulators exist without a full Xcode. Returning that empty catalog,
    // instead of spawning `xcrun simctl`, is what keeps a connected phone
    // listable: the device tools read every platform, and this error used to
    // fail the whole call.
    if (!(await this.canList())) return []
    return parseSimctlDevices(await this.runner.runText(['simctl', 'list', 'devices', '--json']))
  }

  /** Maps a device type identifier to the bundle that holds its artwork. */
  async listDeviceTypeBundles(): Promise<Map<string, string>> {
    const raw = await this.runner.runText(['simctl', 'list', 'devicetypes', '--json'])
    const parsed = JSON.parse(raw) as { devicetypes?: { identifier?: unknown; bundlePath?: unknown }[] }
    const bundles = new Map<string, string>()
    for (const entry of parsed.devicetypes ?? []) {
      if (typeof entry.identifier === 'string' && typeof entry.bundlePath === 'string') {
        bundles.set(entry.identifier, entry.bundlePath)
      }
    }
    return bundles
  }

  /**
   * Puts text on the device's own pasteboard.
   *
   * Nothing calls this today — text reaches the guest through the helper's
   * accessibility bridge, which needs no pasteboard and clobbers nothing. It is kept
   * because it is the one remaining channel that goes through UIKit's REAL insertion
   * path: if writing `AXValue` ever turns out not to notify the app (a controlled
   * React Native field whose JS state never learns it changed would look exactly like
   * that), pasteboard + a Cmd-V keystroke is the fallback, and rebuilding the stdin
   * plumbing under it — see `runText`, which exists for this and for the locale
   * handling that stops `pbcopy` mangling UTF-8 — would be the expensive part.
   */
  async writePasteboard(udid: string, text: string): Promise<void> {
    await this.runner.runText(['simctl', 'pbcopy', udid], text)
  }

  async listRuntimes(): Promise<IosSimulatorRuntimeOption[]> {
    return parseSimctlRuntimes(await this.runner.runText(['simctl', 'list', 'runtimes', '--json']))
  }

  async create(request: IosSimulatorCreateRequest): Promise<string> {
    const name = request.name.trim()
    if (!name) throw new Error('A simulator name is required.')
    const udid = await this.runner.runText([
      'simctl', 'create', name, request.deviceTypeIdentifier, request.runtimeIdentifier,
    ])
    return udid.trim()
  }

  async boot(udid: string): Promise<void> {
    const current = (await this.listDevices()).find((device) => device.udid === udid)
    if (!current) throw new Error(`Simulator ${udid} was not found.`)
    if (!current.available) throw new Error(current.availabilityError ?? `Simulator ${udid} is unavailable.`)
    if (current.booted) return
    await this.runner.runText(['simctl', 'boot', udid])
    await this.runner.runText(['simctl', 'bootstatus', udid, '-b'])
  }

  async shutdown(udid: string): Promise<void> {
    const current = (await this.listDevices()).find((device) => device.udid === udid)
    if (!current?.booted) return
    await this.runner.runText(['simctl', 'shutdown', udid])
  }
}
