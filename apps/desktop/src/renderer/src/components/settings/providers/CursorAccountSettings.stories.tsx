import { useLayoutEffect, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { useChatStore } from '@/stores/chat'
import { MountAfterSeed } from '@/components/chat/__fixtures__/mount-after-seed'
import { CursorAccountSettings } from './CursorAccountSettings'

type Scenario = {
  configured?: boolean
  offline?: boolean
  width?: number
}

function Frame({ scenario, children }: { scenario: Scenario; children: ReactNode }) {
  useLayoutEffect(() => {
    mockIpc('app', 'getCursorAuthStatus', async () => {
      if (scenario.offline) throw new Error('Could not load account status.')
      return {
        configured: Boolean(scenario.configured),
        apiKeyName: scenario.configured ? 'superone-desktop' : null,
        userEmail: scenario.configured ? 'dev@example.com' : null,
      }
    })
    mockIpc('app', 'setCursorApiKey', async () => ({ ok: true }))
    mockIpc('app', 'cursorSdkLogin', async () => ({ email: 'dev@example.com' }))
    mockIpc('app', 'cursorSdkLogout', async () => undefined)
    mockIpc('app', 'cursorGetUsage', async () => ({
      usage: { inputTokens: 18200, outputTokens: 4100, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 22300 },
      cost: { rawCostCents: 3.2, chargedCents: 3.2 },
      runs: [{ runId: 'run-1' }, { runId: 'run-2' }],
    }))
    useChatStore.setState({ initializeHarness: async () => {} } as never)
  }, [scenario.configured, scenario.offline])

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
      <CursorAccountSettings />
    </Frame>
  )
}

const meta = {
  title: 'Settings/CursorAccountSettings',
  component: Preview,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Preview>

export default meta
type Story = StoryObj<typeof meta>

export const MissingKey: Story = { args: { configured: false } }
export const Configured: Story = { args: { configured: true } }
export const Offline: Story = { args: { offline: true } }
export const Narrow: Story = { args: { configured: true, width: 420 } }
