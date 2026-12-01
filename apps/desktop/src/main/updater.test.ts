import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

let downgradeDuringCheck: boolean | undefined

/**
 * Mirrors electron-updater 6.7.3 `MacUpdater.quitAndInstall`
 * (`electron-updater/out/MacUpdater.js`). The real method only calls
 * `nativeUpdater.checkForUpdates()` when the zip is unstaged AND
 * `autoInstallOnAppQuit` is false — the deadlock we hit.
 */
function runMacQuitAndInstall(): void {
  if (autoUpdater.squirrelDownloadedUpdate) return
  if (!autoUpdater.autoInstallOnAppQuit) nativeUpdater.checkForUpdates()
}

const nativeUpdater = {
  checkForUpdates: vi.fn(() => {
    autoUpdater.squirrelDownloadedUpdate = true
  }),
}

const autoUpdater = {
  channel: '',
  allowDowngrade: false,
  autoDownload: true,
  autoInstallOnAppQuit: false,
  forceDevUpdateConfig: false,
  logger: null as unknown,
  squirrelDownloadedUpdate: false,
  nativeUpdater,
  on: vi.fn(),
  checkForUpdates: vi.fn(() => {
    downgradeDuringCheck = autoUpdater.allowDowngrade
    return Promise.resolve(null)
  }),
  downloadUpdate: vi.fn(() => Promise.resolve(null)),
  quitAndInstall: vi.fn(runMacQuitAndInstall),
}

vi.mock('electron-updater', () => ({ default: { autoUpdater } }))
vi.mock('electron', () => ({ BrowserWindow: class {} }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
// Not a bridge build: the updater must reach Squirrel as before.
const identity = vi.hoisted(() => ({ retired: false, init: vi.fn(async () => {}) }))
vi.mock('./variant', () => ({ isRetiredMacBundle: () => identity.retired }))
vi.mock('./mac-identity-migration', () => ({
  initIdentityMigration: identity.init,
  isQuittingForMigrationInstall: () => false,
}))

vi.mock('./harness/service', () => ({
  prefetchEnabledHarnessesForAppUpdate: vi.fn(async () => ({ prepared: [], failed: [] })),
}))

const {
  initUpdater,
  checkForUpdates,
  downloadUpdate,
  installUpdate,
  isInstallingUpdate,
  retryUpdateHarnessPrefetch,
  getUpdateMenuState,
  getUpdaterState,
  getUpdaterSnapshot,
  setUpdaterWindow,
  startUpdateToVersion,
} = await import('./updater')

const { prefetchEnabledHarnessesForAppUpdate } = await import('./harness/service')

describe('update check scheduling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    autoUpdater.checkForUpdates.mockClear()
    autoUpdater.downloadUpdate.mockClear()
    autoUpdater.quitAndInstall.mockClear()
    nativeUpdater.checkForUpdates.mockClear()
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.squirrelDownloadedUpdate = false
    vi.mocked(prefetchEnabledHarnessesForAppUpdate).mockClear()
    vi.mocked(prefetchEnabledHarnessesForAppUpdate).mockResolvedValue({
      prepared: [],
      failed: [],
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('checks once on startup and never again on a timer', () => {
    initUpdater({ isDestroyed: () => true } as never)
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(24 * 60 * 60 * 1000)
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('disables autoDownload so the user must start the fetch', () => {
    initUpdater({ isDestroyed: () => true } as never)
    expect(autoUpdater.autoDownload).toBe(false)
  })

  it('keeps autoInstallOnAppQuit off until harness pre-fetch succeeds', () => {
    initUpdater({ isDestroyed: () => true } as never)
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false)
  })

  it('still checks on demand when the user asks manually', () => {
    initUpdater({ isDestroyed: () => true } as never)
    checkForUpdates()
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('starts the download only when downloadUpdate is called', () => {
    initUpdater({ isDestroyed: () => true } as never)
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled()
    downloadUpdate()
    expect(autoUpdater.downloadUpdate).toHaveBeenCalledOnce()
  })
})

describe('atomic app + harness package', () => {
  beforeEach(() => {
    autoUpdater.on.mockClear()
    autoUpdater.quitAndInstall.mockClear()
    autoUpdater.downloadUpdate.mockClear()
    nativeUpdater.checkForUpdates.mockClear()
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.squirrelDownloadedUpdate = false
    vi.mocked(prefetchEnabledHarnessesForAppUpdate).mockReset()
    vi.mocked(prefetchEnabledHarnessesForAppUpdate).mockResolvedValue({
      prepared: [],
      failed: [],
    })
    initUpdater({ isDestroyed: () => true } as never)
  })

  function handler(event: string): ((info: { version: string }) => void) | undefined {
    return autoUpdater.on.mock.calls.find(([name]: [string]) => name === event)?.[1] as
      | ((info: { version: string }) => void)
      | undefined
  }

  it('does not mark ready until harness pre-fetch succeeds', async () => {
    const downloaded = handler('update-downloaded')
    expect(downloaded).toBeTypeOf('function')
    downloaded!({ version: '1.2.3' })
    await vi.waitFor(() => {
      expect(prefetchEnabledHarnessesForAppUpdate).toHaveBeenCalledWith(
        '1.2.3',
        expect.any(Function),
      )
    })
    await vi.waitFor(() => {
      expect(getUpdaterState()).toBe('downloaded')
    })
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true)
    expect(nativeUpdater.checkForUpdates).toHaveBeenCalledOnce()
    installUpdate()
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce()
    expect(isInstallingUpdate()).toBe(true)
  })

  it('does not restage Squirrel.Mac when it already has the zip', async () => {
    autoUpdater.squirrelDownloadedUpdate = true
    handler('update-downloaded')!({ version: '1.2.3' })
    await vi.waitFor(() => {
      expect(getUpdaterState()).toBe('downloaded')
    })
    expect(nativeUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('forces a Squirrel fetch on Restart if staging has not finished', async () => {
    handler('update-downloaded')!({ version: '1.2.3' })
    await vi.waitFor(() => {
      expect(getUpdaterState()).toBe('downloaded')
    })
    nativeUpdater.checkForUpdates.mockClear()
    autoUpdater.squirrelDownloadedUpdate = false
    autoUpdater.autoInstallOnAppQuit = true
    installUpdate()
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false)
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce()
    // Real MacUpdater.quitAndInstall only fetches when the flag is false.
    expect(nativeUpdater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('bare quitAndInstall after harness-ready does not notify Squirrel', async () => {
    handler('update-downloaded')!({ version: '1.2.3' })
    await vi.waitFor(() => {
      expect(getUpdaterState()).toBe('downloaded')
    })
    nativeUpdater.checkForUpdates.mockClear()
    autoUpdater.squirrelDownloadedUpdate = false
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.quitAndInstall()
    expect(nativeUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('blocks Restart and exposes harness-error when pre-fetch fails', async () => {
    vi.mocked(prefetchEnabledHarnessesForAppUpdate).mockResolvedValue({
      prepared: [],
      failed: [{ id: 'claude', error: 'network down' }],
    })
    handler('update-downloaded')!({ version: '1.2.4' })
    await vi.waitFor(() => {
      expect(getUpdaterState()).toBe('harness-error')
    })
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false)
    installUpdate()
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(getUpdateMenuState()).toEqual({
      label: 'Retry Harness Download',
      enabled: true,
    })
  })

  it('retries harness pre-fetch without re-downloading the app', async () => {
    vi.mocked(prefetchEnabledHarnessesForAppUpdate)
      .mockResolvedValueOnce({
        prepared: [],
        failed: [{ id: 'claude', error: 'boom' }],
      })
      .mockResolvedValueOnce({ prepared: [{ id: 'claude', runtimeVersion: '1', reused: false }], failed: [] })

    handler('update-downloaded')!({ version: '2.0.0' })
    await vi.waitFor(() => expect(getUpdaterState()).toBe('harness-error'))

    retryUpdateHarnessPrefetch()
    await vi.waitFor(() => expect(getUpdaterState()).toBe('downloaded'))
    expect(prefetchEnabledHarnessesForAppUpdate).toHaveBeenCalledTimes(2)
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled()
  })
})

describe('update lane', () => {
  it('never enables downgrade', () => {
    // Each variant has exactly one update lane baked into its app-update.yml,
    // so nothing assigns autoUpdater.channel at runtime. That matters: the
    // channel setter force-sets allowDowngrade = true (electron-updater
    // AppUpdater), which is how the old per-user channel preference silently
    // left every user who had set one running with downgrades allowed.
    autoUpdater.allowDowngrade = true
    initUpdater({ isDestroyed: () => true } as never)
    expect(autoUpdater.allowDowngrade).toBe(false)
  })
})

describe('update-available menu state', () => {
  beforeEach(() => {
    autoUpdater.on.mockClear()
    initUpdater({ isDestroyed: () => true } as never)
  })

  it('offers Download Update when an update is available', () => {
    const availableHandler = autoUpdater.on.mock.calls.find(
      ([event]: [string]) => event === 'update-available',
    )?.[1] as ((info: { version: string }) => void) | undefined
    expect(availableHandler).toBeTypeOf('function')
    availableHandler!({ version: '1.2.3' })
    expect(getUpdaterState()).toBe('available')
    expect(getUpdateMenuState()).toEqual({ label: 'Download Update', enabled: true })
  })
})

describe('MacUpdater contract (electron-updater 6.7.3)', () => {
  const requireFromHere = createRequire(import.meta.url)
  const src = readFileSync(requireFromHere.resolve('electron-updater/out/MacUpdater.js'), 'utf8')

  beforeEach(() => {
    nativeUpdater.checkForUpdates.mockClear()
    autoUpdater.quitAndInstall.mockClear()
    autoUpdater.squirrelDownloadedUpdate = false
    autoUpdater.autoInstallOnAppQuit = false
  })

  it('still gates the download-time Squirrel fetch on autoInstallOnAppQuit', () => {
    expect(src).toMatch(
      /if \(this\.autoInstallOnAppQuit\)[\s\S]*?this\.nativeUpdater\.checkForUpdates\(\)/,
    )
  })

  it('still skips the Restart-time Squirrel fetch when autoInstallOnAppQuit is true', () => {
    expect(src).toMatch(
      /if \(!this\.autoInstallOnAppQuit\)[\s\S]*?this\.nativeUpdater\.checkForUpdates\(\)/,
    )
  })

  it('quitAndInstall fetches only when the zip is unstaged and autoInstallOnAppQuit is false', () => {
    autoUpdater.squirrelDownloadedUpdate = false
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.quitAndInstall()
    expect(nativeUpdater.checkForUpdates).not.toHaveBeenCalled()

    autoUpdater.quitAndInstall()
    expect(nativeUpdater.checkForUpdates).not.toHaveBeenCalled()

    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.quitAndInstall()
    expect(nativeUpdater.checkForUpdates).toHaveBeenCalledOnce()

    nativeUpdater.checkForUpdates.mockClear()
    autoUpdater.squirrelDownloadedUpdate = true
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.quitAndInstall()
    expect(nativeUpdater.checkForUpdates).not.toHaveBeenCalled()
  })
})

describe('renderer catch-up', () => {
  type FakeWindow = { isDestroyed: () => boolean; webContents: { send: (channel: string, event: unknown) => void } }

  function fakeWindow(sent: unknown[], destroyed = false): FakeWindow {
    return {
      isDestroyed: () => destroyed,
      webContents: { send: (_channel, event) => { sent.push(event) } },
    }
  }

  function fire(event: string, info: unknown): void {
    const handler = autoUpdater.on.mock.calls.find(([name]: [string]) => name === event)?.[1] as
      | ((info: unknown) => void)
      | undefined
    handler?.(info)
  }

  beforeEach(() => {
    autoUpdater.on.mockClear()
  })

  it('keeps the last event so a renderer that mounted after the check can pull it', () => {
    initUpdater({ isDestroyed: () => true } as never)
    fire('update-available', { version: '9.9.9' })

    expect(getUpdaterSnapshot()).toMatchObject({ type: 'available', version: '9.9.9' })
  })

  it('starts from a clean snapshot on init so a stale version is never replayed', () => {
    initUpdater({ isDestroyed: () => true } as never)
    fire('update-available', { version: '9.9.9' })
    initUpdater({ isDestroyed: () => true } as never)

    expect(getUpdaterSnapshot()).toBeNull()
  })

  it('pushes to a window attached after init instead of the destroyed original', () => {
    const sent: unknown[] = []
    initUpdater({ isDestroyed: () => true } as never)
    setUpdaterWindow(fakeWindow(sent) as never)

    fire('update-available', { version: '9.9.9' })

    expect(sent).toEqual([{ type: 'available', version: '9.9.9', releaseNotes: undefined }])
  })

  it('never touches Squirrel in a bridge build and hands the window to the migration flow', async () => {
    // The bridge runs under the retired bundle id: its feed is frozen at
    // itself, and any Squirrel check would only produce errors. The
    // migration module announces itself through the same event channel.
    identity.retired = true
    const checksBefore = autoUpdater.checkForUpdates.mock.calls.length
    try {
      initUpdater({ isDestroyed: () => true } as never)
      expect(autoUpdater.checkForUpdates.mock.calls.length).toBe(checksBefore)
      expect(identity.init).toHaveBeenCalledTimes(1)
    } finally {
      identity.retired = false
    }
  })
})

describe('update to a controller\'s version', () => {
  function handler(event: string): ((info: { version: string }) => void) {
    return autoUpdater.on.mock.calls.findLast(([name]: [string]) => name === event)?.[1] as (info: { version: string }) => void
  }

  beforeEach(() => {
    autoUpdater.on.mockClear()
    autoUpdater.quitAndInstall.mockClear()
    autoUpdater.downloadUpdate.mockClear()
    autoUpdater.squirrelDownloadedUpdate = true
    vi.mocked(prefetchEnabledHarnessesForAppUpdate).mockResolvedValue({ prepared: [], failed: [] })
    initUpdater({ isDestroyed: () => true } as never)
  })

  it('refuses a feed that offers another version, without downloading', async () => {
    autoUpdater.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } } as never)
    await expect(startUpdateToVersion('1.5.0')).rejects.toMatchObject({ code: 'failed_precondition' })
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('downloads the offered version, prepares harnesses, then restarts', async () => {
    autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      handler('update-available')({ version: '1.5.0' })
      return { isUpdateAvailable: true, updateInfo: { version: '1.5.0' } } as never
    })
    autoUpdater.downloadUpdate.mockImplementationOnce(async () => {
      handler('update-downloaded')({ version: '1.5.0' })
      return null
    })
    await startUpdateToVersion('1.5.0')
    await vi.waitFor(() => expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce())
    expect(prefetchEnabledHarnessesForAppUpdate).toHaveBeenCalledWith('1.5.0', expect.any(Function))
    expect(isInstallingUpdate()).toBe(true)
  })
})
