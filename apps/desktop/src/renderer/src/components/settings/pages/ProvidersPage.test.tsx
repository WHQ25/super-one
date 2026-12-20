/** @vitest-environment jsdom */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_PLATFORMS } from '@superone/shared/platform-registry'
import { useSettingsStore } from '@/stores/settings'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { ProvidersPage } from './ProvidersPage'
import { resetSubscriptionCache, claude, codex, antigravity, grok, cursor } from '@/subscriptions/registry'

vi.mock('../providers/OfficialProviderPanel', () => ({
  OfficialProviderPanel: ({ platformId }: { platformId: string }) => (
    <div data-testid="official-panel">{platformId}</div>
  ),
}))

vi.mock('../../ProviderLabel', () => ({
  ProviderLabel: ({ brandKey, fallback }: { brandKey?: string; fallback?: string }) => (
    <span>{fallback ?? brandKey}</span>
  ),
}))

const claudeListAccounts = vi.fn()
const codexListAccounts = vi.fn()
const antigravityAuth = vi.fn()
const grokAuth = vi.fn()
const getCursorAuthStatus = vi.fn()
const listRemoteClaudeAccounts = vi.fn()

Object.defineProperty(window, 'app', {
  configurable: true,
  value: new Proxy(
    {
      claudeListAccounts,
      codexListAccounts,
      antigravityAuth,
      grokAuth,
      getCursorAuthStatus,
      listPlatforms: vi.fn().mockResolvedValue(BUILTIN_PLATFORMS),
      listCredentials: vi.fn().mockResolvedValue([]),
      listBindings: vi.fn().mockResolvedValue([]),
    },
    {
      get(target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver)
        return () => Promise.resolve(null)
      },
    },
  ),
})

Object.defineProperty(window, 'environment', {
  configurable: true,
  value: { listRemoteClaudeAccounts },
})

describe('ProvidersPage unified subscriptions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSubscriptionCache()
    claudeListAccounts.mockResolvedValue([
      { credentialDir: null, loggedIn: true, isDefault: true, email: 'a@example.com' },
      { credentialDir: '/b', loggedIn: true, isDefault: false, email: 'b@example.com' },
    ])
    codexListAccounts.mockResolvedValue([
      { id: 'c1', signedIn: true, unavailable: false, isDefault: true, email: 'gpt@example.com' },
    ])
    antigravityAuth.mockResolvedValue({
      runtimeAvailable: true,
      defaultAccountId: 'cli',
      accounts: [{ id: 'cli', authMethod: 'oauth-personal', signedIn: true, isDefault: true, isCliDefault: true, hasApiKey: false }],
      activeLogin: null,
    })
    grokAuth.mockResolvedValue({ status: 'signed_out' })
    getCursorAuthStatus.mockResolvedValue({ configured: true, apiKeyName: 'my-key', userEmail: null })
    listRemoteClaudeAccounts.mockResolvedValue([])

    useSettingsStore.setState({
      providerScope: 'local',
      platforms: BUILTIN_PLATFORMS,
      credentials: [
        {
          id: 'openai-key-1',
          platformId: 'openai',
          planId: 'api',
          name: 'default',
          secret: '***',
          notes: '',
          sortOrder: 0,
        },
      ],
      bindings: [],
      fetchProviderData: vi.fn().mockResolvedValue(undefined),
    })
    useAppStore.setState({
      view: 'settings',
      providersFocusId: null,
      settingsTarget: { connectionId: 'local', projectPath: '/project' },
    })
    useChatStore.setState({
      harnessResources: {},
    } as never)
  })

  it('shows all five subscription providers with enabled grouping and live account counts', async () => {
    const user = userEvent.setup()
    render(<ProvidersPage />)

    await waitFor(() => {
      expect(screen.getByTitle('Claude')).toHaveTextContent('2 accounts')
      expect(screen.getByTitle('ChatGPT')).toHaveTextContent('1 account')
      expect(screen.getByTitle('Antigravity')).toHaveTextContent('1 account')
      expect(screen.getByTitle('Cursor')).toHaveTextContent('1 account')
    })

    expect(screen.getByText('Subscription')).toBeInTheDocument()
    expect(screen.getByText('API Platform')).toBeInTheDocument()
    expect(screen.getByText('Disabled')).toBeInTheDocument()
    expect(screen.queryByText('Enabled')).toBeNull()
    expect(screen.getByTitle('Platform')).toHaveTextContent('1 key')

    expect(screen.getByTitle('Grok')).not.toHaveTextContent(/account/)

    await user.click(screen.getByTitle('Antigravity'))
    expect(screen.getByTestId('official-panel')).toHaveTextContent('antigravity-official')

    await user.click(screen.getByTitle('Grok'))
    expect(screen.getByTestId('official-panel')).toHaveTextContent('grok-official')

    await user.click(screen.getByTitle('Cursor'))
    expect(screen.getByTestId('official-panel')).toHaveTextContent('cursor-official')
  })

  it('updates Grok status when grok-accounts-changed fires', async () => {
    render(<ProvidersPage />)
    await waitFor(() => expect(grokAuth).toHaveBeenCalledWith({ action: 'refresh' }))
    expect(screen.getByTitle('Grok')).not.toHaveTextContent(/account/)

    grokAuth.mockResolvedValue({ status: 'signed_in', email: 'g@example.com' })
    await act(async () => {
      window.dispatchEvent(new Event('grok-accounts-changed'))
    })

    await waitFor(() => {
      expect(screen.getByTitle('Grok')).toHaveTextContent('1 account')
    })
  })

  it('pre-selects the provider specified by providersFocusId and clears it', async () => {
    useAppStore.setState({ providersFocusId: 'antigravity-official' })
    render(<ProvidersPage />)

    expect(screen.getByTestId('official-panel')).toHaveTextContent('antigravity-official')
    await waitFor(() => {
      expect(useAppStore.getState().providersFocusId).toBeNull()
    })
  })

  it('renders persisted subscription accounts immediately before any IPC resolves', () => {
    const seed = (key: string, data: unknown) => localStorage.setItem(key, JSON.stringify({ at: Date.now(), data }))
    seed(claude.storageKey('local'), [{ credentialDir: null, loggedIn: true, isDefault: true, email: 'cached@example.com' }])
    seed(codex.storageKey('local'), [{ id: 'c1', signedIn: true, isDefault: true, email: 'gpt@example.com' }])
    seed(antigravity.storageKey('local'), {
      runtimeAvailable: true, defaultAccountId: 'cli',
      accounts: [{ id: 'cli', authMethod: 'oauth-personal', signedIn: true, isDefault: true, isCliDefault: true, hasApiKey: false }],
    })
    seed(grok.storageKey('local'), { status: 'signed_in', email: 'grok@example.com' })
    seed(cursor.storageKey('local'), { configured: true, apiKeyName: 'cached-key', userEmail: null })

    const pending = () => new Promise(() => {})
    claudeListAccounts.mockImplementation(pending)
    codexListAccounts.mockImplementation(pending)
    antigravityAuth.mockImplementation(pending)
    grokAuth.mockImplementation(pending)
    getCursorAuthStatus.mockImplementation(pending)

    render(<ProvidersPage />)

    expect(screen.getByText('Subscription')).toBeInTheDocument()
    expect(screen.getByTitle('Claude')).toHaveTextContent('1 account')
    expect(screen.getByTitle('ChatGPT')).toHaveTextContent('1 account')
    expect(screen.getByTitle('Antigravity')).toHaveTextContent('1 account')
    expect(screen.getByTitle('Grok')).toHaveTextContent('1 account')
    expect(screen.getByTitle('Cursor')).toHaveTextContent('1 account')
    expect(codexListAccounts).toHaveBeenCalledWith('/project', false)
  })

  it('hides local-only subscription providers when targeting a remote node', async () => {
    useSettingsStore.setState({ providerScope: 'node-1' })
    useAppStore.setState({ settingsTarget: { connectionId: 'node-1', projectPath: 'remote:node-1:/work' } })
    render(<ProvidersPage />)

    await waitFor(() => expect(screen.getByTitle('Claude')).toBeInTheDocument())
    expect(screen.getByTitle('ChatGPT')).toBeInTheDocument()
    expect(screen.queryByTitle('Antigravity')).toBeNull()
    expect(screen.queryByTitle('Grok')).toBeNull()
    expect(screen.queryByTitle('Cursor')).toBeNull()
  })
})
