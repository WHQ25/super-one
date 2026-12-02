import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { CodexAccountsPanel, type CodexAccountsPanelProps } from './CodexAccountsPanel'
import type { CodexAccount } from '@superone/shared/codex-accounts'
import { withWidth } from '@/components/story-helpers'

const accounts: CodexAccount[] = [
  { id: '11111111-1111-4111-8111-111111111111', signedIn: true, isDefault: true, email: 'personal@example.com', planType: 'plus', authMode: 'chatgpt', requiresOpenaiAuth: true },
  { id: '22222222-2222-4222-8222-222222222222', signedIn: true, isDefault: false, email: 'work@example.com', planType: 'pro', authMode: 'chatgpt', requiresOpenaiAuth: true },
]
const noop = () => {}
const meta = {
  title: 'Settings/CodexAccountsPanel', component: CodexAccountsPanel,
  parameters: { layout: 'padded' },
  decorators: [(Story) => <div className="max-w-2xl"><Story /></div>],
  args: { accounts, meters: {
    [accounts[0]!.id]: { limits: { primary: { usedPercent: 23, windowDurationMins: 300, resetsAt: null }, secondary: { usedPercent: 48, windowDurationMins: 10080, resetsAt: null }, planType: 'plus', resetCredits: null }, usage: { lifetimeTokens: 12500000, peakDailyTokens: 850000, currentStreakDays: 12, longestStreakDays: null, longestRunningTurnSec: null } },
    [accounts[1]!.id]: { limits: { primary: { usedPercent: 94, windowDurationMins: 300, resetsAt: null }, secondary: { usedPercent: 72, windowDurationMins: 10080, resetsAt: null }, planType: 'pro', resetCredits: null } },
  }, onRefresh: noop, onRefreshUsage: noop, onRemove: noop, onSignIn: noop, onSignOut: noop, onSetDefault: noop, onCancel: noop, onOpenLogin: noop, onCopyCode: noop },
} satisfies Meta<typeof CodexAccountsPanel>
export default meta
type Story = StoryObj<typeof meta>
export const Default: Story = {}
export const Empty: Story = { args: { accounts: [] } }
export const Loading: Story = { args: { accounts: [], loading: true } }
export const Submitting: Story = { args: { busy: true } }
export const Disabled: Story = { args: { disabled: true } }
export const ErrorRetry: Story = { args: { error: 'Could not connect to Codex. Refresh to try again.' } }
export const SignedOut: Story = { args: { accounts: [{ ...accounts[0]!, signedIn: false, isDefault: false }] } }
export const BrowserLogin: Story = { args: { pending: { accountId: 'new', type: 'chatgpt', loginId: 'test', authUrl: 'https://example.com' } } }
export const DeviceCode: Story = { args: { pending: { accountId: 'new', type: 'chatgptDeviceCode', loginId: 'test', verificationUrl: 'https://example.com', userCode: 'ABCD-EFGH' } } }
export const Narrow: Story = {
  args: { accounts: [{ ...accounts[0]!, email: 'a-very-long-personal-account-address@example-company.com' }, accounts[1]!] },
  decorators: [withWidth(320)],
}
function InteractivePanel(props: CodexAccountsPanelProps) {
  const [rows, setRows] = useState(props.accounts)
  return <CodexAccountsPanel {...props} accounts={rows}
    onSetDefault={(id) => setRows((rows) => rows.map((a) => ({ ...a, isDefault: a.id === id })))}
    onSignOut={(id) => setRows((rows) => rows.map((a) => a.id === id ? { ...a, signedIn: false, isDefault: false } : a))}
    onRemove={(id) => setRows((rows) => rows.filter((a) => a.id !== id))}
    onSignIn={(id) => setRows((rows) => id ? rows.map((a) => a.id === id ? { ...a, signedIn: true } : a) : [...rows, { ...accounts[0]!, id: `account-${rows.length}`, isDefault: rows.length === 0, email: `new-${rows.length}@example.com` }])}
  />
}
export const ChangeDefault: Story = { render: (args) => <InteractivePanel {...args} /> }
export const RemoveSignedOut: Story = { args: { accounts: [{ ...accounts[0]!, signedIn: false, isDefault: false }, accounts[1]!] }, render: (args) => <InteractivePanel {...args} /> }

export const UsageLoading: Story = { args: { meters: { [accounts[0]!.id]: { loading: true }, [accounts[1]!.id]: { loading: true } } } }
export const UsageUnavailable: Story = { args: { meters: { [accounts[0]!.id]: { error: true } } } }
export const TokenStatisticsOnly: Story = { args: { meters: { [accounts[0]!.id]: { usage: { lifetimeTokens: 12500000, peakDailyTokens: null, currentStreakDays: null, longestStreakDays: null, longestRunningTurnSec: null } } } } }
export const RefreshingUsage: Story = { args: { meters: { ...meta.args.meters, [accounts[0]!.id]: { ...meta.args.meters[accounts[0]!.id], loading: true } } } }
export const StaleUsage: Story = { args: { meters: { [accounts[0]!.id]: { ...meta.args.meters[accounts[0]!.id], error: true } } } }
export const AccountUnavailable: Story = { args: { accounts: [{ ...accounts[0]!, unavailable: true }, accounts[1]!] }, render: (args) => <InteractivePanel {...args} /> }
