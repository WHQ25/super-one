/** @vitest-environment jsdom */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubscriptionUsage } from '@superone/shared/environment'

const hoisted = vi.hoisted(() => {
  const sessionState = {
    _activeSessionId: 'session-a' as string | null,
    session: null as { sessionId: string } | null,
    sessionProvider: 'claude' as string | null,
    preferredProvider: 'claude' as string | null,
    apiProviderId: null as string | null,
    status: 'idle',
    acpAgentId: null as string | null,
    rateLimitInfo: null as null | {
      status: 'allowed_warning' | 'rejected'
      resetsAt?: number
      rateLimitType?: string
      utilization?: number
    },
  }
  return {
    codexThreadId: null as string | null,
    resolvedProviderId: undefined as string | null | undefined,
    sessionState,
    chatState: {
      activeProject: '/tmp/project',
      harnessResources: { claude: { account: { apiProvider: 'firstParty' } } },
    },
  }
})

vi.mock('@/stores/chat', () => ({
  getLatestCodexThreadId: () => hoisted.codexThreadId ?? undefined,
  useChatStore: (selector: (s: typeof hoisted.chatState) => unknown) => selector(hoisted.chatState),
  useActiveSession: (selector: (s: typeof hoisted.sessionState) => unknown) => selector(hoisted.sessionState),
}))

vi.mock('../chat/model-selector/useSelectorProviders', () => ({
  useResolvedProviderId: () => (hoisted.resolvedProviderId !== undefined ? hoisted.resolvedProviderId : hoisted.sessionState.apiProviderId),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'usageGauge.forecast.safe') return 'Expected to last until reset'
      if (key === 'usageGauge.forecast.eta') return `Runs out in about ${opts?.time}`
      if (key === 'usageGauge.forecast.warning') return 'Quota may run out before reset'
      if (key === 'usageGauge.rateLimit.approaching') return 'Approaching rate limit'
      if (key === 'usageGauge.rateLimit.limited') return 'Rate limited'
      if (key === 'usageGauge.rateLimit.percentUsed') return `${opts?.percent}% used`
      if (key === 'usageGauge.rateLimit.resetsAt') return `resets at ${opts?.time}`
      if (key === 'usageGauge.claudeTitle') return 'Claude Usage'
      if (key === 'usageGauge.percentLeft') return `${opts?.percent}% left`
      if (key === 'usageGauge.resetsIn') return `resets in ${opts?.time}`
      if (key === 'usageGauge.resetsSoon') return 'resets soon'
      if (key === 'usageGauge.updatedJustNow') return 'Updated just now'
      if (key === 'usageGauge.updating') return 'Updating…'
      if (key === 'usageGauge.threadTokens') return 'Thread Tokens'
      if (key === 'usageGauge.estimatedCredits') return 'Estimated Credits'
      if (key === 'usageGauge.noUsageInfo') return 'No usage information available'
      if (key === 'usageGauge.switchAccount') return 'Switch Subscription Account'
      if (key === 'usageGauge.allAccounts') return 'Subscriptions'
      if (key === 'usageGauge.codexTitle') return 'Codex Usage'
      if (key === 'usageGauge.accountCount') return `${opts?.n} accounts`
      if (key === 'usageGauge.currentSession') return 'Current'
      if (key === 'usageGauge.otherAccount') return 'Viewing'
      return key
    },
  }),
}))

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useReducedMotion: () => false,
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement> & { children?: React.ReactNode }) => (
      <div {...props}>{children}</div>
    ),
  },
}))

vi.mock('@superone/ui/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PopoverAnchor: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({ children, side, align, collisionPadding, role }: {
    children: React.ReactNode
    side?: string
    align?: string
    collisionPadding?: number
    role?: string
  }) => (
    <div
      role={role}
      data-slot="popover-content"
      data-side={side}
      data-align={align}
      data-collision-padding={collisionPadding}
    >
      {children}
    </div>
  ),
}))

vi.mock('@superone/ui/components/ui/icon-button', () => ({
  IconButton: ({ children, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" className={className} {...props}>{children}</button>
  ),
}))

vi.mock('@superone/ui/components/ui/button', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>{children}</button>
  ),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import { resetSubscriptionCache } from '@/subscriptions/registry'
import { UsageStatusIcon } from './UsageStatusIcon'
import { subscriptionAlertLedger } from './use-subscription-alert'

describe('UsageStatusIcon rate-limit tip', () => {
  beforeEach(() => {
    resetSubscriptionCache()
    subscriptionAlertLedger.clear()
    vi.useFakeTimers()
    hoisted.sessionState.rateLimitInfo = null
    hoisted.sessionState.status = 'idle'
    hoisted.sessionState.sessionProvider = 'claude'
    hoisted.sessionState.preferredProvider = 'claude'
    hoisted.sessionState.acpAgentId = null
    hoisted.sessionState.apiProviderId = null
    hoisted.chatState.activeProject = '/tmp/project'
    hoisted.chatState.harnessResources.claude.account.apiProvider = 'firstParty'
    hoisted.sessionState._activeSessionId = 'session-a'
    hoisted.sessionState.session = null
    hoisted.codexThreadId = null
    vi.stubGlobal('app', {
      acpGetRateLimits: vi.fn(async () => null),
      claudeListAccounts: vi.fn(async () => [
        { credentialDir: null, loggedIn: true, identityKey: 'me@example.com|org-a', email: 'me@example.com', orgId: 'org-a', orgName: 'Personal', subscriptionType: 'max', projectsDirectory: null },
      ]),
      claudeGetRateLimits: vi.fn(async () => ({
        planType: 'pro',
        windows: [{ label: '5h', usedPercent: 82, resetsAt: Math.floor(Date.now() / 1000) + 3600 }],
        fetchedAt: Date.now(),
        extraUsage: null,
      })),
      codexGetRateLimits: vi.fn(async () => null),
      codexGetAccountUsage: vi.fn(async () => null),
      codexGetAccountStatus: vi.fn(async () => ({ signedIn: true, email: 'me@openai.test', authMode: 'chatgpt', planType: 'plus' })),
      providerGetRateLimits: vi.fn(async () => null),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    hoisted.resolvedProviderId = undefined
  })

  it('does not flash a weekly warning before a safe forecast arrives', async () => {
    const now = Date.now()
    const reset = now / 1000 + 1800
    hoisted.sessionState.rateLimitInfo = { status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.8, resetsAt: reset }
    ;(window.app.claudeGetRateLimits as ReturnType<typeof vi.fn>).mockResolvedValue({
      quotaKey: 'account-safe', planType: 'Max', fetchedAt: now, extraUsage: null,
      windows: [{ id: 'seven_day', label: 'Weekly', usedPercent: 80, resetsAt: reset,
        forecast: { sampledAt: now, status: 'ready', ratePerHour: 5, exhaustsAt: now + 4 * 3600_000, confirmed: true } }],
    })
    render(<UsageStatusIcon />)
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText('Expected to last until reset')).toBeNull()
    expect(screen.getByText('20% left')).toBeInTheDocument()
  })

  it('forecasts a weekly shortfall without a provider warning and does not repeat it across sessions', async () => {
    const now = Date.now()
    ;(window.app.claudeGetRateLimits as ReturnType<typeof vi.fn>).mockResolvedValue({
      quotaKey: 'account-risk', planType: 'Max', fetchedAt: now, extraUsage: null,
      windows: [{ id: 'seven_day', label: 'Weekly', usedPercent: 80, resetsAt: now / 1000 + 86400,
        forecast: { sampledAt: now, status: 'ready', periodMs: 7 * 86_400_000, ratePerHour: 10, exhaustsAt: now + 2 * 3600_000, confirmed: true } }],
    })
    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status')).toHaveTextContent('Quota may run out before reset')
    expect(screen.getByRole('status')).toHaveTextContent('Weekly')
    expect(screen.getByRole('status')).toHaveTextContent('2h')
    await act(async () => { vi.advanceTimersByTime(6000) })
    hoisted.sessionState._activeSessionId = 'session-b'
    rerender(<UsageStatusIcon />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('polls while a long turn streams and stops polling after it finishes', async () => {
    hoisted.sessionState.status = 'streaming'
    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => { await Promise.resolve() })
    expect(window.app.claudeGetRateLimits).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(5 * 60_000) })
    expect(window.app.claudeGetRateLimits).toHaveBeenCalledTimes(2)
    hoisted.sessionState.status = 'idle'
    rerender(<UsageStatusIcon />)
    await act(async () => { await Promise.resolve() })
    expect(window.app.claudeGetRateLimits).toHaveBeenCalledTimes(3)
    await act(async () => { vi.advanceTimersByTime(5 * 60_000) })
    expect(window.app.claudeGetRateLimits).toHaveBeenCalledTimes(3)
  })

  it('reads a remote Claude session from the node and does not use this desktop login', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    hoisted.chatState.harnessResources.claude.account.apiProvider = 'gateway'
    const getUsage = vi.fn(async () => ({
      accounts: [
        { harness: 'claude', account: 'node@anthropic.test', apiProviderId: null, planType: 'max', windows: [{ label: '5h', usedPercent: 60, resetsAt: null }] },
      ],
    }))
    vi.stubGlobal('environment', { getUsage })
    render(<UsageStatusIcon />)
    await act(async () => { await Promise.resolve() })
    expect(getUsage).toHaveBeenCalledWith('node-1', false)
    expect(window.app.claudeGetRateLimits).not.toHaveBeenCalled()
    expect(window.app.claudeListAccounts).not.toHaveBeenCalled()
    expect(screen.getByText('node@anthropic.test')).toBeInTheDocument()
    expect(screen.getByText('40% left')).toBeInTheDocument()
  })

  it('shows the node gauge as unavailable when environment.usage is rejected', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    vi.stubGlobal('environment', { getUsage: vi.fn(async () => { throw new Error('unsupported method') }) })
    render(<UsageStatusIcon />)
    await act(async () => { await Promise.resolve() })
    expect(window.app.claudeGetRateLimits).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('settings.harnesses.codexAccount.usageUnavailable')
  })

  it('loads every remote subscription in one list request and inspects and refreshes a different account on the node', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    const accounts: SubscriptionUsage[] = [
      { harness: 'claude', account: 'node@anthropic.test', apiProviderId: null, planType: 'max', windows: [{ label: '5h', usedPercent: 60, resetsAt: null }] },
      { harness: 'claude', account: 'work@anthropic.test', apiProviderId: 'claude-account:/node/work', planType: 'team', windows: [{ label: '5h', usedPercent: 10, resetsAt: null }] },
      { harness: 'codex', account: 'node@openai.test', apiProviderId: 'codex-account:work', planType: 'pro', windows: [{ label: 'Weekly', usedPercent: 30, resetsAt: null }] },
      { harness: 'grok', account: 'node@x.ai', planType: 'Heavy', windows: [] },
      { harness: 'cursor', account: 'node@cursor.test', planType: 'pro', windows: [] },
      { harness: 'opencode', account: null, planType: 'Go', windows: [] },
    ]
    const getUsage = vi.fn(async () => ({ accounts }))
    vi.stubGlobal('environment', { getUsage })
    render(<UsageStatusIcon />)
    await act(async () => { await Promise.resolve() })
    getUsage.mockClear()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' })) })
    expect(getUsage).toHaveBeenCalledExactlyOnceWith('node-1', false)
    for (const account of accounts.filter((row) => row.account)) {
      expect(screen.getByRole('button', { name: new RegExp(account.account!) })).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: /OpenCode.*Go/ })).toBeInTheDocument()
    expect(screen.getByText('2 accounts')).toBeInTheDocument()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /work@anthropic.test/ })) })
    expect(screen.getByText('90% left')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Claude Usage' })).toHaveTextContent('40%')
    expect(getUsage).toHaveBeenCalledTimes(1)

    getUsage.mockResolvedValue({ accounts: accounts.map((row) => row.account === 'work@anthropic.test'
      ? { ...row, windows: [{ label: '5h', usedPercent: 20, resetsAt: null }] }
      : row) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common.refresh' })) })
    expect(getUsage).toHaveBeenLastCalledWith('node-1', true)
    expect(screen.getByText('80% left')).toBeInTheDocument()
    expect(window.app.claudeListAccounts).not.toHaveBeenCalled()
    expect(window.app.claudeGetRateLimits).not.toHaveBeenCalled()
    expect(window.app.codexGetRateLimits).not.toHaveBeenCalled()
    expect(window.app.acpGetRateLimits).not.toHaveBeenCalled()
  })

  it('shows loading and an empty result for a remote node without subscriptions', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    hoisted.sessionState.sessionProvider = 'cursor'
    let resolve!: (value: { accounts: [] }) => void
    vi.stubGlobal('environment', { getUsage: vi.fn(() => new Promise((done) => { resolve = done })) })
    render(<UsageStatusIcon />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' })) })
    expect(screen.getByRole('status')).toHaveTextContent('Updating…')
    await act(async () => { resolve({ accounts: [] }) })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getAllByText('No usage information available').length).toBeGreaterThan(0)
    expect(window.app.claudeListAccounts).not.toHaveBeenCalled()
    expect(window.app.acpGetRateLimits).not.toHaveBeenCalled()
  })

  it('retries a failed remote list without reading subscriptions from the controller', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    hoisted.sessionState.sessionProvider = 'cursor'
    const getUsage = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ accounts: [
      { harness: 'codex', account: 'node@openai.test', planType: 'pro', windows: [], error: 'expired login' },
    ] })
    vi.stubGlobal('environment', { getUsage })
    render(<UsageStatusIcon />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' })) })
    expect(screen.getByRole('status')).toHaveTextContent('settings.harnesses.codexAccount.usageUnavailable')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common.retry' })) })
    expect(screen.getByRole('button', { name: /node@openai.test/ })).toHaveTextContent('settings.harnesses.codexAccount.usageUnavailable')
    expect(getUsage).toHaveBeenNthCalledWith(1, 'node-1', false)
    expect(getUsage).toHaveBeenNthCalledWith(2, 'node-1', false)
    expect(window.app.claudeListAccounts).not.toHaveBeenCalled()
    expect(window.app.codexGetRateLimits).not.toHaveBeenCalled()
    expect(window.app.acpGetRateLimits).not.toHaveBeenCalled()
  })

  it('treats a remote desktop default Codex login as the one managed account', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    hoisted.sessionState.sessionProvider = 'codex'
    hoisted.sessionState.preferredProvider = 'codex'
    hoisted.sessionState.apiProviderId = null
    ;(window.app.codexGetAccountStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      signedIn: true, email: null, authMode: 'chatgpt', planType: 'pro',
    })
    ;(window.app.codexGetRateLimits as ReturnType<typeof vi.fn>).mockResolvedValue({
      planType: 'pro',
      primary: { windowDurationMins: 10080, usedPercent: 74, resetsAt: null },
      secondary: null,
    })
    vi.stubGlobal('environment', { getUsage: vi.fn(async () => ({ accounts: [
      { harness: 'codex', account: 'vensen@openai.test', apiProviderId: 'codex-account:work', isDefault: true, planType: 'Pro 200', windows: [{ label: '7d', usedPercent: 74, resetsAt: null }] },
      { harness: 'grok', account: 'dev@x.ai', planType: 'SuperGrok Heavy', windows: [{ label: 'Weekly limit', usedPercent: 16, resetsAt: null }] },
    ] })) })

    render(<UsageStatusIcon />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' })) })

    const account = screen.getByRole('button', { name: /vensen@openai.test/ })
    expect(account).toHaveClass('border-primary/50')
    expect(screen.getAllByRole('button', { name: /vensen@openai.test/ })).toHaveLength(1)
    expect(screen.queryByText('Codex Usage')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /dev@x.ai/ })).toBeInTheDocument()
  })

  it('treats the only Codex row from an older node as the default login', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    hoisted.sessionState.sessionProvider = 'codex'
    hoisted.sessionState.preferredProvider = 'codex'
    ;(window.app.codexGetAccountStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      signedIn: true, email: null, authMode: 'chatgpt', planType: 'pro',
    })
    vi.stubGlobal('environment', { getUsage: vi.fn(async () => ({ accounts: [
      { harness: 'codex', account: 'vensen@openai.test', apiProviderId: 'codex-account:work', planType: 'Pro 200', windows: [{ label: '7d', usedPercent: 74, resetsAt: null }] },
    ] })) })

    render(<UsageStatusIcon />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' })) })

    expect(screen.getByRole('button', { name: /vensen@openai.test/ })).toHaveClass('border-primary/50')
    expect(screen.queryByText('Codex Usage')).not.toBeInTheDocument()
  })

  it('keeps a separate Codex card when the remote session is not that node login', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    hoisted.sessionState.sessionProvider = 'codex'
    hoisted.sessionState.preferredProvider = 'codex'
    hoisted.sessionState.apiProviderId = 'codex-account:other'
    ;(window.app.codexGetAccountStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      signedIn: true, email: null, authMode: 'chatgpt', planType: 'pro',
    })
    vi.stubGlobal('environment', { getUsage: vi.fn(async () => ({ accounts: [
      { harness: 'codex', account: 'vensen@openai.test', apiProviderId: 'codex-account:work', isDefault: true, planType: 'Pro 200', windows: [{ label: '7d', usedPercent: 74, resetsAt: null }] },
    ] })) })

    render(<UsageStatusIcon />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' })) })

    expect(screen.getByRole('button', { name: /vensen@openai.test/ })).not.toHaveClass('border-primary/50')
    expect(screen.getByText('Codex Usage')).toBeInTheDocument()
  })

  it('ignores a late subscription list from a node after switching to another node', async () => {
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    hoisted.sessionState.sessionProvider = 'cursor'
    let resolve!: (value: unknown) => void
    const getUsage = vi.fn().mockImplementationOnce(() => new Promise((done) => { resolve = done }))
      .mockResolvedValueOnce({ accounts: [
        { harness: 'codex', account: 'second@openai.test', planType: 'pro', windows: [] },
      ] })
    vi.stubGlobal('environment', { getUsage })
    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' })) })
    hoisted.chatState.activeProject = 'remote:node-2:/home/me/app'
    rerender(<UsageStatusIcon />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' })) })
    await act(async () => { resolve({ accounts: [
      { harness: 'codex', account: 'first@openai.test', planType: 'pro', windows: [] },
    ] }) })
    expect(getUsage).toHaveBeenLastCalledWith('node-2', false)
    expect(screen.getByRole('button', { name: /second@openai.test/ })).toBeInTheDocument()
    expect(screen.queryByText('first@openai.test')).not.toBeInTheDocument()
  })

  it('names the ChatGPT account in the Codex gauge, but not when a third-party key is in use', async () => {
    hoisted.sessionState.sessionProvider = 'codex'
    hoisted.sessionState.preferredProvider = 'codex'
    ;(window.app.codexGetRateLimits as ReturnType<typeof vi.fn>).mockResolvedValue({
      planType: 'plus',
      primary: { windowDurationMins: 300, usedPercent: 40, resetsAt: null },
      secondary: null,
    })

    const { unmount } = render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      fireEvent.click(screen.getByText('60%').closest('button')!)
      await Promise.resolve()
    })
    expect(screen.getByText('me@openai.test')).toBeInTheDocument()
    unmount()

    // An apiProviderId means the turn bills a third-party key — naming the OAuth account there
    // would point at a subscription this session never touches.
    hoisted.sessionState.apiProviderId = 'cred_01H8XYZ'
    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      fireEvent.click(screen.getByText('60%').closest('button')!)
      await Promise.resolve()
    })
    expect(screen.queryByText('me@openai.test')).toBeNull()
  })

  it('gives the icon-only gauge trigger an accessible name', async () => {
    // The title slot now renders brand artwork, so the translated string is the only thing left
    // that names this control for a screen reader.
    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.getByRole('button', { name: 'Claude Usage' })).toBeInTheDocument()
  })

  it('names the account in the popover even when only one is signed in', async () => {
    // The default domain's identity changes whenever the user runs `claude /login` in their own
    // terminal, so "only one account" does not mean "no need to say which one".
    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    // fireEvent, not userEvent: this suite runs on fake timers, which deadlock user-event and
    // every findBy*/waitFor helper.
    await act(async () => {
      // The gauge trigger carries the remaining-percent badge (82% used -> 18% left).
      fireEvent.click(screen.getByText('18%').closest('button')!)
      await Promise.resolve()
    })

    expect(screen.getByText('me@example.com')).toBeInTheDocument()
  })

  it('keeps the first-party gauge when the session runs on a non-default Claude account', async () => {
    // A Claude account carries an apiProviderId, so a "has an id means third-party" gate would
    // route it to providerGetRateLimits — an endpoint it has no entry in — and drop the gauge.
    hoisted.sessionState.apiProviderId = 'claude-account:/domains/work'

    hoisted.chatState.harnessResources.claude.account.apiProvider = 'bedrock'
    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(window.app.claudeGetRateLimits).toHaveBeenCalledWith(false, '/domains/work')
    expect(window.app.providerGetRateLimits).not.toHaveBeenCalled()
  })

  it('still routes a third-party credential id to the provider gauge', async () => {
    hoisted.sessionState.apiProviderId = 'cred_01H8XYZ'

    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(window.app.providerGetRateLimits).toHaveBeenCalled()
    expect(window.app.claudeGetRateLimits).not.toHaveBeenCalled()
  })

  it('shows tip from rateLimitInfo and auto-dismisses after 6s without residual highlight', async () => {
    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.queryByRole('status')).toBeNull()

    hoisted.sessionState.rateLimitInfo = {
      status: 'allowed_warning',
      utilization: 0.82,
      resetsAt: Math.floor(Date.now() / 1000) + 3600,
    }
    rerender(<UsageStatusIcon />)

    expect(screen.getByRole('status')).toHaveTextContent('Approaching rate limit')
    expect(screen.getByRole('status')).toHaveTextContent('82% used')

    await act(async () => {
      vi.advanceTimersByTime(6_000)
    })

    expect(screen.queryByRole('status')).toBeNull()
  })

  it('anchors the tip above the gauge, end-aligned', async () => {
    hoisted.sessionState.rateLimitInfo = {
      status: 'allowed_warning',
      utilization: 0.82,
    }

    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    const tip = screen.getByRole('status')
    expect(tip).toHaveAttribute('data-side', 'top')
    expect(tip).toHaveAttribute('data-align', 'end')
  })

  it('shows the tip again for a new episode after the limit clears', async () => {
    const rejected = { status: 'rejected' as const, rateLimitType: 'api' }
    hoisted.sessionState.rateLimitInfo = rejected
    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('status')).toHaveTextContent('Rate limited')

    await act(async () => {
      vi.advanceTimersByTime(6_000)
    })
    expect(screen.queryByRole('status')).toBeNull()

    // A served turn ends the episode…
    hoisted.sessionState.rateLimitInfo = null
    rerender(<UsageStatusIcon />)
    expect(screen.queryByRole('status')).toBeNull()

    // …so hitting the same limit later is a new episode, not a stale duplicate.
    hoisted.sessionState.rateLimitInfo = { ...rejected }
    rerender(<UsageStatusIcon />)
    expect(screen.getByRole('status')).toHaveTextContent('Rate limited')
  })

  it('does not re-tip the same episode after switching sessions and back', async () => {
    const warning = {
      status: 'allowed_warning' as const,
      utilization: 0.82,
      resetsAt: Math.floor(Date.now() / 1000) + 3600,
    }
    hoisted.sessionState.rateLimitInfo = warning
    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('status')).toHaveTextContent('Approaching rate limit')

    await act(async () => {
      vi.advanceTimersByTime(6_000)
    })
    expect(screen.queryByRole('status')).toBeNull()

    // Switch to another session with no rate-limit state (clears active info).
    hoisted.sessionState._activeSessionId = 'session-b'
    hoisted.sessionState.rateLimitInfo = null
    rerender(<UsageStatusIcon />)
    expect(screen.queryByRole('status')).toBeNull()

    // Return to the original session — same episode must not reappear.
    hoisted.chatState.harnessResources.claude.account.apiProvider = 'firstParty'
    hoisted.sessionState._activeSessionId = 'session-a'
    hoisted.sessionState.rateLimitInfo = warning
    rerender(<UsageStatusIcon />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('hides tips whose resetsAt has already elapsed', async () => {
    hoisted.sessionState.rateLimitInfo = {
      status: 'rejected',
      resetsAt: Math.floor(Date.now() / 1000) - 60,
    }
    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.queryByRole('status')).toBeNull()
  })

  it('renders the Grok credits gauge from acpGetRateLimits', async () => {
    hoisted.sessionState.sessionProvider = 'acp-grok'
    hoisted.sessionState.preferredProvider = 'acp-grok'
    hoisted.sessionState.acpAgentId = 'grok-build'
    vi.stubGlobal('app', {
      acpGetRateLimits: vi.fn(async () => ({
        title: 'Grok Build',
        planType: 'SuperGrok Heavy',
        windows: [{ label: 'Weekly limit', usedPercent: 100, resetsAt: null }],
        extraUsage: null,
        creditBalanceDollars: 12.34,
        account: 'dev@x.ai',
        fetchedAt: Date.now(),
      })),
    })

    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    // The title is the Grok brand lockup (artwork), so the trigger carries the name.
    expect(screen.getByRole('button', { name: 'Grok Build' })).toBeInTheDocument()
    expect(screen.queryByText('Grok Build')).toBeNull()
    expect(screen.getByText('SuperGrok Heavy')).toBeInTheDocument()
    expect(screen.getByText('dev@x.ai')).toBeInTheDocument()
    expect(screen.getByText('Weekly limit')).toBeInTheDocument()
    // Fully spent pool reads as 0% left, and the badge mirrors it.
    expect(screen.getAllByText('0% left').length).toBeGreaterThan(0)
    expect(screen.getByText('$12.34')).toBeInTheDocument()
  })

  it('retries Grok billing after the first empty prewarm fetch', async () => {
    hoisted.sessionState.sessionProvider = 'acp-grok'
    hoisted.sessionState.preferredProvider = 'acp-grok'
    hoisted.sessionState.acpAgentId = 'grok-build'
    const payload = {
      title: 'Grok Build',
      planType: 'SuperGrok Heavy',
      windows: [{ label: 'Weekly limit', usedPercent: 0, resetsAt: null }],
      extraUsage: null,
      fetchedAt: Date.now(),
    }
    const acpGetRateLimits = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(payload)
    vi.stubGlobal('app', { acpGetRateLimits })

    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('button', { name: 'Grok Build' })).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(2_000)
      await Promise.resolve()
    })

    expect(acpGetRateLimits).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Grok Build' })).toBeInTheDocument()
    expect(screen.getByText('SuperGrok Heavy')).toBeInTheDocument()
  })

  it('stays hidden for OpenCode, which has no ACP billing surface', async () => {
    hoisted.sessionState.sessionProvider = 'opencode'
    hoisted.sessionState.preferredProvider = 'opencode'
    hoisted.sessionState.acpAgentId = null
    const acpGetRateLimits = vi.fn(async () => null)
    vi.stubGlobal('app', { acpGetRateLimits })

    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(acpGetRateLimits).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows rejected tip copy', async () => {
    hoisted.sessionState.rateLimitInfo = {
      status: 'rejected',
      resetsAt: Math.floor(Date.now() / 1000) + 7200,
    }
    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.getByRole('status')).toHaveTextContent('Rate limited')
  })

  it('requests and renders per-thread Codex usage', async () => {
    hoisted.sessionState.sessionProvider = 'codex'
    hoisted.sessionState.preferredProvider = 'codex'
    hoisted.codexThreadId = 'thread-1'
    const codexGetAccountUsage = vi.fn(async () => ({
      lifetimeTokens: null,
      peakDailyTokens: null,
      longestRunningTurnSec: null,
      currentStreakDays: null,
      longestStreakDays: null,
      threadUsage: {
        threadId: 'thread-1',
        estimatedUsageCreditsMicros: 12,
        estimatedUsageUsdMicros: null,
        groups: [{ model: 'gpt-next', reasoningEffort: 'ultra', speed: 'fast', estimatedUsageCreditsMicros: 12, netNewInputTokens: null, cachedInputTokens: null, inputTokens: null, outputTokens: null, totalTokens: 56 }],
      },
    }))
    vi.stubGlobal('app', {
      ...window.app,
      codexGetRateLimits: vi.fn(async () => ({
        title: 'Codex', planType: 'pro', primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: null }, secondary: null,
      })),
      codexGetAccountUsage,
    })

    render(<UsageStatusIcon />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(codexGetAccountUsage).toHaveBeenCalledWith('/tmp/project', null, 'thread-1', false)
    expect(screen.getByText('Thread Tokens')).toBeInTheDocument()
    expect(screen.getByText('Estimated Credits')).toBeInTheDocument()
  })

  it('keeps account quota visible while a new thread loads and exposes manual refresh', async () => {
    hoisted.sessionState.sessionProvider = 'codex'
    hoisted.sessionState.preferredProvider = 'codex'
    const limits = vi.fn().mockResolvedValueOnce({
      planType: 'plus', primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: null }, secondary: null, fetchedAt: Date.now(),
    }).mockImplementation(() => new Promise(() => {}))
    ;(window.app.codexGetRateLimits as ReturnType<typeof vi.fn>) = limits
    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(screen.getByText('60%')).toBeInTheDocument()
    expect(screen.getByText('Updated just now')).toBeInTheDocument()
    hoisted.codexThreadId = 'new-thread'
    rerender(<UsageStatusIcon />)
    expect(screen.getByText('60%')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common.refresh' })); await Promise.resolve() })
    expect(limits).toHaveBeenLastCalledWith('/tmp/project', null, true)
    expect(screen.getByText('Updating…')).toBeInTheDocument()
  })

  it('keeps the gauge icon resident without percentage for untracked providers and shows no-usage state', async () => {
    hoisted.sessionState.sessionProvider = 'cursor'
    hoisted.sessionState.preferredProvider = 'cursor'

    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    const trigger = screen.getByRole('button', { name: 'Cursor' })
    expect(trigger).toBeInTheDocument()
    expect(trigger).not.toHaveTextContent('%')
    expect(screen.getByText('No usage information available')).toBeInTheDocument()
  })

  it('switches to grouped account cards when clicking the header and inspects another account on card click', async () => {
    ;(window.app.claudeListAccounts as ReturnType<typeof vi.fn>).mockResolvedValue([
      { credentialDir: null, loggedIn: true, email: 'personal@example.com', orgName: 'Personal', subscriptionType: 'max' },
      { credentialDir: '/domains/work', loggedIn: true, email: 'work@company.io', orgName: 'Company', subscriptionType: 'team' },
    ])
    ;(window.app.claudeGetRateLimits as ReturnType<typeof vi.fn>).mockImplementation(async (_force?: boolean, dir?: string | null) => ({
      planType: dir === '/domains/work' ? 'Team' : 'Max',
      windows: [
        { label: '5h', usedPercent: dir === '/domains/work' ? 10 : 82, resetsAt: Math.floor(Date.now() / 1000) + 3600 },
        { label: '7d', usedPercent: dir === '/domains/work' ? 20 : 40, resetsAt: Math.floor(Date.now() / 1000) + 86400 },
      ],
      fetchedAt: Date.now(),
      extraUsage: null,
    }))
    window.app.codexListAccounts = vi.fn(async () => [
      { id: 'codex-1', signedIn: true, isDefault: true, email: 'dev@openai.test', planType: 'pro', authMode: 'chatgpt' as const, requiresOpenaiAuth: true },
    ])
    ;(window.app.codexGetRateLimits as ReturnType<typeof vi.fn>).mockResolvedValue({
      planType: 'pro',
      primary: { windowDurationMins: 300, usedPercent: 35, resetsAt: null },
      secondary: { windowDurationMins: 10080, usedPercent: 50, resetsAt: null },
      fetchedAt: Date.now(),
    })
    ;(window.app.acpGetRateLimits as ReturnType<typeof vi.fn>).mockImplementation(async (_path: string, agentId: string) => {
      if (agentId === 'grok-build') {
        return {
          title: 'Grok Build',
          account: 'grok@x.ai',
          planType: 'Pro',
          windows: [{ label: 'Monthly limit', usedPercent: 25, resetsAt: null }],
          extraUsage: null,
          fetchedAt: Date.now(),
        }
      }
      return null
    })

    const { container } = render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    // Sidebar badge reflects active session (82% used -> 18% remaining)
    const trigger = screen.getByRole('button', { name: 'Claude Usage' })
    expect(trigger).toHaveTextContent('18%')

    // Click header to open grouped multi-account card list view
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByText('Subscriptions')).toBeInTheDocument()
    expect(screen.queryByText('Current')).not.toBeInTheDocument()
    expect(screen.getByText('work@company.io')).toBeInTheDocument()
    expect(screen.getByText('dev@openai.test')).toBeInTheDocument()
    expect(screen.getByText('grok@x.ai')).toBeInTheDocument()
    expect(container.querySelector('[data-slot="scroll-area-viewport"]')).toHaveClass('scroll-edge-fade-y')

    // Provider group header shows '2 accounts' and can collapse and expand its cards
    expect(screen.getByText('2 accounts')).toBeInTheDocument()
    const groupButtons = container.querySelectorAll('button[aria-expanded]')
    expect(groupButtons.length).toBeGreaterThan(0)
    expect(groupButtons[0]).toHaveAttribute('aria-expanded', 'true')
    await act(async () => {
      fireEvent.click(groupButtons[0]!)
    })
    expect(groupButtons[0]).toHaveAttribute('aria-expanded', 'false')
    await act(async () => {
      fireEvent.click(groupButtons[0]!)
    })
    expect(groupButtons[0]).toHaveAttribute('aria-expanded', 'true')

    // Click the second Claude account card to switch back to detail view for that account
    await act(async () => {
      fireEvent.click(screen.getByText('work@company.io').closest('button')!)
      await Promise.resolve()
    })

    expect(screen.getByText('work@company.io · Company')).toBeInTheDocument()
    expect(screen.getByText('90% left')).toBeInTheDocument()
    // Sidebar trigger badge stays bound to the active session (18%)
    expect(trigger).toHaveTextContent('18%')
  })

  it('isolates Grok and Antigravity usage state across ACP agent switches and ignores stale in-flight fetches', async () => {
    hoisted.sessionState.sessionProvider = 'acp-grok'
    hoisted.sessionState.preferredProvider = 'acp-grok'
    hoisted.sessionState.acpAgentId = 'grok-build'

    let resolveLateGrok!: (value: unknown) => void
    const acpGetRateLimits = vi.fn((_path: string, agentId: string) => {
      if (agentId === 'grok-build') {
        return new Promise((resolve) => {
          resolveLateGrok = resolve
        })
      }
      return Promise.resolve({
        title: 'Antigravity',
        planType: 'AI Pro',
        account: 'dev@google.test',
        windows: [{ label: 'Claude Opus 4.6', usedPercent: 30, resetsAt: null }],
        extraUsage: null,
        fetchedAt: Date.now(),
      })
    })
    vi.stubGlobal('app', { ...window.app, acpGetRateLimits })

    const { rerender } = render(<UsageStatusIcon />)
    expect(acpGetRateLimits).toHaveBeenCalledWith('/tmp/project', 'grok-build', false)

    hoisted.sessionState.sessionProvider = 'acp-antigravity'
    hoisted.sessionState.preferredProvider = 'acp-antigravity'
    hoisted.sessionState.acpAgentId = 'antigravity'
    rerender(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.getByRole('button', { name: 'Antigravity' })).toHaveTextContent('70%')
    expect(screen.getByText('AI Pro')).toBeInTheDocument()
    expect(screen.getByText('dev@google.test')).toBeInTheDocument()
    expect(screen.queryByText('SuperGrok Heavy')).toBeNull()
    expect(screen.queryByText('grok@x.ai')).toBeNull()

    await act(async () => {
      resolveLateGrok({
        title: 'Grok Build',
        planType: 'SuperGrok Heavy',
        account: 'grok@x.ai',
        windows: [{ label: 'Weekly limit', usedPercent: 95, resetsAt: null }],
        extraUsage: null,
        creditBalanceDollars: 42,
        fetchedAt: Date.now(),
      })
      await Promise.resolve()
    })

    expect(screen.getByRole('button', { name: 'Antigravity' })).toHaveTextContent('70%')
    expect(screen.getByText('AI Pro')).toBeInTheDocument()
    expect(screen.getByText('dev@google.test')).toBeInTheDocument()
    expect(screen.queryByText('SuperGrok Heavy')).toBeNull()
    expect(screen.queryByText('grok@x.ai')).toBeNull()
    expect(screen.queryByText('$42.00')).toBeNull()

    acpGetRateLimits.mockImplementation(async (_path: string, agentId: string) => {
      if (agentId === 'grok-build') return null
      return null
    })
    hoisted.sessionState.sessionProvider = 'acp-grok'
    hoisted.sessionState.preferredProvider = 'acp-grok'
    hoisted.sessionState.acpAgentId = 'grok-build'
    rerender(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.queryByText('AI Pro')).toBeNull()
    expect(screen.queryByText('dev@google.test')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Antigravity' })).toBeNull()
  })

  it('keeps ACP quota across local project switches and skips local acpGetRateLimits on remote projects', async () => {
    hoisted.sessionState.sessionProvider = 'acp-grok'
    hoisted.sessionState.preferredProvider = 'acp-grok'
    hoisted.sessionState.acpAgentId = 'grok-build'

    const acpGetRateLimits = vi.fn(async () => ({
      title: 'Grok Build',
      planType: 'SuperGrok Heavy',
      account: 'grok@x.ai',
      windows: [{ label: 'Weekly limit', usedPercent: 25, resetsAt: null }],
      extraUsage: null,
      fetchedAt: Date.now(),
    }))
    vi.stubGlobal('app', { ...window.app, acpGetRateLimits })

    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(acpGetRateLimits).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Grok Build' })).toHaveTextContent('75%')

    hoisted.chatState.activeProject = '/tmp/project-b'
    rerender(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(acpGetRateLimits).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Grok Build' })).toHaveTextContent('75%')

    acpGetRateLimits.mockClear()
    hoisted.chatState.activeProject = 'remote:node-1:/home/me/app'
    rerender(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(acpGetRateLimits).not.toHaveBeenCalled()
    hoisted.chatState.activeProject = '/tmp/project'
  })

  it('forwards Antigravity apiProviderId, refreshes on account changes, and supports multi-account cards', async () => {
    const cliAccountId = 'cli'
    const workAccountId = '11111111-1111-4111-8111-111111111111'
    const workProviderId = `antigravity-account:${workAccountId}`
    hoisted.sessionState.sessionProvider = 'acp-antigravity'
    hoisted.sessionState.preferredProvider = 'acp-antigravity'
    hoisted.sessionState.acpAgentId = 'antigravity'
    hoisted.sessionState.apiProviderId = workProviderId

    const acpGetRateLimits = vi.fn(async (_path: string, agentId: string, _force?: boolean, apiProviderId?: string | null) => {
      if (agentId !== 'antigravity') return null
      if (apiProviderId === workProviderId) {
        return {
          title: 'Antigravity',
          account: 'work@google.test',
          email: 'work@google.test',
          planType: null,
          windows: [
            { id: 'gemini-5h', label: 'Gemini · 5 Hours', usedPercent: 20, resetsAt: null },
            { id: 'gemini-weekly', label: 'Gemini · Weekly', usedPercent: 10, resetsAt: null },
          ],
          extraUsage: null,
          fetchedAt: Date.now(),
        }
      }
      return {
        title: 'Antigravity',
        account: 'personal@google.test',
        email: 'personal@google.test',
        planType: null,
        windows: [
          { id: 'gemini-5h', label: 'Gemini · 5 Hours', usedPercent: 65, resetsAt: null },
        ],
        extraUsage: null,
        fetchedAt: Date.now(),
      }
    })
    const antigravityAuth = vi.fn(async () => ({
      runtimeAvailable: true,
      defaultAccountId: cliAccountId,
      accounts: [
        { id: cliAccountId, authMethod: 'oauth-personal', signedIn: true, isDefault: true, isCliDefault: true, email: 'personal@google.test', hasApiKey: false },
        { id: workAccountId, label: 'Work', authMethod: 'oauth-personal', signedIn: true, isDefault: false, isCliDefault: false, email: 'work@google.test', hasApiKey: false },
      ],
    }))
    vi.stubGlobal('app', { ...window.app, acpGetRateLimits, antigravityAuth })

    render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(acpGetRateLimits).toHaveBeenCalledWith('/tmp/project', 'antigravity', false, workProviderId)
    expect(screen.getByRole('button', { name: 'Antigravity' })).toHaveTextContent('80%')
    expect(screen.getByText('work@google.test')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch Subscription Account' }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByText('personal@google.test')).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByText('personal@google.test').closest('button')!)
      await Promise.resolve()
    })

    expect(screen.getByText('35% left')).toBeInTheDocument()

    acpGetRateLimits.mockClear()
    await act(async () => {
      window.dispatchEvent(new Event('antigravity-accounts-changed'))
      await Promise.resolve()
    })
    expect(acpGetRateLimits).toHaveBeenCalledWith('/tmp/project', 'antigravity', true, workProviderId)
  })

  it('skips acpGetRateLimits and renders untracked gauge when Antigravity uses a custom provider', async () => {
    const acpGetRateLimits = vi.fn(async () => ({
      title: 'Antigravity',
      account: 'personal@google.test',
      windows: [{ id: 'gemini-5h', label: 'Gemini · 5 Hours', usedPercent: 20, resetsAt: null }],
      extraUsage: null,
      fetchedAt: Date.now(),
    }))
    vi.stubGlobal('app', { ...window.app, acpGetRateLimits })

    hoisted.sessionState.sessionProvider = 'acp-antigravity'
    hoisted.sessionState.preferredProvider = 'acp-antigravity'
    hoisted.sessionState.acpAgentId = 'antigravity'
    hoisted.sessionState.apiProviderId = 'custom-gemini-1'

    const { rerender } = render(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(acpGetRateLimits).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Antigravity' })).toBeInTheDocument()
    expect(screen.queryByText('80%')).toBeNull()

    hoisted.sessionState.apiProviderId = null
    hoisted.resolvedProviderId = 'custom-gemini-bound'
    rerender(<UsageStatusIcon />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(acpGetRateLimits).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Antigravity' })).toBeInTheDocument()
    expect(screen.queryByText('80%')).toBeNull()
  })
})
