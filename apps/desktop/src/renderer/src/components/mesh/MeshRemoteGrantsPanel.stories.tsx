import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import type { MeshRemoteGrants } from '@superone/shared/mesh/devices-view'
import { MeshRemoteGrantsPanel } from './MeshRemoteGrantsPanel'

const SELF_KEY = 'aa'.repeat(32)
const NODE_KEY = 'bb'.repeat(32)

function row(capability: string, scope: Record<string, unknown> | null = null) {
  return { member: 'Hangqi MacBook Pro', memberFingerprint: SELF_KEY, capability, scope: scope ? JSON.stringify(scope) : null, writtenBy: 'gpu-node' }
}

const AGENT_ONLY: MeshRemoteGrants = { grants: [row('agent', { harness: ['codex'] })], disabledCapabilities: [] }
const EVERYTHING: MeshRemoteGrants = { grants: [row('*')], disabledCapabilities: ['computer'] }
const NOTHING: MeshRemoteGrants = { grants: [], disabledCapabilities: [] }

/** A member that keeps its grants in memory, as the node would. */
function memberStore(initial: MeshRemoteGrants) {
  let current = initial
  return {
    load: async () => current,
    save: async (_key: string, grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>) => {
      current = { ...current, grants: grants.map((grant) => row(grant.capability, grant.scope ?? null)) }
      return current
    },
  }
}

const meta: Meta<typeof MeshRemoteGrantsPanel> = {
  title: 'Settings/MeshRemoteGrantsPanel',
  component: MeshRemoteGrantsPanel,
  args: {
    memberName: 'gpu-node',
    memberFingerprint: NODE_KEY,
    harnessIds: ['claude', 'codex'],
    busy: false,
    ...memberStore(AGENT_ONLY),
  },
  decorators: [
    (Story) => (
      <div className="w-[380px] bg-background p-4 text-foreground">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof MeshRemoteGrantsPanel>

/** The node lets this desktop run Codex sessions only. */
export const AgentNarrowedToCodex: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('switch', { name: 'Full Control' })).not.toBeChecked()
  },
}

export const NothingGranted: Story = { args: memberStore(NOTHING) }

/** Everything, with Computer switched off on the node for every member. */
export const EverythingWithNodeLimit: Story = { args: memberStore(EVERYTHING) }

export const Loading: Story = { args: { load: () => new Promise<MeshRemoteGrants>(() => {}) } }

/** Not connected: the read fails, and Retry reads again. */
export const ErrorThenRetry: Story = {
  args: (() => {
    let attempts = 0
    return {
      load: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('This device is not connected to that member')
        return AGENT_ONLY
      },
    }
  })(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByRole('switch', { name: 'Full Control' })).toBeInTheDocument()
  },
}

/** Full Control on saves `*` on the node. */
export const GrantFullControl: Story = {
  args: memberStore(NOTHING),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('switch', { name: 'Full Control' }))
    await expect(await canvas.findByRole('switch', { name: 'Full Control' })).toBeChecked()
  },
}

/** This desktop is a mesh admin, so Access shows as implied by its role. */
export const AdminRole: Story = { args: { adminRole: true } }

export const Busy: Story = { args: { busy: true } }

export const LongMemberName: Story = {
  args: { memberName: 'build-farm-node-eu-west-3-with-a-very-long-hostname.internal.example.com' },
  decorators: [
    (Story) => (
      <div className="w-[300px] bg-background p-3 text-foreground">
        <Story />
      </div>
    ),
  ],
}
