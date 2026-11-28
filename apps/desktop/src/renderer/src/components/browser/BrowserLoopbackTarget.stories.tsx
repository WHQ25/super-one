import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { LoopbackTargetMenu } from './BrowserLoopbackTarget'
import type { LoopbackTargetOption } from './browser-loopback-target'

const NODES: LoopbackTargetOption[] = [
  { connectionId: 'node-a', label: 'gcp-dev', connected: true },
  { connectionId: 'node-b', label: 'Studio Mac', connected: false },
]

function TargetScene({
  initial,
  options,
  narrow = false,
  defaultOpen = false,
}: {
  initial: string | null
  options: LoopbackTargetOption[]
  narrow?: boolean
  defaultOpen?: boolean
}) {
  const [current, setCurrent] = useState(initial)
  return (
    <div className="flex min-h-[320px] items-start justify-start bg-background p-6">
      <div
        className={`flex h-9 items-center rounded-md border border-border px-2 ${narrow ? 'w-64' : 'w-[460px]'}`}
      >
        <div className="relative flex h-7 min-w-0 flex-1 items-center rounded-md bg-muted/60">
          <div className="absolute left-1 top-1/2 flex -translate-y-1/2 items-center">
            <LoopbackTargetMenu current={current} options={options} onSelect={setCurrent} defaultOpen={defaultOpen} />
          </div>
          <div className="w-full truncate px-7 text-center text-xs text-muted-foreground">
            http://localhost:3000/dashboard
          </div>
        </div>
      </div>
    </div>
  )
}

const meta: Meta<typeof TargetScene> = {
  title: 'Browser/BrowserLoopbackTarget',
  component: TargetScene,
}

export default meta
type Story = StoryObj<typeof TargetScene>

/** A loopback page on this desktop, with nodes to move it to. */
export const ThisComputer: Story = { args: { initial: null, options: NODES } }

/** The hover/click details card expanded from the address-bar device icon. */
export const Expanded: Story = { args: { initial: 'node-a', options: NODES, defaultOpen: true } }

/** The tab's localhost is a connected node. */
export const RemoteNode: Story = { args: { initial: 'node-a', options: NODES } }

/** The target node is offline: pages fail until it reconnects; the icon is dimmed. */
export const OfflineNode: Story = { args: { initial: 'node-b', options: NODES } }

/** The target is no longer offered (node removed, or its tunnel switched off). */
export const UnavailableTarget: Story = { args: { initial: 'node-gone', options: NODES } }

/** A long machine name in a narrow address bar truncates inside the hover card. */
export const LongNameNarrow: Story = {
  args: {
    initial: 'node-long',
    options: [{ connectionId: 'node-long', label: 'build-farm-eu-west-4-ephemeral-runner-27', connected: true }],
    narrow: true,
    defaultOpen: true,
  },
}
