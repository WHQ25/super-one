/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OfficialProviderPanel } from './OfficialProviderPanel'
import { resetSubscriptionCache } from '@/subscriptions/registry'

const claudeListAccounts = vi.fn()
const codexListAccounts = vi.fn()
const antigravityAuth = vi.fn()
const grokAuth = vi.fn()
const getCursorAuthStatus = vi.fn()

vi.mock('@/stores/chat', () => ({
  useActiveSession: (selector: (state: unknown) => unknown) =>
    selector({ _providerSessionId: null }),
  useChatStore: (selector: (state: unknown) => unknown) =>
    selector({
      activeProject: '/project',
      harnessResources: { claude: null },
      initializeHarness: vi.fn(),
    }),
}))

vi.mock('@/stores/app', () => ({
  selectSettingsProjectPath: (state: { currentFolder: string }) => state.currentFolder,
  useAppStore: (selector: (state: unknown) => unknown) => selector({ currentFolder: '/project' }),
}))

vi.mock('../../ProviderLabel', () => ({
  ProviderLabel: ({ brandKey }: { brandKey?: string }) => <span>{brandKey ?? 'Provider'}</span>,
}))

Object.defineProperty(window, 'app', {
  configurable: true,
  value: new Proxy(
    { claudeListAccounts, codexListAccounts, antigravityAuth, grokAuth, getCursorAuthStatus },
    {
      get(target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver)
        return () => Promise.resolve(null)
      },
    },
  ),
})

describe('OfficialProviderPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSubscriptionCache()
    claudeListAccounts.mockResolvedValue([])
    codexListAccounts.mockResolvedValue([])
    antigravityAuth.mockResolvedValue({
      runtimeAvailable: true,
      defaultAccountId: null,
      accounts: [],
      activeLogin: null,
    })
    grokAuth.mockResolvedValue({ status: 'signed_out' })
    getCursorAuthStatus.mockResolvedValue({ configured: false, apiKeyName: null, userEmail: null })
  })

  it('renders the Claude account list for claude-official', async () => {
    render(<OfficialProviderPanel platformId="claude-official" />)

    expect(await screen.findByText(/not signed in/i)).toBeInTheDocument()
    expect(claudeListAccounts).toHaveBeenCalled()
    expect(codexListAccounts).not.toHaveBeenCalled()
  })

  it('renders the ChatGPT account manager for openai-official', async () => {
    render(<OfficialProviderPanel platformId="openai-official" />)

    expect(await screen.findByRole('region', { name: 'ChatGPT Accounts' })).toBeInTheDocument()
    expect(codexListAccounts).toHaveBeenCalledWith('/project')
    expect(claudeListAccounts).not.toHaveBeenCalled()
  })

  it('renders the Antigravity account manager for antigravity-official', async () => {
    render(<OfficialProviderPanel platformId="antigravity-official" />)

    expect(await screen.findByRole('button', { name: /Add Account/i })).toBeInTheDocument()
    expect(antigravityAuth).toHaveBeenCalledWith({ action: 'list' })
    expect(antigravityAuth).not.toHaveBeenCalledWith({ action: 'refresh' })
  })

  it('renders the Grok auth panel for grok-official', async () => {
    render(<OfficialProviderPanel platformId="grok-official" />)

    expect(await screen.findByRole('button', { name: 'Sign In' })).toBeInTheDocument()
    expect(grokAuth).toHaveBeenCalledWith({ action: 'refresh' })
  })

  it('renders the Cursor account panel for cursor-official', async () => {
    render(<OfficialProviderPanel platformId="cursor-official" />)

    expect(await screen.findByText('Cursor User API Key')).toBeInTheDocument()
    expect(getCursorAuthStatus).toHaveBeenCalled()
  })
})
