import { expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import type { RemoteUsage } from '@superone/shared/agent-types'
import { renderWithTheme } from '../test-render'
import { UsagePanel, usageBrandKey } from './usage-panel'

const now = Date.now()

const claude: RemoteUsage = {
  kind: 'claude', title: 'Claude', account: 'a@x.io', planType: 'Max 5x', fetchedAt: now - 3 * 60_000,
  extraUsage: { usedDollars: 1.5, limitDollars: 20 },
  windows: [{ label: '5h', usedPercent: 63, resetsAt: Math.round(now / 1000) + 2 * 3600 + 15 * 60 }, { label: 'Weekly', usedPercent: 12, resetsAt: null }],
}

const codex: RemoteUsage = {
  kind: 'codex', title: 'Codex', account: 'c@x.io', planType: 'plus', extraUsage: null, fetchedAt: now,
  windows: [{ label: '5h', usedPercent: 30, resetsAt: null }],
  resetCredits: 1,
  resetCreditList: [{ id: 'rc-1', status: 'available', title: 'Bonus reset', description: null, expiresAt: null }],
  codexAccount: { lifetimeTokens: 1_250_000, peakDailyTokens: 90_000, longestRunningTurnSec: null, currentStreakDays: 4, longestStreakDays: 9 },
}

test('the Claude meter lists every window with its remaining share and reset countdown', async () => {
  await renderWithTheme(<UsagePanel usage={claude} />)
  expect(screen.getByText('5h')).toBeTruthy()
  expect(screen.getByText('37% left')).toBeTruthy()
  expect(screen.getByText('Resets in 2h 15m ·')).toBeTruthy()
  expect(screen.getByText('88% left')).toBeTruthy()
  expect(screen.getByText('Max 5x')).toBeTruthy()
  expect(screen.getByText('a@x.io')).toBeTruthy()
  expect(screen.getByText('$1.50 / $20.00')).toBeTruthy()
  expect(screen.getByText('Updated 3m ago')).toBeTruthy()
})

test('the Codex meter carries its account stats and a redeemable reset credit', async () => {
  const consume = jest.fn(async (_creditId: string | null) => 'reset' as const)
  await renderWithTheme(<UsagePanel usage={codex} onConsumeResetCredit={consume} />)
  expect(screen.getByText('Bonus reset')).toBeTruthy()
  expect(screen.getByText('1.3m')).toBeTruthy()
  expect(screen.getByText('4d')).toBeTruthy()

  await act(async () => { fireEvent.press(screen.getByText('Reset Now')) })
  expect(consume).toHaveBeenCalledWith('rc-1')
  await waitFor(() => expect(screen.getByText('Usage reset')).toBeTruthy())
})

test('the Grok meter wears the Grok brand lockup instead of the globe fallback', async () => {
  const grok: RemoteUsage = {
    kind: 'acp', title: 'Grok Build', account: 'dev@x.ai', planType: 'SuperGrok', extraUsage: null, fetchedAt: now,
    windows: [{ label: 'Weekly limit', usedPercent: 40, resetsAt: null }],
  }
  await renderWithTheme(<UsagePanel usage={grok} />)
  // The lockup renders the name as artwork and exposes it through the accessibility label.
  expect(screen.getByLabelText('Grok Build')).toBeTruthy()
  expect(screen.queryByText('Grok Build')).toBeNull()
  expect(screen.getByText('SuperGrok')).toBeTruthy()
  expect(screen.getByText('dev@x.ai')).toBeTruthy()
})

test('the Antigravity meter wears the Antigravity brand lockup and groups model-family windows', async () => {
  const antigravity: RemoteUsage = {
    kind: 'acp', title: 'Antigravity', account: 'dev@google.com', planType: 'AI Ultra', extraUsage: null, fetchedAt: now,
    windows: [
      { label: 'Gemini · 5 Hours', usedPercent: 0, resetsAt: Math.round(now / 1000) + 5 * 3600 },
      { label: 'Gemini · Weekly', usedPercent: 72, resetsAt: Math.round(now / 1000) + 5 * 86_400 + 2 * 3600 },
      { label: 'Claude & GPT · 5 Hours', usedPercent: 0, resetsAt: Math.round(now / 1000) + 5 * 3600 },
      { label: 'Claude & GPT · Weekly', usedPercent: 0, resetsAt: Math.round(now / 1000) + 7 * 86_400 },
    ],
  }
  await renderWithTheme(<UsagePanel usage={antigravity} />)
  expect(screen.getByLabelText('Antigravity')).toBeTruthy()
  expect(screen.getByText('AI Ultra')).toBeTruthy()
  expect(screen.getByText('Gemini')).toBeTruthy()
  expect(screen.getByText('Claude & GPT')).toBeTruthy()
  expect(screen.getAllByText('5 Hours')).toHaveLength(2)
  expect(screen.getAllByText('Weekly')).toHaveLength(2)
  expect(screen.queryByText('Gemini · 5 Hours')).toBeNull()
  expect(screen.queryByText('Claude & GPT · Weekly')).toBeNull()
})

test('a live rejection is spelled out above the windows, and stands alone without a reading', async () => {
  await renderWithTheme(<UsagePanel usage={null} rateLimit={{ status: 'rejected', resetsAt: Math.round(now / 1000) + 600 }} />)
  expect(screen.getByText('Rate limited · Resets in 10m')).toBeTruthy()
})

test('a live warning next to a reading is just the label; the windows carry the numbers', async () => {
  await renderWithTheme(<UsagePanel usage={claude} rateLimit={{ status: 'allowed_warning', utilization: 0.77, resetsAt: Math.round(now / 1000) + 600 }} />)
  expect(screen.getByText('Approaching limit')).toBeTruthy()
  expect(screen.queryByText(/77%/)).toBeNull()
})

test('an expired live warning is not shown', async () => {
  await renderWithTheme(<UsagePanel usage={claude} rateLimit={{ status: 'allowed_warning', resetsAt: Math.round(now / 1000) - 5 }} />)
  expect(screen.queryByText(/Approaching limit/)).toBeNull()
})


test('safe forecasts suppress eligible warnings without showing reassurance copy', async () => {
  const sampledAt = Date.now()
  const reset = sampledAt / 1000 + 1800
  const usage: RemoteUsage = { ...claude, windows: [{ id: 'seven_day', label: 'Weekly', usedPercent: 80, resetsAt: reset,
    forecast: { sampledAt, status: 'ready', ratePerHour: 5, exhaustsAt: sampledAt + 4 * 3600_000, confirmed: true } },
    { label: '5h', usedPercent: 20, resetsAt: reset,
      forecast: { sampledAt, status: 'ready', basis: 'cycle-average', ratePerHour: 5, exhaustsAt: sampledAt + 4 * 3600_000, confirmed: false } }] }
  await renderWithTheme(<UsagePanel usage={usage} rateLimit={{ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.8, resetsAt: reset }} />)
  expect(screen.queryByText('Approaching limit')).toBeNull()
  expect(screen.queryByText('At the recent pace, usage should last until reset')).toBeNull()
  expect(screen.queryByText('At the average pace this cycle, usage should last until reset')).toBeNull()
  expect(screen.getByText('80% left')).toBeTruthy()
})

test('the mobile panel shows the same runway and preserves actual rejection', async () => {
  const sampledAt = Date.now()
  const usage: RemoteUsage = { ...claude, windows: [{ id: 'seven_day', label: 'Weekly', usedPercent: 80, resetsAt: sampledAt / 1000 + 86400,
    forecast: { sampledAt, status: 'ready', ratePerHour: 10, exhaustsAt: sampledAt + 2 * 3600_000, confirmed: true } }] }
  await renderWithTheme(<UsagePanel usage={usage} rateLimit={{ status: 'rejected', resetsAt: sampledAt / 1000 + 86400 }} />)
  expect(screen.getByText('Runs out in about 2h')).toBeTruthy()
  expect(screen.getByText('Rate limited')).toBeTruthy()
})

test('brands the login meters a host serves for each harness', () => {
  const meter = (kind: RemoteUsage['kind'], title: string): RemoteUsage => ({ kind, title, account: null, planType: null, windows: [], extraUsage: null })
  expect(usageBrandKey(meter('acp', 'Antigravity'))).toBe('antigravity')
  expect(usageBrandKey(meter('provider', 'Cursor'))).toBe('cursor')
  expect(usageBrandKey(meter('provider', 'OpenCode Go'))).toBeNull()
})
