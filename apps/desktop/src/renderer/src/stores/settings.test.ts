import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ResourceScope, SkillInfo } from '@superone/shared/agent-types'

vi.mock('./app', () => ({
  selectSettingsProjectPath: (state: { currentFolder: string | null }) => state.currentFolder,
  useAppStore: {
    getState: vi.fn(() => ({ currentFolder: '/project', settingsProvider: 'claude' })),
  },
}))

const mockWindowApp = {
  toggleMcpConfig: vi.fn().mockResolvedValue(undefined),
  codexToggleMcpConfig: vi.fn().mockResolvedValue(undefined),
  dshToggleMcpConfig: vi.fn().mockResolvedValue(undefined),
  checkMcpServers: vi.fn().mockResolvedValue({ status: [], meta: {} }),
  getMcpMetaCache: vi.fn().mockResolvedValue({}),
  probeMcpIcons: vi.fn().mockResolvedValue(undefined),
  listMcpLibrary: vi.fn().mockResolvedValue([]),
  listInstalledMcpb: vi.fn().mockResolvedValue([]),
  deleteSkill: vi.fn().mockResolvedValue(undefined),
  codexDeleteSkill: vi.fn().mockResolvedValue(undefined),
  listSkills: vi.fn().mockResolvedValue([]),
  codexListSkills: vi.fn().mockResolvedValue([]),
  listMcpConfigs: vi.fn().mockResolvedValue([]),
  codexListMcpConfigs: vi.fn().mockResolvedValue([]),
  dshListMcpConfigs: vi.fn().mockResolvedValue([]),
  saveMcpConfig: vi.fn().mockResolvedValue(undefined),
  codexSaveMcpConfig: vi.fn().mockResolvedValue(undefined),
  dshSaveMcpConfig: vi.fn().mockResolvedValue(undefined),
  deleteMcpConfig: vi.fn().mockResolvedValue(undefined),
  codexDeleteMcpConfig: vi.fn().mockResolvedValue(undefined),
  dshDeleteMcpConfig: vi.fn().mockResolvedValue(undefined),
  deleteMcpLibraryEntry: vi.fn().mockResolvedValue(undefined),
  installSkill: vi.fn().mockResolvedValue(undefined),
  deletePlugin: vi.fn().mockResolvedValue(undefined),
  codexDeletePlugin: vi.fn().mockResolvedValue(undefined),
  listPlugins: vi.fn().mockResolvedValue([]),
  codexListPlugins: vi.fn().mockResolvedValue([]),
  installPlugin: vi.fn().mockResolvedValue(undefined),
  codexInstallPlugin: vi.fn().mockResolvedValue(undefined),
  listMarketplacePlugins: vi.fn().mockResolvedValue([]),
  codexListMarketplacePlugins: vi.fn().mockResolvedValue([]),
  readPlugin: vi.fn().mockResolvedValue(null),
  codexReadPlugin: vi.fn().mockResolvedValue(null),
  readPluginFile: vi.fn().mockResolvedValue(null),
  codexReadPluginFile: vi.fn().mockResolvedValue(null),
  listPlatforms: vi.fn().mockResolvedValue([]),
  listCredentials: vi.fn().mockResolvedValue([]),
  listBindings: vi.fn().mockResolvedValue([]),
  createCredential: vi.fn().mockResolvedValue({ id: 'cred-1' }),
}

const mockWindowAgent = {
  reloadPlugins: vi.fn().mockResolvedValue(true),
  listRemoteCredentials: vi.fn().mockResolvedValue([]),
  listRemoteCustomPlatforms: vi.fn().mockResolvedValue([]),
  listRemoteBindings: vi.fn().mockResolvedValue([]),
}

vi.stubGlobal('window', { app: mockWindowApp, environment: mockWindowAgent })

const { useSettingsStore } = await import('./settings')
const { useAppStore } = await import('./app')
const store = useSettingsStore

function resetStore(overrides: Record<string, unknown> = {}) {
  store.setState({
    mcpConfigs: [],
    mcpStatus: [],
    mcpMeta: {},
    mcpMetaCache: {},
    selectedMcpName: null,
    skills: [],
    skillDetail: null,
    skillFileContent: null,
    skillFilePath: null,
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resetStore()
  vi.mocked(useAppStore.getState).mockReturnValue({
    currentFolder: '/project',
    settingsProvider: 'claude',
  } as ReturnType<typeof useAppStore.getState>)
})

describe('toggleMcpConfig', () => {
  it('should optimistically set status to disabled when disabled=true', async () => {
    resetStore({
      mcpConfigs: [{ name: 'test-server', disabled: false }],
      mcpStatus: [{ name: 'test-server', status: 'running' }],
    })

    const promise = store.getState().toggleMcpConfig('test-server', true, 'user')

    expect(store.getState().mcpConfigs[0].disabled).toBe(true)
    expect(store.getState().mcpStatus[0].status).toBe('disabled')

    await promise
  })

  it('should optimistically set status to pending when disabled=false', async () => {
    resetStore({
      mcpConfigs: [{ name: 'test-server', disabled: true }],
      mcpStatus: [{ name: 'test-server', status: 'disabled' }],
    })

    const promise = store.getState().toggleMcpConfig('test-server', false, 'user')

    expect(store.getState().mcpConfigs[0].disabled).toBe(false)
    expect(store.getState().mcpStatus[0].status).toBe('pending')

    await promise
  })

  it('should update state before IPC call resolves', async () => {
    let ipcResolved = false
    mockWindowApp.toggleMcpConfig.mockImplementation(
      () => new Promise<void>((r) => setTimeout(() => { ipcResolved = true; r() }, 50))
    )

    resetStore({
      mcpConfigs: [{ name: 'srv', disabled: false }],
      mcpStatus: [{ name: 'srv', status: 'running' }],
    })

    const promise = store.getState().toggleMcpConfig('srv', true, 'user')

    expect(ipcResolved).toBe(false)
    expect(store.getState().mcpConfigs[0].disabled).toBe(true)
    expect(store.getState().mcpStatus[0].status).toBe('disabled')

    await promise
  })

  it('should call IPC with correct arguments', async () => {
    resetStore({
      mcpConfigs: [{ name: 'srv', disabled: false }],
      mcpStatus: [{ name: 'srv', status: 'running' }],
    })

    await store.getState().toggleMcpConfig('srv', true, 'project')

    expect(mockWindowApp.toggleMcpConfig).toHaveBeenCalledWith('/project', 'srv', true, 'project')
  })

  it('should use Codex IPC when provider is codex', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'codex',
    } as ReturnType<typeof useAppStore.getState>)
    resetStore({
      codexMcpConfigs: [{ name: 'srv', disabled: false }],
    })

    await store.getState().toggleMcpConfig('srv', true, 'user')

    expect(mockWindowApp.codexToggleMcpConfig).toHaveBeenCalledWith('/project', 'srv', true, 'user')
    expect(mockWindowApp.toggleMcpConfig).not.toHaveBeenCalled()
  })

  it('uses dsh IPC and refreshes dsh configs when provider is dsh', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'dsh',
    } as ReturnType<typeof useAppStore.getState>)
    resetStore({ dshMcpConfigs: [{ name: 'srv', disabled: false }] })

    await store.getState().toggleMcpConfig('srv', true, 'user')

    expect(mockWindowApp.dshToggleMcpConfig).toHaveBeenCalledWith('/project', 'srv', true, 'user')
    expect(mockWindowApp.dshListMcpConfigs).toHaveBeenCalledWith('/project')
    expect(mockWindowApp.toggleMcpConfig).not.toHaveBeenCalled()
  })

  it('should only update the matching server in configs and status', async () => {
    resetStore({
      mcpConfigs: [
        { name: 'a', disabled: false },
        { name: 'b', disabled: false },
      ],
      mcpStatus: [
        { name: 'a', status: 'running' },
        { name: 'b', status: 'running' },
      ],
    })

    const promise = store.getState().toggleMcpConfig('a', true, 'user')

    expect(store.getState().mcpConfigs[0].disabled).toBe(true)
    expect(store.getState().mcpConfigs[1].disabled).toBe(false)
    expect(store.getState().mcpStatus[0].status).toBe('disabled')
    expect(store.getState().mcpStatus[1].status).toBe('running')

    await promise
  })
})

describe('deleteSkill', () => {
  const skillFixture = (sourcePath: string, scope: ResourceScope = 'user') =>
    ({ name: 'my-skill', displayName: 'my-skill', scope, description: '', hasConfig: false, sourcePath }) as SkillInfo

  it('should delete by sourcePath when provider is claude', async () => {
    await store.getState().deleteSkill(skillFixture('/home/.claude/skills/my-skill'))

    expect(mockWindowApp.deleteSkill).toHaveBeenCalledWith('/project', '/home/.claude/skills/my-skill')
    expect(mockWindowApp.codexDeleteSkill).not.toHaveBeenCalled()
  })

  it('should call codex delete path when provider is codex', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'codex',
    } as ReturnType<typeof useAppStore.getState>)

    await store.getState().deleteSkill(skillFixture('/home/.codex/skills/my-skill'))

    expect(mockWindowApp.codexDeleteSkill).toHaveBeenCalledWith('/project', '/home/.codex/skills/my-skill')
    expect(mockWindowApp.deleteSkill).not.toHaveBeenCalled()
  })

  it('should refresh skills list via fetchSkills for claude provider', async () => {
    const refreshed = [{ name: 'remaining-skill' }]
    mockWindowApp.listSkills.mockResolvedValue(refreshed)

    await store.getState().deleteSkill(skillFixture('/home/.claude/skills/my-skill'))

    expect(mockWindowApp.listSkills).toHaveBeenCalledWith('/project')
    expect(store.getState().skills).toEqual(refreshed)
  })

  it('should refresh skills list via fetchCodexSkills for codex provider', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'codex',
    } as ReturnType<typeof useAppStore.getState>)

    const refreshed = [{ name: 'codex-skill' }]
    mockWindowApp.codexListSkills.mockResolvedValue(refreshed)

    await store.getState().deleteSkill(skillFixture('/project/.agents/skills/my-skill', 'project'))

    expect(mockWindowApp.codexListSkills).toHaveBeenCalledWith('/project')
    expect(store.getState().skills).toEqual(refreshed)
  })

  it('should clear skill detail state after deletion', async () => {
    resetStore({
      skillDetail: { name: 'my-skill' },
      skillFileContent: 'content',
      skillFilePath: '/path',
    })

    await store.getState().deleteSkill(skillFixture('/home/.claude/skills/my-skill'))

    expect(store.getState().skillDetail).toBeNull()
    expect(store.getState().skillFileContent).toBeNull()
    expect(store.getState().skillFilePath).toBeNull()
  })
})

describe('deleteMcpConfig', () => {
  it('should clear selectedMcpName and refresh configs after deletion', async () => {
    resetStore({ selectedMcpName: 'srv' })

    await store.getState().deleteMcpConfig('srv', 'user')

    expect(mockWindowApp.deleteMcpConfig).toHaveBeenCalledWith('/project', 'srv', 'user')
    expect(store.getState().selectedMcpName).toBeNull()
  })

  it('should use Codex delete path when provider is codex', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'codex',
    } as ReturnType<typeof useAppStore.getState>)

    await store.getState().deleteMcpConfig('srv', 'user')

    expect(mockWindowApp.codexDeleteMcpConfig).toHaveBeenCalledWith('/project', 'srv', 'user')
    expect(mockWindowApp.deleteMcpConfig).not.toHaveBeenCalled()
  })

  it('uses dsh delete path when provider is dsh', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'dsh',
    } as ReturnType<typeof useAppStore.getState>)

    await store.getState().deleteMcpConfig('srv', 'user')

    expect(mockWindowApp.dshDeleteMcpConfig).toHaveBeenCalledWith('/project', 'srv', 'user')
    expect(mockWindowApp.dshListMcpConfigs).toHaveBeenCalledWith('/project')
  })
})

describe('saveMcpConfig', () => {
  it('should refresh configs and check servers after save', async () => {
    const config = { command: 'node', args: ['server.js'] }

    await store.getState().saveMcpConfig('new-srv', config, 'user')

    expect(mockWindowApp.saveMcpConfig).toHaveBeenCalledWith('/project', 'new-srv', config, 'user')
    expect(mockWindowApp.listMcpConfigs).toHaveBeenCalled()
    expect(mockWindowApp.checkMcpServers).toHaveBeenCalled()
  })

  it('should use Codex save path when provider is codex', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'codex',
    } as ReturnType<typeof useAppStore.getState>)

    const config = { command: 'node', args: ['server.js'] }
    await store.getState().saveMcpConfig('new-srv', config, 'user')

    expect(mockWindowApp.codexSaveMcpConfig).toHaveBeenCalledWith('/project', 'new-srv', config, 'user')
    expect(mockWindowApp.saveMcpConfig).not.toHaveBeenCalled()
    expect(mockWindowApp.codexListMcpConfigs).toHaveBeenCalled()
  })

  it('uses dsh save path and refuses project scope when provider is dsh', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'dsh',
    } as ReturnType<typeof useAppStore.getState>)

    const config = { type: 'stdio' as const, command: 'node' }
    await store.getState().saveMcpConfig('new-srv', config, 'user')

    expect(mockWindowApp.dshSaveMcpConfig).toHaveBeenCalledWith('/project', 'new-srv', config, 'user')
    expect(mockWindowApp.dshListMcpConfigs).toHaveBeenCalledWith('/project')
    await expect(store.getState().saveMcpConfig('new-srv', config, 'project')).rejects.toThrow('only support user scope')
  })
})

describe('installSkill', () => {
  it('should refresh skills after installation', async () => {
    const refreshed = [{ name: 'installed' }]
    mockWindowApp.listSkills.mockResolvedValue(refreshed)

    await store.getState().installSkill('/source/path')

    expect(mockWindowApp.installSkill).toHaveBeenCalledWith('/source/path')
    expect(store.getState().skills).toEqual(refreshed)
  })
})

describe('deletePlugin', () => {
  it('should clear detail state and refresh plugins after deletion', async () => {
    store.setState({
      pluginDetail: { key: 'test' } as never,
      pluginFileContent: 'content',
      pluginFilePath: '/path',
    })

    await store.getState().deletePlugin('test', 'user')

    expect(mockWindowApp.deletePlugin).toHaveBeenCalledWith('/project', 'test', 'user')
    expect(store.getState().pluginDetail).toBeNull()
    expect(store.getState().pluginFileContent).toBeNull()
    expect(store.getState().pluginFilePath).toBeNull()
    expect(mockWindowApp.listPlugins).toHaveBeenCalled()
  })

  it('should use Codex delete path when provider is codex', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'codex',
    } as ReturnType<typeof useAppStore.getState>)

    await store.getState().deletePlugin('test', 'user')

    expect(mockWindowApp.codexDeletePlugin).toHaveBeenCalledWith('/project', 'test', 'user')
    expect(mockWindowApp.deletePlugin).not.toHaveBeenCalled()
  })
})

describe('installPlugin', () => {
  it('should refresh plugins and marketplace after installation', async () => {
    await store.getState().installPlugin('my-plugin', 'user')

    expect(mockWindowApp.installPlugin).toHaveBeenCalledWith('/project', 'my-plugin', 'user')
    expect(mockWindowApp.listPlugins).toHaveBeenCalled()
    expect(mockWindowApp.listMarketplacePlugins).toHaveBeenCalled()
  })

  it('should use Codex install path when provider is codex', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'codex',
    } as ReturnType<typeof useAppStore.getState>)

    await store.getState().installPlugin('my-plugin', 'user')

    expect(mockWindowApp.codexInstallPlugin).toHaveBeenCalledWith('/project', 'my-plugin', 'user')
    expect(mockWindowApp.installPlugin).not.toHaveBeenCalled()
    expect(mockWindowApp.codexListPlugins).toHaveBeenCalled()
    expect(mockWindowApp.codexListMarketplacePlugins).toHaveBeenCalled()
  })
})

describe('reloadPlugins', () => {
  it('clears stale plugins and raises the loading flag before the fetch resolves', async () => {
    resetStore({
      plugins: [{ key: 'stale' }] as never,
      marketplacePlugins: [{ marketplace: 'stale' }] as never,
      pluginsLoading: false,
    })

    const promise = store.getState().reloadPlugins()
    expect(store.getState().pluginsLoading).toBe(true)
    expect(store.getState().plugins).toEqual([])
    expect(store.getState().marketplacePlugins).toEqual([])

    await promise
    expect(store.getState().pluginsLoading).toBe(false)
    expect(mockWindowApp.listPlugins).toHaveBeenCalled()
    expect(mockWindowApp.listMarketplacePlugins).toHaveBeenCalled()
  })

  it('uses Codex fetch paths and clears the loading flag when provider is codex', async () => {
    vi.mocked(useAppStore.getState).mockReturnValue({
      currentFolder: '/project',
      settingsProvider: 'codex',
    } as ReturnType<typeof useAppStore.getState>)

    await store.getState().reloadPlugins()

    expect(mockWindowAgent.reloadPlugins).toHaveBeenCalledWith('/project')
    expect(mockWindowApp.codexListPlugins).toHaveBeenCalled()
    expect(mockWindowApp.codexListMarketplacePlugins).toHaveBeenCalled()
    expect(store.getState().pluginsLoading).toBe(false)
  })

  it('clears the loading flag even when a fetch rejects', async () => {
    mockWindowApp.listPlugins.mockRejectedValueOnce(new Error('boom'))

    await store.getState().reloadPlugins()

    expect(store.getState().pluginsLoading).toBe(false)
  })
})

describe('deleteMcpLibraryEntry', () => {
  it('should refresh library after deletion', async () => {
    await store.getState().deleteMcpLibraryEntry('entry')

    expect(mockWindowApp.deleteMcpLibraryEntry).toHaveBeenCalledWith('entry')
    expect(mockWindowApp.listMcpLibrary).toHaveBeenCalled()
  })
})

describe('ensureMcpIconSources', () => {
  it('loads cached sources immediately and probes every harness in the background', async () => {
    mockWindowApp.listMcpLibrary.mockResolvedValue([{ name: 'github', icons: [{ src: 'g.png' }] }])
    mockWindowApp.getMcpMetaCache.mockResolvedValue({ github: { name: 'github', icons: [{ src: 'c.png' }] } })
    mockWindowApp.listInstalledMcpb.mockResolvedValueOnce([{ meta: { name: 'linear' }, iconDataUrl: 'l.png' }])

    await store.getState().ensureMcpIconSources()

    expect(store.getState().mcpLibrary).toEqual([{ name: 'github', icons: [{ src: 'g.png' }] }])
    expect(store.getState().mcpMetaCache).toEqual({ github: { name: 'github', icons: [{ src: 'c.png' }] } })
    expect(store.getState().mcpbInstalled).toEqual([{ meta: { name: 'linear' }, iconDataUrl: 'l.png' }])
    await vi.waitFor(() => {
      expect(mockWindowApp.probeMcpIcons).toHaveBeenCalledWith('/project')
    })
  })
})

describe('providerScope and fetchProviderData', () => {
  it('skips redundant fetches when setProviderScope receives the current scope', () => {
    store.setState({ providerScope: 'local' })

    store.getState().setProviderScope('local')

    expect(mockWindowApp.listCredentials).not.toHaveBeenCalled()
  })

  it('coalesces concurrent fetchProviderData calls for the same scope', async () => {
    store.setState({ providerScope: 'local' })
    let resolveCreds!: (value: unknown[]) => void
    mockWindowApp.listCredentials.mockImplementationOnce(
      () => new Promise<unknown[]>((resolve) => { resolveCreds = resolve }),
    )

    const p1 = store.getState().fetchProviderData()
    const p2 = store.getState().fetchProviderData()
    const p3 = store.getState().fetchProviderData()

    expect(mockWindowApp.listCredentials).toHaveBeenCalledTimes(1)
    resolveCreds([{ id: 'c1', platformId: 'openai', planId: 'api', name: 'Key', secret: '***123456', overrides: {}, notes: '', sortOrder: 0 }])
    await Promise.all([p1, p2, p3])
    expect(store.getState().credentials).toHaveLength(1)
  })

  it('runs a fresh fetch after a credential mutation', async () => {
    store.setState({ providerScope: 'local' })
    mockWindowApp.listCredentials.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: 'c1', platformId: 'openai', planId: 'api', name: 'New', secret: '***123456', overrides: {}, notes: '', sortOrder: 0 },
    ])

    await store.getState().fetchProviderData()
    await store.getState().createCredential({ platformId: 'openai', planId: 'api', name: 'New', secret: 'sk-123456' })

    expect(mockWindowApp.listCredentials).toHaveBeenCalledTimes(2)
    expect(store.getState().credentials).toHaveLength(1)
  })
})
