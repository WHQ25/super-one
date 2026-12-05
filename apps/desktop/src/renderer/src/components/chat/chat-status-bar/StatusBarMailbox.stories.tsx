import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect } from 'react'
import { expect, screen, userEvent, waitFor, within } from 'storybook/test'
import type { CollaborationMailboxMessage } from '@superone/shared/collaboration-mailbox'
import { StatusBarMailbox } from './StatusBarMailbox'
import { MountAfterSeed } from '../__fixtures__/mount-after-seed'

const REMOTE_PROJECT = 'remote:storybook-node:/work/app'

const REVIEW: CollaborationMailboxMessage = {
  id: 'local-1', fromSessionId: 'reviewer', fromTitle: 'Reviewer',
  content: 'The API shape looks right. Please add a test for the empty case.', createdAt: '2026-12-01T09:30:00Z',
}
const NODE_TASK: CollaborationMailboxMessage = {
  id: 'node-1', fromSessionId: 'initiator', fromTitle: 'Initiator on the node',
  content: 'Please review the **mailbox RPC** and report back.', createdAt: '2026-12-01T09:00:00Z',
}
const LONG: CollaborationMailboxMessage = {
  id: 'node-long', fromSessionId: 'a-session-with-a-very-long-generated-title', fromTitle: 'Release coordinator for the Windows and Linux packaging pipeline',
  content: Array.from({ length: 12 }, (_, index) => `${index + 1}. Compare the failing job with the last green run and re-dispatch only the platform that failed.`).join('\n'),
  createdAt: '2026-12-01T08:00:00Z',
}

let emitChange: ((sessionId: string | null) => void) | null = null

interface PreviewProps {
  local?: CollaborationMailboxMessage[]
  node?: CollaborationMailboxMessage[]
  /** The node cannot answer; local mail still shows. */
  nodeFails?: boolean
  /** What both hosts hold after the first change notice. */
  after?: { local: CollaborationMailboxMessage[]; node: CollaborationMailboxMessage[] }
  width?: number
}

const NONE: CollaborationMailboxMessage[] = []

function Preview({ local = NONE, node = NONE, nodeFails = false, after, width = 560 }: PreviewProps) {
  // Installed once per story: a re-run would swap the mocks under a mounted indicator.
  useEffect(() => {
    const app = window.app, environment = window.environment
    let current = { local, node }
    window.app = { ...app, collaborationMailbox: {
      list: async () => current.local,
      onChanged: (callback: (sessionId: string | null) => void) => {
        emitChange = (sessionId) => { if (after) current = after; callback(sessionId) }
        return () => { emitChange = null }
      },
    } } as typeof app
    window.environment = { ...environment, listItems: async () => [], onStatusEvent: () => () => {}, callSession: async () => {
      if (nodeFails) throw new Error('Node unreachable')
      return current.node
    } } as typeof environment
    return () => { window.app = app; window.environment = environment }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- installed once per story: re-running on a prop change would swap the mocks under the mounted indicator
  }, [])
  return <MountAfterSeed><div style={{ width }} className="flex h-96 items-end text-xs text-muted-foreground"><StatusBarMailbox sessionId="session" projectPath={REMOTE_PROJECT} /></div></MountAfterSeed>
}

const meta = {
  title: 'Chat/ChatStatusBar/Mailbox',
  component: StatusBarMailbox,
  args: { sessionId: 'session', projectPath: REMOTE_PROJECT },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof StatusBarMailbox>
export default meta
type Story = StoryObj<typeof meta>

const openPopover = (count: number): Story['play'] => async ({ canvasElement }) => {
  await userEvent.click(await within(canvasElement).findByRole('button', { name: new RegExp(`\\(${count}\\)`) }))
  await expect(await screen.findByRole('dialog')).toBeVisible()
}

/** No unread mail on either host: the indicator renders nothing. */
export const Empty: Story = { render: () => <Preview /> }

/** A desktop-held channel only. */
export const LocalOpen: Story = { render: () => <Preview local={[REVIEW]} />, play: openPopover(1) }

/** A node session: its node's mail and this desktop's, oldest first. */
export const RemoteMergedOpen: Story = { render: () => <Preview local={[REVIEW]} node={[NODE_TASK]} />, play: openPopover(2) }

/** The node cannot answer; the desktop's mail still shows. */
export const NodeUnreachable: Story = { render: () => <Preview local={[REVIEW]} nodeFails />, play: openPopover(1) }

export const LongContentNarrow: Story = { render: () => <Preview node={[LONG, NODE_TASK]} width={320} />, play: openPopover(2) }

/** A message arrives on the node and the indicator appears without reopening the session. */
export const LiveArrival: Story = {
  render: () => <Preview after={{ local: [], node: [NODE_TASK] }} />,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(emitChange).not.toBeNull())
    await expect(within(canvasElement).queryByRole('button')).toBeNull()
    emitChange?.('session')
    await expect(await within(canvasElement).findByRole('button', { name: /\(1\)/ })).toBeVisible()
  },
}
