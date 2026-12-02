import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState, type ReactNode } from 'react'
import { userEvent, within } from 'storybook/test'
import i18n from 'i18next'
import type { EnvironmentUsageReport } from '@superone/shared/environment'
import { Settings, Wifi } from 'lucide-react'
import { mockIpc } from '../../../../.storybook/mock-ipc'
import {
  createDefaultPerSessionState,
  createDefaultProjectState,
  useChatStore,
} from '@/stores/chat'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { SidebarFrame } from './sidebar/SidebarFrame'
import { UsageStatusIcon } from './UsageStatusIcon'

/** Must match `.storybook/preview.tsx` applyHarness() so the global harness toolbar does not stomp a different project key. */
const SB_PROJECT = '__storybook__'
const SB_SESSION = 'sb'
const SIDEBAR_WIDTH = 240

type RateLimitTipSeed = {
  status: 'allowed_warning' | 'rejected'
  utilization?: number
  resetsAt?: number
} | null

function mockRateLimitIpc(): void {
  mockIpc('app', 'claudeListAccounts', async () => [
    { credentialDir: null, loggedIn: true, isDefault: true, email: 'personal@example.com', orgName: 'Personal', subscriptionType: 'Max' },
    { credentialDir: '/domains/work', loggedIn: true, isDefault: false, email: 'work@company.io', orgName: 'SuperOne Team', subscriptionType: 'Team' },
    { credentialDir: '/domains/studio', loggedIn: true, isDefault: false, email: 'studio@creative.dev', orgName: 'Creative Studio', subscriptionType: 'Pro' },
  ])
  mockIpc('app', 'claudeGetRateLimits', async (_force, dir) => ({
    planType: dir === '/domains/work' ? 'Team' : dir === '/domains/studio' ? 'Pro' : 'Max',
    windows: dir === '/domains/work'
      ? [
          { label: '5h', usedPercent: 12, resetsAt: Math.floor(Date.now() / 1000) + 4 * 3600 },
          { label: '7d', usedPercent: 18, resetsAt: Math.floor(Date.now() / 1000) + 5 * 24 * 3600 },
        ]
      : dir === '/domains/studio'
        ? [
            { label: '5h', usedPercent: 55, resetsAt: Math.floor(Date.now() / 1000) + 2 * 3600 },
            { label: '7d', usedPercent: 30, resetsAt: Math.floor(Date.now() / 1000) + 6 * 24 * 3600 },
          ]
        : [
            { label: '5h', usedPercent: 82, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 },
            { label: '7d', usedPercent: 41, resetsAt: Math.floor(Date.now() / 1000) + 4 * 24 * 3600 },
          ],
    extraUsage: dir ? null : { usedDollars: 1.2, limitDollars: 25 },
    resetGrants: dir ? [] : [{ resetsLeft: 2, expiresAt: Math.floor(Date.now() / 1000) + 3 * 24 * 3600 }],
    fetchedAt: Date.now(),
  }))
  mockIpc('app', 'codexListAccounts', async () => [
    { id: '11111111-1111-4111-8111-111111111111', signedIn: true, isDefault: true, email: 'personal@openai.com', planType: 'plus', authMode: 'chatgpt', requiresOpenaiAuth: true },
    { id: '22222222-2222-4222-8222-222222222222', signedIn: true, isDefault: false, email: 'work@openai.com', planType: 'pro', authMode: 'chatgpt', requiresOpenaiAuth: true },
    { id: '33333333-3333-4333-8333-333333333333', signedIn: true, isDefault: false, email: 'research@openai.com', planType: 'free', authMode: 'chatgpt', requiresOpenaiAuth: true },
  ])
  mockIpc('app', 'codexGetRateLimits', async (_path, providerId) => {
    const id = String(providerId ?? '')
    const isWork = id.includes('2222')
    const isFree = id.includes('3333')
    return {
      planType: isWork ? 'pro' : isFree ? 'free' : 'plus',
      primary: {
        usedPercent: isWork ? 64 : isFree ? 0 : 28,
        windowDurationMins: isFree ? 43200 : 300,
        resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600,
      },
      secondary: isFree
        ? null
        : {
            usedPercent: isWork ? 45 : 41,
            windowDurationMins: 10080,
            resetsAt: Math.floor(Date.now() / 1000) + 4 * 86400,
          },
      fetchedAt: Date.now(),
    }
  })
  mockIpc('app', 'codexGetAccountUsage', async () => null)
  mockIpc('app', 'providerGetRateLimits', async () => null)
  mockIpc('app', 'acpGetRateLimits', async (_path, agentId) => {
    if (agentId === 'grok-build') {
      return {
        title: 'Grok Build',
        planType: 'SuperGrok Heavy',
        windows: [{ label: 'Weekly limit', usedPercent: 48, resetsAt: Math.floor(Date.now() / 1000) + 2 * 86400 }],
        extraUsage: null,
        creditBalanceDollars: 12.34,
        account: 'kevin@x.ai',
        fetchedAt: Date.now(),
      }
    }
    if (agentId === 'antigravity') {
      return {
        title: 'Antigravity',
        planType: 'AI Ultra',
        windows: [
          { label: 'Gemini · 5 Hours', usedPercent: 28, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 },
          { label: 'Gemini · Weekly', usedPercent: 15, resetsAt: Math.floor(Date.now() / 1000) + 5 * 86400 },
        ],
        extraUsage: null,
        account: 'dev@gmail.com',
        fetchedAt: Date.now(),
      }
    }
    return null
  })
  mockIpc('app', 'antigravityAuth', async () => ({
    runtimeAvailable: true,
    defaultAccountId: 'cli',
    accounts: [
      { id: 'cli', authMethod: 'oauth-personal', signedIn: true, isDefault: true, isCliDefault: true, email: 'dev@gmail.com', hasApiKey: false },
      { id: '11111111-1111-4111-8111-111111111111', label: 'Work', authMethod: 'oauth-personal', signedIn: true, isDefault: false, isCliDefault: false, email: 'work@company.io', hasApiKey: false },
    ],
  }))
}

function seedSession(rateLimitInfo: RateLimitTipSeed): void {
  mockRateLimitIpc()
  const session = {
    ...createDefaultPerSessionState(),
    preferredProvider: 'claude' as const,
    sessionProvider: 'claude' as const,
    apiProviderId: null,
    status: 'idle' as const,
    rateLimitInfo,
  }
  const project = createDefaultProjectState()
  project._activeSessionId = SB_SESSION
  project._sessions = { [SB_SESSION]: session }
  useChatStore.setState({
    activeProject: SB_PROJECT,
    projectSessions: { [SB_PROJECT]: project },
    harnessResources: {
      ...useChatStore.getState().harnessResources,
      claude: {
        models: useChatStore.getState().harnessResources.claude?.models ?? [],
        account: { apiProvider: 'firstParty' },
        slashCommands: [],
        skills: [],
        commands: [],
        agents: [],
        outputStyles: [],
      } as never,
    },
  })
}

function fireTip(status: 'allowed_warning' | 'rejected'): RateLimitTipSeed {
  return {
    status,
    utilization: status === 'rejected' ? 1 : 0.82 + Math.random() * 0.05,
    resetsAt: Math.floor(Date.now() / 1000) + 3600 + Math.floor(Math.random() * 10_000),
  }
}

function SidebarPreview({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-sidebar">
      <div className="relative flex shrink-0">
        <SidebarFrame open width={SIDEBAR_WIDTH}>
          <div className="flex h-full w-full shrink-0 select-none flex-col bg-sidebar text-sidebar-foreground">
            <div className="h-11 shrink-0" />
            <div className="mx-2 mb-2 h-8 shrink-0 rounded-md border border-sidebar-border" />
            <div className="mx-2 mb-3 flex h-8 shrink-0 gap-1 rounded-md bg-sidebar-accent p-1">
              <div className="flex-1 rounded-sm bg-background/70" />
              <div className="flex-1 rounded-sm" />
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-1.5 px-2">
              <div className="h-7 rounded-md bg-sidebar-accent/80" />
              <div className="h-7 rounded-md bg-muted/40" />
              <div className="h-7 rounded-md bg-muted/40" />
            </div>
            <div className="flex items-center gap-1 px-3 py-2">
              <IconButton size="sm" tooltip="Settings">
                <Settings />
              </IconButton>
              <IconButton size="sm" tooltip="Remote">
                <Wifi />
              </IconButton>
              {children}
            </div>
          </div>
        </SidebarFrame>
      </div>
      <div className="relative z-20 m-[5px] ml-0 flex min-w-0 flex-1 overflow-hidden rounded-xl border border-border/50 bg-card">
        <div className="flex flex-1 flex-col gap-3 p-4">
          <div className="h-7 w-2/5 rounded-md bg-muted/60" />
          <div className="h-24 rounded-md bg-muted/30" />
          <div className="h-24 rounded-md bg-muted/30" />
        </div>
      </div>
    </div>
  )
}

function Playground({ initial = null }: { initial?: RateLimitTipSeed }) {
  const [rateLimitInfo, setRateLimitInfo] = useState<RateLimitTipSeed>(initial)
  const [mountKey, setMountKey] = useState(0)
  const [statusLine, setStatusLine] = useState('Idle — click a button to fire a tip')

  // Keep store in sync with local tip state. Remount UsageStatusIcon so auto-dismiss
  // local state resets on each fire (same rateLimitInfo identity can reappear).
  useEffect(() => {
    seedSession(rateLimitInfo)
  }, [rateLimitInfo, mountKey])

  // preview.tsx applyHarness() rewrites the active session when the harness toolbar
  // changes — re-assert our seed so buttons keep working.
  useEffect(() => {
    return useChatStore.subscribe((s, prev) => {
      const session = s.projectSessions[SB_PROJECT]?._sessions?.[SB_SESSION]
      const prevSession = prev.projectSessions[SB_PROJECT]?._sessions?.[SB_SESSION]
      if (!session) {
        seedSession(rateLimitInfo)
        return
      }
      // Harness toolbar rebuilt the session without our rateLimitInfo.
      if (session !== prevSession && session.rateLimitInfo !== rateLimitInfo) {
        seedSession(rateLimitInfo)
      }
    })
  }, [rateLimitInfo])

  const trigger = (status: 'allowed_warning' | 'rejected') => {
    const next = fireTip(status)
    setRateLimitInfo(next)
    setMountKey((k) => k + 1)
    setStatusLine(
      status === 'rejected'
        ? 'Fired rejected — tip + red gauge for 6s'
        : 'Fired warning — tip + amber gauge for 6s',
    )
  }

  const clear = () => {
    setRateLimitInfo(null)
    setMountKey((k) => k + 1)
    setStatusLine('Cleared rateLimitInfo')
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-sidebar text-foreground">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background px-3 py-2">
        <button
          type="button"
          className="rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted"
          onClick={() => trigger('allowed_warning')}
        >
          Fire warning tip
        </button>
        <button
          type="button"
          className="rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted"
          onClick={() => trigger('rejected')}
        >
          Fire rejected tip
        </button>
        <button
          type="button"
          className="rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted"
          onClick={clear}
        >
          Clear
        </button>
        <p className="ml-auto text-xs font-medium tabular-nums text-foreground">{statusLine}</p>
      </div>
      <SidebarPreview>
        <UsageStatusIcon key={mountKey} />
      </SidebarPreview>
    </div>
  )
}

const meta: Meta = {
  title: 'Sidebar/UsageStatusIcon',
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'Sidebar usage gauge with Claude rate-limit tip (6s auto-dismiss). Tip lives on the gauge, not in chat transcript.',
      },
    },
  },
}

export default meta
type Story = StoryObj

/** Idle gauge only — open popover to inspect windows. */
export const IdleGauge: Story = {
  name: 'Idle gauge',
  render: () => <Playground />,
}

/** Multi-account subscriptions hub (3 Claude + 3 OpenAI + Grok + Antigravity) to preview scrolling, edge fade, and collapsible groups. */
export const MultiAccountSubscriptionsHub: Story = {
  name: 'Multi-account subscriptions hub',
  render: () => <Playground />,
}

const NODE_SUBSCRIPTIONS: EnvironmentUsageReport = { accounts: [
  { harness: 'claude', account: 'personal@remote.test', apiProviderId: null, planType: 'Max', windows: [{ label: '5h', usedPercent: 62, resetsAt: null }] },
  { harness: 'claude', account: 'a-very-long-work-account-name@remote-company.example', apiProviderId: 'claude-account:/node/work', planType: 'Team', windows: [{ label: '5h', usedPercent: 12, resetsAt: null }] },
  { harness: 'codex', account: 'work@remote.test', apiProviderId: 'codex-account:work', planType: 'Pro', windows: [{ label: 'Weekly', usedPercent: 44, resetsAt: null }] },
  { harness: 'grok', account: 'grok@remote.test', planType: 'Heavy', windows: [{ label: 'Weekly', usedPercent: 22, resetsAt: null }] },
  { harness: 'cursor', account: 'cursor@remote.test', planType: 'Pro', windows: [], error: 'Expired login' },
  { harness: 'opencode', account: null, planType: 'Go', windows: [{ label: 'Monthly', usedPercent: 5, resetsAt: null }] },
] }

function RemoteSubscriptionsPreview({ state = 'loaded' }: { state?: 'loaded' | 'loading' | 'empty' | 'error' }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let attempts = 0
    mockIpc('environment', 'getUsage', async () => {
      if (state === 'loading') return new Promise<EnvironmentUsageReport>(() => {})
      if (state === 'error' && ++attempts === 1) throw new Error('Node offline')
      return state === 'empty' ? { accounts: [] } : NODE_SUBSCRIPTIONS
    })
    const key = 'remote:storybook-node:/workspace/app'
    const project = createDefaultProjectState()
    project._activeSessionId = SB_SESSION
    const provider = state === 'error' ? 'cursor' : 'claude'
    project._sessions = { [SB_SESSION]: {
      ...createDefaultPerSessionState(), preferredProvider: provider, sessionProvider: provider, status: 'idle',
    } }
    useChatStore.setState({ activeProject: key, projectSessions: { [key]: project } })
    setReady(true)
  }, [state])
  return <div className="flex h-screen overflow-hidden"><SidebarPreview>{ready && <UsageStatusIcon />}</SidebarPreview></div>
}

const openRemoteList: Story['play'] = async ({ canvasElement }) => {
  const canvas = within(canvasElement)
  await userEvent.click(await canvas.findByRole('button', { name: new RegExp(`${i18n.t('usageGauge.claudeTitle')}|Cursor`) }))
  const body = within(canvasElement.ownerDocument.body)
  await userEvent.click(await body.findByRole('button', { name: i18n.t('usageGauge.switchAccount') }))
}

export const RemoteSubscriptions: Story = { render: () => <RemoteSubscriptionsPreview />, play: openRemoteList }
export const RemoteSubscriptionsLoading: Story = { render: () => <RemoteSubscriptionsPreview state="loading" />, play: openRemoteList }
export const RemoteSubscriptionsEmpty: Story = { render: () => <RemoteSubscriptionsPreview state="empty" />, play: openRemoteList }
export const RemoteSubscriptionsRetry: Story = { render: () => <RemoteSubscriptionsPreview state="error" />, play: openRemoteList }

/** Approaching limit tip + amber highlight for 6s. */
export const ApproachingRateLimit: Story = {
  name: 'Approaching rate limit',
  render: () => (
    <Playground
      initial={{
        status: 'allowed_warning',
        utilization: 0.82,
        resetsAt: Math.floor(Date.now() / 1000) + 3600,
      }}
    />
  ),
}

/** Hard rate limit tip + red highlight for 6s. */
export const RateLimited: Story = {
  name: 'Rate limited',
  render: () => (
    <Playground
      initial={{
        status: 'rejected',
        utilization: 1,
        resetsAt: Math.floor(Date.now() / 1000) + 7200,
      }}
    />
  ),
}

/** Buttons to re-trigger after auto-dismiss. */
export const Interactive: Story = {
  name: 'Interactive playground',
  render: () => <Playground />,
}

function CodexAccountUsagePreview({ stale = false }: { stale?: boolean }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const fetchedAt = Date.now() - (stale ? 10 * 60_000 : 0)
    mockIpc('app', 'codexGetRateLimits', async (_path, _provider, force) => ({
      planType: 'plus',
      fetchedAt: force ? Date.now() : fetchedAt,
      ...(stale && !force ? { error: 'Network unavailable; showing the last reading.' } : {}),
      primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 },
      secondary: { usedPercent: 41, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 4 * 86400 },
    }))
    mockIpc('app', 'codexGetAccountStatus', async () => ({ signedIn: true, email: 'personal@example.com', planType: 'plus', authMode: 'chatgpt' }))
    mockIpc('app', 'codexGetAccountUsage', async () => null)
    const project = createDefaultProjectState()
    project._activeSessionId = SB_SESSION
    project._sessions = { [SB_SESSION]: {
      ...createDefaultPerSessionState(), preferredProvider: 'codex', sessionProvider: 'codex',
      apiProviderId: 'codex-account:11111111-1111-4111-8111-111111111111', status: 'idle',
    } }
    useChatStore.setState({ activeProject: SB_PROJECT, projectSessions: { [SB_PROJECT]: project } })
    setReady(true)
  }, [stale])
  return <div className="flex h-screen overflow-hidden"><SidebarPreview>{ready && <UsageStatusIcon />}</SidebarPreview></div>
}

/** Claude refresh rate limited upstream: the last reading stays, with the unavailable note. */
function ClaudeStaleUsagePreview() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    seedSession(null)
    const fetchedAt = Date.now() - 45 * 60_000
    mockIpc('app', 'claudeGetRateLimits', async () => ({
      planType: 'Max',
      windows: [{ label: '5h', usedPercent: 82, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 }],
      extraUsage: null,
      fetchedAt,
      error: 'Rate limited; showing the last reading.',
    }))
    setReady(true)
  }, [])
  return <div className="flex h-screen overflow-hidden"><SidebarPreview>{ready && <UsageStatusIcon />}</SidebarPreview></div>
}

export const ClaudeStaleUsage: Story = { render: () => <ClaudeStaleUsagePreview /> }
export const CodexAccountUsage: Story = { render: () => <CodexAccountUsagePreview /> }
export const CodexStaleUsage: Story = { render: () => <CodexAccountUsagePreview stale /> }

function GrokCreditsPreview() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    mockIpc('app', 'acpGetRateLimits', async () => ({
      title: 'Grok Build',
      planType: 'SuperGrok Heavy',
      windows: [{ label: 'Weekly limit', usedPercent: 64, resetsAt: Math.floor(Date.now() / 1000) + 2 * 86400 }],
      extraUsage: null,
      creditBalanceDollars: 12.34,
      account: 'dev@x.ai',
      fetchedAt: Date.now(),
    }))
    const project = createDefaultProjectState()
    project._activeSessionId = SB_SESSION
    project._sessions = { [SB_SESSION]: {
      ...createDefaultPerSessionState(), preferredProvider: 'acp-grok', sessionProvider: 'acp-grok',
      acpAgentId: 'grok-build', apiProviderId: null, status: 'idle',
    } }
    useChatStore.setState({ activeProject: SB_PROJECT, projectSessions: { [SB_PROJECT]: project } })
    setReady(true)
  }, [])
  return <div className="flex h-screen overflow-hidden"><SidebarPreview>{ready && <UsageStatusIcon />}</SidebarPreview></div>
}

/** Grok Build credits — the title is the Grok brand lockup, like Claude / Codex. */
export const GrokCredits: Story = { name: 'Grok credits', render: () => <GrokCreditsPreview /> }

function UntrackedProviderPreview() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    mockRateLimitIpc()
    const project = createDefaultProjectState()
    project._activeSessionId = SB_SESSION
    project._sessions = {
      [SB_SESSION]: {
        ...createDefaultPerSessionState(),
        preferredProvider: 'cursor',
        sessionProvider: 'cursor',
        apiProviderId: null,
        status: 'idle',
      },
    }
    useChatStore.setState({ activeProject: SB_PROJECT, projectSessions: { [SB_PROJECT]: project } })
    setReady(true)
  }, [])
  return <div className="flex h-screen overflow-hidden"><SidebarPreview>{ready && <UsageStatusIcon />}</SidebarPreview></div>
}

export const UntrackedProvider: Story = { name: 'Untracked provider (resident icon)', render: () => <UntrackedProviderPreview /> }

function AntigravityUsagePreview() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    mockRateLimitIpc()
    mockIpc('app', 'acpGetRateLimits', async (_path, agentId, _force, apiProviderId) => {
      if (agentId !== 'antigravity') return null
      const isWork = apiProviderId === 'antigravity-account:11111111-1111-4111-8111-111111111111'
      return {
        title: 'Antigravity',
        planType: null,
        account: isWork ? 'work@company.io' : 'dev@gmail.com',
        email: isWork ? 'work@company.io' : 'dev@gmail.com',
        windows: [
          { id: 'gemini-5h', label: 'Gemini · 5 Hours', usedPercent: isWork ? 42 : 12, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 },
          { id: 'gemini-weekly', label: 'Gemini · Weekly', usedPercent: isWork ? 25 : 2, resetsAt: Math.floor(Date.now() / 1000) + 5 * 86400 },
          { id: '3p-5h', label: 'Claude & GPT · 5 Hours', usedPercent: 0, resetsAt: null },
          { id: '3p-weekly', label: 'Claude & GPT · Weekly', usedPercent: 0, resetsAt: null },
        ],
        extraUsage: null,
        fetchedAt: Date.now(),
      }
    })
    const project = createDefaultProjectState()
    project._activeSessionId = SB_SESSION
    project._sessions = {
      [SB_SESSION]: {
        ...createDefaultPerSessionState(),
        preferredProvider: 'acp-antigravity',
        sessionProvider: 'acp-antigravity',
        acpAgentId: 'antigravity',
        apiProviderId: 'antigravity-account:11111111-1111-4111-8111-111111111111',
        status: 'idle',
      },
    }
    useChatStore.setState({ activeProject: SB_PROJECT, projectSessions: { [SB_PROJECT]: project } })
    setReady(true)
  }, [])
  return <div className="flex h-screen overflow-hidden"><SidebarPreview>{ready && <UsageStatusIcon />}</SidebarPreview></div>
}

export const AntigravityMultiAccount: Story = {
  name: 'Antigravity multi-account usage',
  render: () => <AntigravityUsagePreview />,
}
