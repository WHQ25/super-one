import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { SiteInfoMenu } from './BrowserSiteInfo'
import type { LoopbackTargetOption } from '../../lib/browser/browser-loopback-target'

const NODES: LoopbackTargetOption[] = [
  { connectionId: 'node-a', label: 'gcp-dev', connected: true },
  { connectionId: 'node-b', label: 'Studio Mac', connected: false },
]

function SiteInfoScene({
  url = 'http://localhost:3000/dashboard',
  initial,
  options,
  insecureReason = null,
  narrow = false,
  defaultOpen = false,
}: {
  url?: string
  /** `undefined` for a page without a localhost target. */
  initial?: string | null
  options: LoopbackTargetOption[]
  insecureReason?: string | null
  narrow?: boolean
  defaultOpen?: boolean
}) {
  const [current, setCurrent] = useState(initial ?? null)
  const loopback = initial === undefined ? null : { current, options, onSelect: setCurrent }
  return (
    <div className="flex min-h-[360px] items-start justify-start bg-background p-6">
      <div className={`flex h-9 items-center rounded-md border border-border px-2 ${narrow ? 'w-64' : 'w-[460px]'}`}>
        <div className="relative flex h-7 min-w-0 flex-1 items-center rounded-md bg-muted/60">
          <div className="absolute left-1 top-1/2 flex -translate-y-1/2 items-center">
            <SiteInfoMenu insecureReason={insecureReason} loopback={loopback} defaultOpen={defaultOpen} />
          </div>
          <div className="w-full truncate px-7 text-center text-xs text-muted-foreground">{url}</div>
        </div>
      </div>
    </div>
  )
}

const meta: Meta<typeof SiteInfoScene> = {
  title: 'Browser/BrowserSiteInfo',
  component: SiteInfoScene,
}

export default meta
type Story = StoryObj<typeof SiteInfoScene>

/** A loopback page on this desktop, with nodes to move it to. */
export const ThisComputer: Story = { args: { initial: null, options: NODES } }

/** The tab's localhost is a connected node. */
export const RemoteNode: Story = { args: { initial: 'node-a', options: NODES } }

/** The hover/click card expanded from the icon. */
export const Expanded: Story = { args: { initial: 'node-a', options: NODES, defaultOpen: true } }

/** The target node is offline: pages fail until it reconnects; the icon is dimmed. */
export const OfflineNode: Story = { args: { initial: 'node-b', options: NODES } }

/** The target is no longer offered (node removed, or its tunnel switched off). */
export const UnavailableTarget: Story = { args: { initial: 'node-gone', options: NODES } }

/** A certificate warning on a page without a localhost target: the card holds only the warning. */
export const InsecureOnly: Story = {
  args: { url: 'https://expired.example.com/', options: [], insecureReason: 'net::ERR_CERT_DATE_INVALID', defaultOpen: true },
}

/** Both at once: the warning takes the icon, and the card shows the warning above the localhost target. */
export const InsecureOnNode: Story = {
  args: {
    url: 'https://localhost:5898/',
    initial: 'node-a',
    options: NODES,
    insecureReason: 'net::ERR_CERT_AUTHORITY_INVALID',
    defaultOpen: true,
  },
}

/** A long machine name and certificate error in a narrow address bar wrap or truncate inside the card. */
export const LongContentNarrow: Story = {
  args: {
    url: 'https://localhost:5898/',
    initial: 'node-long',
    options: [{ connectionId: 'node-long', label: 'build-farm-eu-west-4-ephemeral-runner-27', connected: true }],
    insecureReason: 'net::ERR_CERT_COMMON_NAME_INVALID_WITH_A_VERY_LONG_DIAGNOSTIC_SUFFIX',
    narrow: true,
    defaultOpen: true,
  },
}
