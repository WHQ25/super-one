import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  discoverApps: vi.fn(),
  discoverProjectApps: vi.fn(),
  listInstalledApps: vi.fn(),
  resolveAppIconDataUri: vi.fn(),
  searchMentions: vi.fn(),
  capabilityIds: ['computer'] as string[],
  chromeConnected: false,
  connectedBrowsers: [] as string[],
}))

vi.mock('electron', () => ({
  nativeImage: {
    createFromPath: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 64, height: 64 }),
      toDataURL: () => 'data:image/png;base64,bWluaQ==',
    }),
  },
}))
vi.mock('../app-settings-service', () => ({ readAppSettings: () => ({}) }))
vi.mock('../computer-use/app-icon-resolver', () => ({ resolveAppIconDataUri: mocks.resolveAppIconDataUri }))
vi.mock('../computer-use/resolve-installed-app', () => ({ listInstalledApps: mocks.listInstalledApps }))
vi.mock('../miniapp/desktop-miniapp-runtime', () => ({
  getDesktopMiniAppRuntime: () => ({
    service: {
      discoverUserApps: mocks.discoverApps,
      discoverProjectApps: mocks.discoverProjectApps,
    },
  }),
}))
vi.mock('./discover-resources', () => ({ discoverAllAgents: () => [] }))
vi.mock('./fuzzy-file-search', () => ({ searchMentions: mocks.searchMentions }))
vi.mock('../session/agent-profiles', () => ({ listAgentMentionTargets: () => [] }))
vi.mock('@superone/shared/mention-capabilities', () => ({ availableMentionCapabilityIds: () => mocks.capabilityIds }))
vi.mock('../browser/chrome-bridge-hub', () => ({
  chromeBridgeHub: {
    get connected() { return mocks.chromeConnected },
    browsers: () => mocks.connectedBrowsers,
  },
}))

vi.mock('../remote/environment-mention-targets', () => ({ readEnvironmentMentionTargets: async () => [{ role: 'local', id: 'this-host', label: 'This host', status: 'connected' }] }))

import { readMentionCatalog, searchRemoteMentions } from './remote-mention-search'

describe('remote mention app results', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.discoverApps.mockResolvedValue([])
    mocks.discoverProjectApps.mockResolvedValue([])
    mocks.listInstalledApps.mockResolvedValue([])
    mocks.resolveAppIconDataUri.mockResolvedValue(null)
    mocks.searchMentions.mockReturnValue([{ kind: 'file', path: 'src/App.tsx' }])
    mocks.capabilityIds = ['computer']
    mocks.chromeConnected = false
    mocks.connectedBrowsers = []
  })

  it('returns desktop and miniapp identities with bounded PNG artwork', async () => {
    mocks.discoverApps.mockResolvedValue([{ id: 'board', manifest: { name: 'Board', logo: 'logo.png' }, installDir: '/apps/board' }])
    mocks.listInstalledApps.mockResolvedValue([{ app: 'Editor', bundleId: 'com.example.Editor', path: '/Applications/Editor.app', aliases: ['Code Editor'] }])
    mocks.resolveAppIconDataUri.mockResolvedValue('data:image/png;base64,ZGVza3RvcA==')

    const result = await searchRemoteMentions('/project', '/project', 'd')

    expect(result.items).toEqual([
      expect.objectContaining({ kind: 'miniapp', path: 'board', label: 'Board', iconDataUri: 'data:image/png;base64,bWluaQ==' }),
      expect.objectContaining({ kind: 'desktop-app', path: 'com.example.Editor', label: 'Editor', iconDataUri: 'data:image/png;base64,ZGVza3RvcA==' }),
      { kind: 'file', path: 'src/App.tsx' },
    ])
  })

  it('ranks desktop apps by name, id, or alias before cutting the list', async () => {
    mocks.listInstalledApps.mockResolvedValue([
      ...Array.from({ length: 12 }, (_, index) => ({ app: `Rechrome ${index}`, bundleId: `com.example.r${index}`, aliases: [] })),
      { app: '谷歌浏览器', bundleId: 'com.google.Chrome', aliases: ['Chrome'] },
    ])

    const result = await searchRemoteMentions('/project', '/project', 'chrome')
    const apps = result.items.filter((item) => item.kind === 'desktop-app')

    expect(apps).toHaveLength(12)
    expect(apps[0]).toMatchObject({ path: 'com.google.Chrome' })
  })

  it('keeps file search available when app discovery and icon lookup fail', async () => {
    mocks.discoverApps.mockRejectedValue(new Error('miniapps unavailable'))
    mocks.discoverProjectApps.mockRejectedValue(new Error('project unavailable'))
    mocks.listInstalledApps.mockResolvedValue([{ app: 'Editor', bundleId: 'com.example.Editor', path: '/Applications/Editor.app', aliases: [] }])
    mocks.resolveAppIconDataUri.mockRejectedValue(new Error('icon unavailable'))

    const result = await searchRemoteMentions('/project', '/project', '')

    // An icon that could not be resolved is simply absent, rather than a key
    // holding `undefined` that the wire would carry anyway.
    expect(result.items).toEqual([
      expect.objectContaining({ kind: 'desktop-app', path: 'com.example.Editor' }),
      { kind: 'file', path: 'src/App.tsx' },
    ])
    expect(result.items[0]).not.toHaveProperty('iconDataUri')
  })
})

describe('scoped mention search', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.discoverApps.mockResolvedValue([])
    mocks.discoverProjectApps.mockResolvedValue([])
    mocks.listInstalledApps.mockResolvedValue([])
    mocks.resolveAppIconDataUri.mockResolvedValue(null)
    mocks.searchMentions.mockReturnValue([])
  })

  it('confines the crawl to the directory the client is browsing', async () => {
    await searchRemoteMentions('/project', '/worktree', 'app', { scopeDir: 'src/' })
    expect(mocks.searchMentions).toHaveBeenCalledWith(['/worktree'], 'app', [], 20, 'src/')
  })

  it('searches the session cwd alongside its extra roots, never twice', async () => {
    await searchRemoteMentions('/project', '/worktree', 'app', { additionalDirs: ['/shared', '/worktree'] })
    expect(mocks.searchMentions).toHaveBeenCalledWith(['/worktree', '/shared'], 'app', [], 20, undefined)
  })

  it('reports the cwd and the options it honoured', async () => {
    // A client cannot tell a scoped answer from an older host's project-wide
    // one otherwise, and the unscoped top-20 may hold no in-scope file at all.
    const result = await searchRemoteMentions('/project', '/worktree', 'app', { scopeDir: 'src/' })
    expect(result.cwd).toBe('/worktree')
    expect(result.appliedOptions).toEqual({ scopeDir: true, additionalDirs: false, iconsById: false })
  })

  it('says it applied nothing when nothing was asked for', async () => {
    const result = await searchRemoteMentions('/project', '/project', 'app')
    expect(result.appliedOptions).toEqual({ scopeDir: false, additionalDirs: false, iconsById: false })
  })
})

describe('icons over the wire', () => {
  beforeEach(async () => {
    // The registry is process-wide; one case's ids would otherwise answer the next.
    const { resetMentionIconRegistry } = await import('./remote-mention-icons')
    resetMentionIconRegistry()
    vi.clearAllMocks()
    mocks.discoverApps.mockResolvedValue([])
    mocks.discoverProjectApps.mockResolvedValue([])
    mocks.listInstalledApps.mockResolvedValue([
      { app: 'Editor', bundleId: 'com.example.Editor', path: '/Applications/Editor.app', aliases: [] },
    ])
    mocks.resolveAppIconDataUri.mockResolvedValue('data:image/png;base64,ZGVza3RvcA==')
    mocks.searchMentions.mockReturnValue([])
  })

  it('inlines the bytes for a client that has nowhere to cache them', async () => {
    const result = await searchRemoteMentions('/project', '/project', 'ed')
    expect(result.items[0]).toMatchObject({ iconDataUri: 'data:image/png;base64,ZGVza3RvcA==' })
    expect(result.items[0]).not.toHaveProperty('iconId')
  })

  it('sends an id instead once the client says it caches', async () => {
    // A phone re-runs this on every keystroke; the icons are most of the answer.
    const result = await searchRemoteMentions('/project', '/project', 'ed', { iconsById: true })
    expect(result.items[0]).not.toHaveProperty('iconDataUri')
    expect(result.items[0]).toMatchObject({ iconId: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(result.appliedOptions).toMatchObject({ iconsById: true })
  })

  it('gives the same artwork the same id, so two rows cost one fetch', async () => {
    mocks.listInstalledApps.mockResolvedValue([
      { app: 'Editor', bundleId: 'com.example.Editor', path: '/a.app', aliases: [] },
      { app: 'Editor 2', bundleId: 'com.example.Editor2', path: '/b.app', aliases: [] },
    ])
    const result = await searchRemoteMentions('/project', '/project', 'ed', { iconsById: true })
    const ids = result.items.map((item) => (item as { iconId?: string }).iconId)
    expect(ids[0]).toBe(ids[1])
  })

  it('answers a later lookup with the bytes it registered', async () => {
    const { lookupMentionIcons } = await import('./remote-mention-icons')
    const result = await searchRemoteMentions('/project', '/project', 'ed', { iconsById: true })
    const id = (result.items[0] as { iconId: string }).iconId
    expect(lookupMentionIcons([id])).toEqual({ [id]: 'data:image/png;base64,ZGVza3RvcA==' })
    expect(lookupMentionIcons(['never-registered'])).toEqual({})
  })
})


describe('host mention metadata catalog', () => {
  it('lists all host apps without crawling files or extracting every native app icon', async () => {
    mocks.discoverApps.mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({ id: `board-${i}`, manifest: { name: `Board ${i}` }, installDir: `/apps/${i}` })))
    mocks.discoverProjectApps.mockResolvedValue([])
    mocks.listInstalledApps.mockResolvedValue(Array.from({ length: 30 }, (_, i) => ({ app: `Editor ${i}`, bundleId: `editor-${i}`, aliases: [] })))
    mocks.resolveAppIconDataUri.mockClear()
    mocks.searchMentions.mockClear()
    const catalog = await readMentionCatalog('/node/project')
    expect(mocks.discoverProjectApps).toHaveBeenLastCalledWith('/node/project')
    expect(catalog.apps).toHaveLength(50)
    expect(catalog.capabilityIds).toEqual(['computer'])
    expect(catalog.chromeBridgeConnected).toBe(false)
    expect(catalog.environments?.[0]?.id).toBe('this-host')
    expect(mocks.resolveAppIconDataUri).not.toHaveBeenCalled()
    expect(mocks.searchMentions).not.toHaveBeenCalled()
  })

  it('lists only Chromium browsers when Computer Use is off and the extension is connected', async () => {
    mocks.capabilityIds = []
    mocks.chromeConnected = true
    mocks.connectedBrowsers = ['chrome', 'arc']
    mocks.discoverApps.mockResolvedValue([])
    mocks.discoverProjectApps.mockResolvedValue([])
    mocks.listInstalledApps.mockResolvedValue([
      { app: 'Safari', bundleId: 'com.apple.Safari', aliases: [] },
      { app: 'Google Chrome', bundleId: 'com.google.Chrome', aliases: ['Chrome'] },
      { app: 'Arc', bundleId: 'company.thebrowser.Browser', aliases: [] },
    ])
    const catalog = await readMentionCatalog('/node/project')
    expect(catalog.chromeBridgeConnected).toBe(true)
    expect(catalog.connectedBrowsers).toEqual(['chrome', 'arc'])
    expect(catalog.apps.map((app) => app.path)).toEqual(['com.google.Chrome', 'company.thebrowser.Browser'])
  })

  it('omits a Chromium browser whose extension is not connected', async () => {
    mocks.capabilityIds = []
    mocks.chromeConnected = true
    mocks.connectedBrowsers = ['chrome']
    mocks.discoverApps.mockResolvedValue([])
    mocks.discoverProjectApps.mockResolvedValue([])
    mocks.listInstalledApps.mockResolvedValue([
      { app: 'Google Chrome', bundleId: 'com.google.Chrome', aliases: [] },
      { app: 'Arc', bundleId: 'company.thebrowser.Browser', aliases: [] },
    ])
    const catalog = await readMentionCatalog('/node/project')
    expect(catalog.apps.map((app) => app.path)).toEqual(['com.google.Chrome'])
  })
})
