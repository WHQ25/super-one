/** @vitest-environment jsdom */

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BUILTIN_PLATFORMS, type Credential } from '@superone/shared/platform-registry'
import type { ClaudeAccount, ModelOption } from '@superone/shared/agent-types'
import { codexAccountProviderId, type CodexAccount } from '@superone/shared/codex-accounts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { useSettingsStore } from '@/stores/settings'
import { PreferencesPage } from './PreferencesPage'

const MODELS: ModelOption[] = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5', description: 'Most capable', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'claude-sonnet-5', name: 'Sonnet 5', description: 'Balanced', supportedEffortLevels: ['low', 'medium', 'high'] },
  { id: 'claude-haiku-5', name: 'Haiku 5', description: 'Fast' },
]

const GLM_CREDENTIAL: Credential = {
  id: 'glm',
  platformId: 'zhipu-cn',
  planId: 'coding',
  name: 'Work',
  secret: '',
  notes: '',
  sortOrder: 0,
}

function freshClaudePrefs() {
  return {
    defaultModel: 'claude-opus-5-5',
    defaultEffort: 'high' as const,
    defaultPermissionMode: '' as const,
    defaultSandboxMode: '' as const,
    askUserQuestionPreviewFormat: 'markdown' as const,
    askWhenAutoModeCannotCheck: true,
    drawModInterfaces: true,
    modDevFolders: [] as string[],
  }
}

const originalFetchProviderData = useSettingsStore.getState().fetchProviderData
const saveAppSettings = vi.fn()

function rowButton(label: string): HTMLButtonElement {
  const row = screen.getByText(label).parentElement?.parentElement?.parentElement
  const button = row?.querySelector('button')
  if (!(button instanceof HTMLButtonElement)) throw new Error(`missing control for ${label}`)
  return button
}

beforeEach(() => {
  const claudePrefs = freshClaudePrefs()
  saveAppSettings.mockReset()
  saveAppSettings.mockImplementation(async (patch: { agentPreference?: { claude?: Partial<typeof claudePrefs> } }) => {
    Object.assign(claudePrefs, patch.agentPreference?.claude ?? {})
    return { agentPreference: { claude: { ...claudePrefs } } }
  })
  Object.assign(window.app, {
    getAppSettings: async () => ({ agentPreference: { claude: { ...claudePrefs } } }),
    saveAppSettings,
    claudeListAccounts: async () => [],
  } as never)
  useAppStore.setState({
    currentFolder: null,
    experimentalClaudeOpenAiChatEnabled: false,
    selectedHostConnectionId: 'local',
  })
  useChatStore.setState({
    activeProject: null,
    harnessResources: {
      ...useChatStore.getState().harnessResources,
      claude: {
        models: MODELS,
        account: {},
        slashCommands: [],
        skills: [],
        commands: [],
        agents: [],
        outputStyles: [],
      },
    },
  })
  useSettingsStore.setState({
    platforms: [],
    credentials: [],
    bindings: [],
    providerScope: 'local',
    fetchProviderData: async () => {},
  })
})

afterEach(() => {
  cleanup()
  delete (window.app as { getAppSettings?: unknown }).getAppSettings
  delete (window.app as { saveAppSettings?: unknown }).saveAppSettings
  Reflect.deleteProperty(window.app, 'claudeListAccounts')
  Reflect.deleteProperty(window.app, 'claudeSetDefaultAccount')
  vi.unstubAllGlobals()
  useSettingsStore.setState({
    platforms: [],
    credentials: [],
    bindings: [],
    fetchProviderData: originalFetchProviderData,
  })
  useChatStore.setState({
    harnessResources: {
      ...useChatStore.getState().harnessResources,
      claude: null,
    },
  })
})

function bindGlm() {
  useSettingsStore.setState({
    platforms: BUILTIN_PLATFORMS.filter((platform) => platform.id === 'zhipu-cn'),
    credentials: [GLM_CREDENTIAL],
    bindings: [{ consumer: 'chat:claude', credentialId: 'glm' }],
  })
}

describe('Claude preferences provider mapping', () => {
  it('shows the official model name and its effort when no provider mapping is active', async () => {
    render(<PreferencesPage provider="claude" />)

    await waitFor(() => {
      expect(rowButton('Default Model')).toHaveTextContent('Opus 5.5')
    })
    const effort = rowButton('Default Thinking Effort')
    expect(effort).toBeEnabled()
    expect(effort).toHaveTextContent('High')
    expect(saveAppSettings).not.toHaveBeenCalled()
  })

  it('remaps the model list and hides effort for a mapped third-party provider without clearing the saved effort', async () => {
    bindGlm()
    const user = userEvent.setup()
    render(<PreferencesPage provider="claude" />)

    await waitFor(() => {
      expect(rowButton('Default Model')).toHaveTextContent('GLM-5.3')
    })
    const effort = rowButton('Default Thinking Effort')
    expect(effort).toBeDisabled()
    expect(effort).toHaveTextContent('Default')
    expect(saveAppSettings).not.toHaveBeenCalled()

    await user.click(rowButton('Default Model'))
    expect(await screen.findByText('GLM-5.3 Flash')).toBeInTheDocument()
    expect(screen.queryByText('Most capable')).not.toBeInTheDocument()
    expect(screen.queryByText('Opus 5.5')).not.toBeInTheDocument()

    await user.click(screen.getByText('GLM-5.3 Flash'))
    await waitFor(() => {
      expect(saveAppSettings).toHaveBeenCalledWith({
        agentPreference: {
          claude: {
            defaultModel: 'claude-haiku-5',
            defaultEffort: 'high',
            askUserQuestionPreviewFormat: 'markdown',
          },
        },
      })
    })
  })
})

describe('Claude default provider', () => {
  const workDir = '/host/claude-accounts/work'
  const signedIn = [
    { credentialDir: null, email: 'personal@example.test', loggedIn: true, isDefault: true },
    { credentialDir: workDir, email: 'work@example.test', loggedIn: true, isDefault: false },
    { credentialDir: '/host/claude-accounts/old', email: 'signed-out@example.test', loggedIn: false, isDefault: false },
  ] as ClaudeAccount[]

  it('lists signed-in accounts and replaces the local API key default', async () => {
    let accounts = signedIn
    const setDefault = vi.fn(async (dir: string | null) => {
      accounts = accounts.map((account) => ({ ...account, isDefault: account.credentialDir === dir }))
    })
    const clearBinding = vi.fn(async () => { useSettingsStore.setState({ bindings: [] }) })
    const originalClearBinding = useSettingsStore.getState().clearBinding
    useSettingsStore.setState({ clearBinding })
    bindGlm()
    Object.assign(window.app, {
      claudeListAccounts: async () => accounts,
      claudeSetDefaultAccount: setDefault,
    })
    const user = userEvent.setup()
    try {
      render(<PreferencesPage provider="claude" />)
      await user.click(rowButton('Default Provider'))
      expect(screen.queryByText('signed-out@example.test')).toBeNull()
      await user.click(await screen.findByRole('menuitem', { name: 'work@example.test' }))
      await waitFor(() => expect(rowButton('Default Provider')).toHaveTextContent('work@example.test'))
      expect(setDefault).toHaveBeenCalledWith(workDir)
      expect(clearBinding).toHaveBeenCalledWith('chat:claude')
    } finally {
      useSettingsStore.setState({ clearBinding: originalClearBinding })
    }
  })

  it('writes the default to the settings target host without an open project', async () => {
    let accounts = signedIn
    const localSetDefault = vi.fn()
    const remoteSetDefault = vi.fn(async (_host: string, dir: string | null) => {
      accounts = accounts.map((account) => ({ ...account, isDefault: account.credentialDir === dir }))
    })
    const listRemoteClaudeAccounts = vi.fn(async () => accounts)
    vi.stubGlobal('environment', {
      listRemoteClaudeAccounts,
      setRemoteDefaultClaudeAccount: remoteSetDefault,
      getRemoteAgentSettings: async () => ({ claude: { defaultModel: '', defaultEffort: '', permissionMode: '', sandboxMode: '', disabledSkills: [], askUserQuestionPreviewFormat: '' }, codex: { defaultModel: '', defaultEffort: '', permissionPreset: '' } }),
      probeRemoteSandbox: async () => ({ capability: { supportLevel: 'always', platform: 'linux', defaultMode: 'on' }, probe: { ok: true } }),
      listRemoteModels: async () => [],
      listItems: async () => [{ connectionId: 'remote-node', state: 'connected' }],
      listProjects: async () => [],
      onStatusEvent: () => () => {},
      onProjectsChanged: () => () => {},
    })
    Object.assign(window.app, { claudeSetDefaultAccount: localSetDefault })
    // SettingsLayout keeps the provider scope on the settings target machine.
    useSettingsStore.setState({ providerScope: 'remote-node' })
    const user = userEvent.setup()
    render(<PreferencesPage provider="claude" />)
    await waitFor(() => expect(rowButton('Default Provider')).toHaveTextContent('personal@example.test'))
    await user.click(rowButton('Default Provider'))
    await user.click(screen.getByRole('menuitem', { name: 'work@example.test' }))

    await waitFor(() => expect(rowButton('Default Provider')).toHaveTextContent('work@example.test'))
    expect(remoteSetDefault).toHaveBeenCalledWith('remote-node', workDir)
    expect(listRemoteClaudeAccounts).toHaveBeenLastCalledWith('remote-node', true)
    expect(localSetDefault).not.toHaveBeenCalled()
  })
})

describe('Session defaults on a node', () => {
  const nodeSettings = () => ({
    claude: { defaultModel: 'claude-sonnet-5', defaultEffort: 'medium', permissionMode: '', sandboxMode: '', disabledSkills: [], askUserQuestionPreviewFormat: '' },
    codex: { defaultModel: '', defaultEffort: '', permissionPreset: '' },
    experimentalClaudeOpenAiChatEnabled: false,
    defaultLaunchPreapprovalEnabled: false,
    experimentalMeshEnabled: false,
  })

  function stubNode(getRemoteAgentSettings: () => Promise<unknown>) {
    const patchRemoteAgentSettings = vi.fn(async (_host: string, patch: { claude?: object; codex?: object }) => {
      const settings = nodeSettings()
      return { ...settings, claude: { ...settings.claude, ...patch.claude }, codex: { ...settings.codex, ...patch.codex } }
    })
    vi.stubGlobal('environment', {
      getRemoteAgentSettings: vi.fn(getRemoteAgentSettings),
      patchRemoteAgentSettings,
      probeRemoteSandbox: async () => ({ capability: { supportLevel: 'always', platform: 'linux', defaultMode: 'on' }, probe: { ok: true } }),
      // The node's catalog, not this desktop's chat-store one.
      listRemoteModels: async () => MODELS.slice(0, 2),
      listRemoteClaudeAccounts: async () => [],
      listItems: async () => [{ connectionId: 'remote-node', state: 'connected' }],
      listProjects: async () => [],
      onStatusEvent: () => () => {},
      onProjectsChanged: () => () => {},
    })
    useSettingsStore.setState({ providerScope: 'remote-node' })
    return { patchRemoteAgentSettings, getRemoteAgentSettings: (window.environment as unknown as { getRemoteAgentSettings: ReturnType<typeof vi.fn> }).getRemoteAgentSettings }
  }

  it("shows and writes the node's defaults, never this desktop's", async () => {
    const { patchRemoteAgentSettings } = stubNode(async () => nodeSettings())
    const user = userEvent.setup()
    render(<PreferencesPage provider="claude" />)
    await waitFor(() => expect(rowButton('Default Model')).toHaveTextContent('Sonnet 5'))

    await user.click(rowButton('Default Model'))
    await user.click(await screen.findByText('Opus 5.5'))

    await waitFor(() => expect(patchRemoteAgentSettings).toHaveBeenCalledWith('remote-node', {
      claude: { defaultModel: 'claude-opus-5-5', defaultEffort: 'medium', askUserQuestionPreviewFormat: 'markdown' },
    }))
    expect(saveAppSettings).not.toHaveBeenCalled()
    // Mods load from this desktop's disk; a node has none to configure.
    expect(screen.queryByText('Mod Development Folders')).not.toBeInTheDocument()
  })

  it("writes the node's Codex preset and keeps this desktop's voice and Fast mode local", async () => {
    const { patchRemoteAgentSettings } = stubNode(async () => nodeSettings())
    Object.assign(window.app, { codexListAccounts: async () => [] })
    const user = userEvent.setup()
    render(<PreferencesPage provider="codex" />)
    await waitFor(() => expect(rowButton('Permission Mode')).toBeEnabled())

    await user.click(rowButton('Permission Mode'))
    await user.click(await screen.findByText('Full Access'))

    await waitFor(() => expect(patchRemoteAgentSettings).toHaveBeenCalledWith('remote-node', {
      codex: { defaultModel: '', defaultEffort: '', permissionPreset: 'full-access' },
    }))
    expect(saveAppSettings).not.toHaveBeenCalled()
    expect(screen.queryByText('Fast Mode')).not.toBeInTheDocument()
    Reflect.deleteProperty(window.app, 'codexListAccounts')
  })

  it('disables the rows and retries when the node cannot be read', async () => {
    let fail = true
    const { getRemoteAgentSettings } = stubNode(async () => {
      if (fail) throw new Error('settings.get timed out')
      return nodeSettings()
    })
    const user = userEvent.setup()
    render(<PreferencesPage provider="claude" />)
    const alert = await screen.findByRole('alert')
    expect(rowButton('Default Model')).toBeDisabled()

    fail = false
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    await waitFor(() => expect(rowButton('Default Model')).toHaveTextContent('Sonnet 5'))
    expect(getRemoteAgentSettings.mock.calls.length).toBeGreaterThan(1)
    expect(saveAppSettings).not.toHaveBeenCalled()
  })
})

describe('Codex default provider', () => {
  const workId = 'b8d7e77f-8b8d-4bf6-8b97-9473f071402d'
  const account = (id: string, email: string, isDefault = false): CodexAccount => ({
    id, email, isDefault, signedIn: true, authMode: 'chatgpt', planType: 'Plus', requiresOpenaiAuth: true,
  })
  const accounts = [account('cli', 'personal@example.test', true), account(workId, 'work@example.test')]
  const apiKey = { ...GLM_CREDENTIAL, id: 'openai-key', platformId: 'openai', planId: 'api' }
  const appMethods = ['codexListAccounts', 'codexSetDefaultAccount', 'codexListModels', 'codexReadVoiceSettings', 'listPlatforms', 'listCredentials', 'listBindings', 'clearBinding', 'setBinding'] as const

  afterEach(() => {
    for (const method of appMethods) Reflect.deleteProperty(window.app, method)
  })

  function setup(projectPath: string | null, binding: string | null = null) {
    let defaultId = 'cli'
    const codexSetDefaultAccount = vi.fn(async (_path: string, id: string) => { defaultId = id })
    const codexListModels = vi.fn(async () => [])
    const clearBinding = vi.fn(async () => { binding = null })
    const setBinding = vi.fn(async ({ credentialId }: { credentialId: string }) => { binding = credentialId })
    Object.assign(window.app, {
      getAppSettings: async () => ({ agentPreference: { codex: { defaultModel: '', defaultReasoningEffort: '', defaultPermissionPreset: '', defaultFastMode: false } } }),
      codexListAccounts: async () => [
        ...accounts.map((entry) => ({ ...entry, isDefault: entry.id === defaultId })),
        { ...account('signed-out', 'signed-out@example.test'), signedIn: false },
        { ...account('unavailable', 'unavailable@example.test'), unavailable: true },
      ],
      codexSetDefaultAccount,
      codexListModels,
      codexReadVoiceSettings: async () => ({ selected: 'cove', voices: [{ voice: 'cove', name: 'Cove' }] }),
      listPlatforms: async () => BUILTIN_PLATFORMS.filter((platform) => platform.id === 'openai'),
      listCredentials: async () => [apiKey],
      listBindings: async () => binding ? [{ consumer: 'chat:codex', credentialId: binding }] : [],
      clearBinding,
      setBinding,
    })
    useSettingsStore.setState({ fetchProviderData: originalFetchProviderData })
    useAppStore.setState({ currentFolder: projectPath })
    render(<PreferencesPage provider="codex" />)
    return { codexSetDefaultAccount, codexListModels, clearBinding, setBinding }
  }

  it('shows the current subscription and saves a different account without an open project', async () => {
    const { codexSetDefaultAccount, clearBinding } = setup(null)
    const user = userEvent.setup()
    const provider = rowButton('Default Provider')
    await waitFor(() => expect(provider).toHaveTextContent('personal@example.test'))
    await user.click(provider)
    expect(screen.queryByText('signed-out@example.test')).not.toBeInTheDocument()
    expect(screen.queryByText('unavailable@example.test')).not.toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'work@example.test' }))

    await waitFor(() => expect(provider).toHaveTextContent('work@example.test'))
    expect(codexSetDefaultAccount).toHaveBeenCalledWith('', workId)
    expect(clearBinding).not.toHaveBeenCalled()
  })

  it('replaces an API key default with the selected subscription and reloads its models', async () => {
    const { codexSetDefaultAccount, codexListModels, clearBinding, setBinding } = setup('/project', apiKey.id)
    const user = userEvent.setup()
    await waitFor(() => expect(codexListModels).toHaveBeenCalledWith('/project', apiKey.id, false))
    await user.click(rowButton('Default Provider'))
    await user.click(await screen.findByRole('menuitem', { name: 'work@example.test' }))

    await waitFor(() => expect(codexListModels).toHaveBeenCalledWith('/project', codexAccountProviderId(workId), false))
    expect(codexSetDefaultAccount).toHaveBeenCalledWith('', workId)
    expect(clearBinding).toHaveBeenCalledWith('chat:codex')
    expect(setBinding).not.toHaveBeenCalled()
    expect(rowButton('Default Provider')).toHaveTextContent('work@example.test')

    await user.click(rowButton('Default Provider'))
    await user.click(screen.getByRole('menuitem', { name: /OpenAI/ }))
    await waitFor(() => expect(setBinding).toHaveBeenCalledWith({ consumer: 'chat:codex', credentialId: apiKey.id }))
    await waitFor(() => expect(rowButton('Default Provider')).not.toHaveTextContent('work@example.test'))
  })

  it('keeps the API key default if setting the subscription account fails', async () => {
    const { codexSetDefaultAccount, clearBinding } = setup('/project', apiKey.id)
    codexSetDefaultAccount.mockRejectedValueOnce(new Error('Account unavailable'))
    const user = userEvent.setup()
    await waitFor(() => expect(useSettingsStore.getState().bindings).toHaveLength(1))
    await user.click(rowButton('Default Provider'))
    await user.click(await screen.findByRole('menuitem', { name: 'work@example.test' }))

    await waitFor(() => {
      expect(codexSetDefaultAccount).toHaveBeenCalledWith('', workId)
      expect(rowButton('Default Provider')).toBeEnabled()
    })
    expect(clearBinding).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().bindings).toEqual([{ consumer: 'chat:codex', credentialId: apiKey.id }])
  })
})

describe('Antigravity default provider', () => {
  const geminiKey: Credential = {
    id: 'gemini-custom',
    platformId: 'google',
    planId: 'api',
    name: 'Gemini API',
    secret: '',
    notes: '',
    sortOrder: 0,
  }

  afterEach(() => {
    Reflect.deleteProperty(window.app, 'antigravityAuth')
  })

  it('clears the custom provider binding when selecting a local Antigravity account', async () => {
    let accounts = [
      { id: 'cli', authMethod: 'oauth-personal' as const, signedIn: true, isDefault: true, isCliDefault: true, email: 'cli@example.test', hasApiKey: false },
      { id: '11111111-1111-4111-8111-111111111111', authMethod: 'oauth-personal' as const, signedIn: true, isDefault: false, isCliDefault: false, email: 'work@example.test', hasApiKey: false },
    ]
    const antigravityAuth = vi.fn(async (req: { action: string; accountId?: string }) => {
      if (req.action === 'setDefault' && req.accountId) {
        accounts = accounts.map((account) => ({ ...account, isDefault: account.id === req.accountId }))
      }
      return { runtimeAvailable: true, cliBinaryPath: '/usr/local/bin/agy', defaultAccountId: accounts.find((a) => a.isDefault)?.id ?? 'cli', accounts }
    })
    Object.assign(window.app, { antigravityAuth })
    const clearBinding = vi.fn(async () => { useSettingsStore.setState({ bindings: [] }) })
    const originalClearBinding = useSettingsStore.getState().clearBinding
    useSettingsStore.setState({
      platforms: BUILTIN_PLATFORMS.filter((platform) => platform.id === 'google'),
      credentials: [geminiKey],
      bindings: [{ consumer: 'chat:antigravity', credentialId: geminiKey.id }],
      clearBinding,
    })

    const user = userEvent.setup()
    try {
      render(<PreferencesPage provider="acp-antigravity" acpAgentId="antigravity" />)
      await waitFor(() => expect(antigravityAuth).toHaveBeenCalledWith({ action: 'list' }))
      await user.click(rowButton('Default Provider'))
      await user.click(await screen.findByRole('menuitem', { name: 'cli@example.test' }))

      await waitFor(() => expect(clearBinding).toHaveBeenCalledWith('chat:antigravity'))
      expect(antigravityAuth).not.toHaveBeenCalledWith({ action: 'setDefault', accountId: 'cli' })
      expect(rowButton('Default Provider')).toHaveTextContent('cli@example.test')
    } finally {
      useSettingsStore.setState({ clearBinding: originalClearBinding })
    }
  })
})
