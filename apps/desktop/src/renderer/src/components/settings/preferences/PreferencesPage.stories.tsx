/**
 * Storybook: Settings → Harnesses → <harness> → Preferences tab.
 * The page renders inside the harness detail column, so the frame supplies
 * that column's padding. IPC and store resources are mocked per story.
 */
import { useLayoutEffect, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ClaudeAccount, ModelOption, SandboxCapability, SandboxProbeResult, SettingsProvider } from '@superone/shared/agent-types'
import type { CodexAccount } from '@superone/shared/codex-accounts'
import { BUILTIN_PLATFORMS, type ConsumerBinding, type Credential } from '@superone/shared/platform-registry'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { useSettingsStore } from '@/stores/settings'
import { PreferencesPage } from './PreferencesPage'
import { MountAfterSeed } from '@/components/chat/__fixtures__/mount-after-seed'

const PROJECT = '/Users/demo/projects/superone'

const CLAUDE_MODELS: ModelOption[] = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5', description: 'Most capable', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'claude-sonnet-5', name: 'Sonnet 5', description: 'Balanced', supportedEffortLevels: ['low', 'medium', 'high'] },
  { id: 'claude-haiku-5', name: 'Haiku 5', description: 'Fast' },
]

const CODEX_MODELS: ModelOption[] = [
  { id: 'gpt-5.5-codex', name: 'GPT-5.5 Codex', description: 'Default', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'medium', description: '' }, { reasoningEffort: 'high', description: '' }] },
  { id: 'gpt-5.5-mini', name: 'GPT-5.5 Mini', description: 'Fast' },
] as ModelOption[]

const CLAUDE_ACCOUNTS = [
  { credentialDir: null, email: 'personal@example.test', loggedIn: true, isDefault: true },
  { credentialDir: '/demo/claude-accounts/work', email: 'work-team-subscription@example.test', loggedIn: true, isDefault: false },
  { credentialDir: '/demo/claude-accounts/old', email: 'previous@example.test', loggedIn: false, isDefault: false },
] as ClaudeAccount[]

const CODEX_ACCOUNTS: CodexAccount[] = [
  { id: 'cli', email: 'personal@example.test', planType: 'Plus', isDefault: true, signedIn: true, authMode: 'chatgpt', requiresOpenaiAuth: true },
  { id: 'b8d7e77f-8b8d-4bf6-8b97-9473f071402d', email: 'codex-team-subscription@example.test', planType: 'Team', isDefault: false, signedIn: true, authMode: 'chatgpt', requiresOpenaiAuth: true },
  { id: '2b47e4a5-8048-458b-b9d2-5c0003500072', email: 'previous@example.test', planType: null, isDefault: false, signedIn: false, authMode: null, requiresOpenaiAuth: true },
]

const GLM_PLATFORMS = BUILTIN_PLATFORMS.filter((platform) => platform.id === 'zhipu-cn')
const GLM_CREDENTIAL: Credential = {
  id: 'glm',
  platformId: 'zhipu-cn',
  planId: 'coding',
  name: 'Work',
  secret: '',
  notes: '',
  sortOrder: 0,
}
const GLM_BINDING: ConsumerBinding = { consumer: 'chat:claude', credentialId: 'glm' }

type Scenario = {
  provider: SettingsProvider
  /** Pin the settings request so the rows stay in their loading (disabled) state. */
  loading?: boolean
  /** No models loaded yet: model and effort pickers are disabled. */
  noModels?: boolean
  /** chat:claude is bound to GLM, so the model list and effort follow that mapping. */
  claudeThirdParty?: boolean
  claudeSubscriptions?: boolean
  codexSubscriptions?: boolean
  sandbox?: { capability: SandboxCapability; probe: SandboxProbeResult | null }
  /** Target a paired node: its settings, catalog and sandbox come from the node, never this desktop. */
  node?: 'ready' | 'loading' | 'error' | 'noSandbox'
  width?: number
}

/** One connection per scenario: node reads are shared module state, and the loading one never settles. */
const nodeConnectionId = (node: NonNullable<Scenario['node']>) => `node-${node}`

/** The node's own defaults, deliberately unlike this desktop's so a story shows whose values it renders. */
function nodeSettingsFor() {
  return {
    claude: { defaultModel: 'claude-sonnet-5', defaultEffort: 'medium', permissionMode: 'plan', sandboxMode: 'auto', disabledSkills: [], askUserQuestionPreviewFormat: 'html' },
    codex: { defaultModel: 'gpt-5.5-mini', defaultEffort: '', permissionPreset: 'read-only' },
    experimentalClaudeOpenAiChatEnabled: false,
    defaultLaunchPreapprovalEnabled: false,
    experimentalMeshEnabled: false,
  }
}

function installNodeMocks(node: NonNullable<Scenario['node']>) {
  let settings = nodeSettingsFor()
  let reads = 0
  mockIpc('environment', 'getRemoteAgentSettings', () => {
    reads += 1
    if (node === 'loading') return new Promise(() => {})
    // A failed read recovers on retry, so the story exercises the retry path.
    if (node === 'error' && reads === 1) return Promise.reject(new Error('settings.get timed out'))
    return Promise.resolve(settings)
  })
  mockIpc('environment', 'patchRemoteAgentSettings', async (_connectionId: unknown, input: unknown) => {
    const patch = input as { claude?: object; codex?: object }
    settings = {
      ...settings,
      claude: { ...settings.claude, ...patch.claude },
      codex: { ...settings.codex, ...patch.codex },
    }
    return settings
  })
  mockIpc('environment', 'probeRemoteSandbox', async () => node === 'noSandbox'
    ? { capability: { supportLevel: 'unsupported', platform: 'linux', defaultMode: 'off', unsupportedReason: 'This node runs in WSL1, which cannot sandbox.' }, probe: { ok: true } }
    : { capability: { supportLevel: 'always', platform: 'linux', defaultMode: 'on' }, probe: { ok: true } })
  mockIpc('environment', 'listRemoteModels', async (_connectionId: unknown, harness: unknown) => (harness === 'codex' ? CODEX_MODELS : CLAUDE_MODELS))
  mockIpc('environment', 'listRemoteClaudeAccounts', async () => [])
  mockIpc('environment', 'listRemoteCredentials', async () => [])
  mockIpc('environment', 'listRemoteCustomPlatforms', async () => [])
  mockIpc('environment', 'listRemoteBindings', async () => [])
  mockIpc('environment', 'listItems', async () => [{ connectionId: nodeConnectionId(node), state: 'connected' }])
  mockIpc('environment', 'listProjects', async () => [])
  mockIpc('environment', 'onStatusEvent', () => () => {})
  mockIpc('environment', 'onProjectsChanged', () => () => {})
}

function settingsFor(): unknown {
  return {
    dshSubagentModelSelection: { enabled: false, allowedModels: [] },
    agentPreference: {
      claude: { defaultModel: 'claude-opus-5-5', defaultEffort: 'high', defaultPermissionMode: '', defaultSandboxMode: '', askUserQuestionPreviewFormat: 'markdown', askWhenAutoModeCannotCheck: true, drawModInterfaces: true, modDevFolders: ['/Users/me/src/my-mod', '/Users/me/src/an-exceptionally-long-folder-name-for-a-work-in-progress-mod'] },
      codex: { defaultModel: 'gpt-5.5-codex', defaultReasoningEffort: 'medium', defaultPermissionPreset: '', defaultFastMode: false },
      opencode: { defaultPermissionMode: '' },
      acp: { defaultPermissionMode: '' },
      dsh: { defaultPermissionMode: '' },
      cursor: { defaultPermissionMode: '' },
    },
  }
}

function Frame({ scenario, children }: { scenario: Scenario; children: ReactNode }) {
  useLayoutEffect(() => {
    let settings = settingsFor() as Record<string, unknown>
    mockIpc('app', 'getAppSettings', () => (scenario.loading ? new Promise(() => {}) : Promise.resolve(settings)))
    mockIpc('app', 'saveAppSettings', async (patch: unknown) => {
      const p = patch as { agentPreference?: Record<string, object> }
      const prev = settings.agentPreference as Record<string, object>
      const agentPreference = { ...prev }
      for (const [k, v] of Object.entries(p.agentPreference ?? {})) agentPreference[k] = { ...prev[k], ...v }
      settings = { ...settings, ...(patch as object), agentPreference }
      return settings
    })
    mockIpc('app', 'getProjectPreferences', async () => ({ outputStyle: '' }))
    mockIpc('app', 'saveProjectPreferences', async (_path: unknown, patch: unknown) => patch)
    const platforms = scenario.claudeThirdParty ? GLM_PLATFORMS : []
    const credentials = scenario.claudeThirdParty ? [GLM_CREDENTIAL] : []
    const bindings = scenario.claudeThirdParty ? [GLM_BINDING] : []
    mockIpc('app', 'listPlatforms', async () => platforms)
    mockIpc('app', 'listCredentials', async () => credentials)
    mockIpc('app', 'listBindings', async () => bindings)
    let claudeAccounts = scenario.claudeSubscriptions ? CLAUDE_ACCOUNTS : []
    mockIpc('app', 'claudeListAccounts', async () => claudeAccounts)
    mockIpc('app', 'claudeSetDefaultAccount', async (dir) => {
      claudeAccounts = claudeAccounts.map((account) => ({ ...account, isDefault: account.credentialDir === dir }))
    })
    let codexAccounts = scenario.codexSubscriptions ? CODEX_ACCOUNTS : []
    mockIpc('app', 'codexListAccounts', async () => codexAccounts)
    mockIpc('app', 'codexSetDefaultAccount', async (_path, id) => {
      codexAccounts = codexAccounts.map((account) => ({ ...account, isDefault: account.id === id }))
    })
    mockIpc('app', 'codexListModels', async () => (scenario.noModels ? [] : CODEX_MODELS))
    mockIpc('app', 'codexReadVoiceSettings', async () => ({
      selected: 'cove',
      voices: ['cove', 'juniper', 'ember'].map((voice) => ({ voice, name: `${voice[0].toUpperCase()}${voice.slice(1)}` })),
    }))
    mockIpc('app', 'codexDetectExternalAgentConfig', async () => [])
    mockIpc('app', 'connectDeepseek', async () => ({ models: [] }))

    if (scenario.node) installNodeMocks(scenario.node)
    useSettingsStore.setState({ platforms, credentials, bindings, providerScope: scenario.node ? nodeConnectionId(scenario.node) : 'local' })
    useAppStore.setState({
      currentFolder: PROJECT,
      selectedHostConnectionId: 'local',
      settingsProvider: scenario.provider,
      sandboxCapability: scenario.sandbox?.capability ?? null,
      sandboxProbe: scenario.sandbox?.probe ?? null,
      probeSandbox: async () => {},
    } as never)
    const resources = useChatStore.getState().harnessResources
    useChatStore.setState({
      activeProject: PROJECT,
      harnessResources: {
        ...resources,
        claude: {
          ...(resources.claude ?? {}),
          models: scenario.noModels ? [] : CLAUDE_MODELS,
          outputStyles: ['default', 'Explanatory', 'Learning'],
        },
      },
    } as never)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only mock install
  }, [])

  return (
    <div
      className="bg-background px-7 pt-5 pb-8 text-foreground"
      style={{ width: scenario.width ?? 760, maxWidth: '100%' }}
    >
      <MountAfterSeed>{children}</MountAfterSeed>
    </div>
  )
}

function Preview(scenario: Scenario) {
  return (
    <Frame scenario={scenario}>
      <PreferencesPage provider={scenario.provider} />
    </Frame>
  )
}

const meta = {
  title: 'Settings/Harnesses/Preferences',
  component: Preview,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Preview>

export default meta
type Story = StoryObj<typeof meta>

export const Claude: Story = { args: { provider: 'claude' } }
export const ClaudeSubscriptions: Story = { args: { provider: 'claude', claudeSubscriptions: true, width: 420 } }
export const ClaudeLoading: Story = { args: { provider: 'claude', loading: true } }
export const ClaudeNoModels: Story = { args: { provider: 'claude', noModels: true } }
export const ClaudeThirdPartyProvider: Story = { args: { provider: 'claude', claudeThirdParty: true } }
export const ClaudeSandboxMissing: Story = {
  args: {
    provider: 'claude',
    sandbox: {
      capability: { supportLevel: 'conditional', platform: 'linux', defaultMode: 'on' },
      probe: { ok: false, missing: ['bubblewrap', 'socat'], installHint: 'sudo apt-get install bubblewrap socat' },
    },
  },
}
export const ClaudeSandboxNotProbed: Story = {
  args: {
    provider: 'claude',
    sandbox: { capability: { supportLevel: 'conditional', platform: 'linux', defaultMode: 'on' }, probe: null },
  },
}
export const ClaudeSandboxUnsupported: Story = {
  args: {
    provider: 'claude',
    sandbox: { capability: { supportLevel: 'unsupported', platform: 'win32', defaultMode: 'off', unsupportedReason: 'Sandboxing is not available on Windows.' }, probe: null },
  },
}
export const Codex: Story = { args: { provider: 'codex' } }
export const CodexSubscriptions: Story = { args: { provider: 'codex', codexSubscriptions: true, width: 420 } }
export const DeepSeek: Story = { args: { provider: 'dsh' } }
export const OpenCode: Story = { args: { provider: 'opencode' } }
export const Narrow: Story = { args: { provider: 'claude', width: 420 } }
/** A paired node: its Sonnet/Plan/Auto/HTML defaults, not this desktop's Opus ones. */
export const ClaudeOnNode: Story = { args: { provider: 'claude', node: 'ready' } }
export const ClaudeOnNodeLoading: Story = { args: { provider: 'claude', node: 'loading' } }
/** The first read fails; Retry reads the node again. */
export const ClaudeOnNodeReadFailed: Story = { args: { provider: 'claude', node: 'error' } }
export const ClaudeOnNodeWithoutSandbox: Story = { args: { provider: 'claude', node: 'noSandbox' } }
export const CodexOnNode: Story = { args: { provider: 'codex', node: 'ready' } }
export const ClaudeOnNodeNarrow: Story = { args: { provider: 'claude', node: 'ready', width: 420 } }
