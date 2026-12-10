import { useLayoutEffect } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { setSessionDeletePhase, setSessionSettlePending } from '@/lib/session-action-pending'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import type { PinnedSessionEntry } from '@superone/shared/agent-types'
import type { SessionHoverModel } from '@/lib/multi-host/session-hover'
import { PinnedSessionRow } from './PinnedSessionRow'
import { destructiveColor } from './session-delete-story-utils'

const session: PinnedSessionEntry = {
  sessionId: 'pin-1',
  title: 'Review the sidebar',
  lastActiveAt: '2026-10-09T00:00:00.000Z',
  messageCount: 2,
  provider: 'claude',
  folderPath: 'remote:office:/srv/app',
  folderName: 'app',
}

const hover: SessionHoverModel = {
  sessionId: 's1',
  title: 'Review the sidebar',
  projectName: 'app',
  environmentLabel: 'This Mac',
  kind: 'local',
  connection: 'connected',
  worktreeName: null,
  lastActiveAt: '2026-10-09T00:00:00.000Z',
  tags: ['review'],
}

const callbacks = {
  onSwitchSession: () => {},
  onPinSession: () => {},
  onSettleSession: () => {},
  onRenameSession: () => {},
  onDeleteSession: () => {},
}

const meta = {
  title: 'Sidebar/PinnedSessionRow',
  component: PinnedSessionRow,
  args: {
    session,
    isActive: false,
    status: 'idle',
    isUnseen: false,
    hover,
    ...callbacks,
  },
} satisfies Meta<typeof PinnedSessionRow>

export default meta
type Story = StoryObj<typeof meta>

export const Online: Story = {
  render: (args) => (
    <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
      <PinnedSessionRow {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvasElement.querySelector('.animated-title-wrap')).toHaveClass('text-sm')
    await expect(canvas.queryByText('app')).toBeNull()
    await expect(canvasElement.querySelector('[data-slot="hover-card-trigger"]')).toBeTruthy()
    const icon = canvasElement.querySelector('.session-icon-ground')
    await expect(icon?.getBoundingClientRect().width ?? 0).toBeGreaterThan(14)
    await userEvent.hover(canvas.getByText('Review the sidebar'))
    await expect(await within(document.body).findByText('review')).toBeInTheDocument()
  },
}

function PinnedRowStage({ isActive = false }: { isActive?: boolean }) {
  return (
    <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
      <PinnedSessionRow
        session={session}
        isActive={isActive}
        status="idle"
        isUnseen={false}
        hover={hover}
        {...callbacks}
      />
    </div>
  )
}

function SettlingPreview() {
  useLayoutEffect(() => {
    setSessionSettlePending(session.folderPath, session.sessionId, true)
    return () => setSessionSettlePending(session.folderPath, session.sessionId, false)
  }, [])
  return <PinnedRowStage />
}

function DeletingPreview({ isActive = false }: { isActive?: boolean }) {
  useLayoutEffect(() => {
    setSessionDeletePhase(session.folderPath, session.sessionId, 'deleting')
    return () => setSessionDeletePhase(session.folderPath, session.sessionId, null)
  }, [])
  return <PinnedRowStage isActive={isActive} />
}

export const Settling: Story = {
  name: 'Settle shows a spinner',
  render: () => <SettlingPreview />,
  play: async ({ canvasElement }) => {
    const spinner = await within(canvasElement).findByLabelText('Settling…')
    await expect(spinner).toHaveClass('animate-spin')
    await expect(canvasElement.querySelector('.session-icon-ground')).toBeNull()
  },
}

export const Deleting: Story = {
  name: 'Delete shows a breathing trash',
  render: () => <DeletingPreview />,
  play: async ({ canvasElement }) => {
    const glyph = await within(canvasElement).findByLabelText('Deleting…')
    await expect(glyph).toHaveClass('animate-session-deleting', 'text-destructive', 'size-3.5')
    await expect(canvasElement.querySelector('.session-icon-ground')).toBeNull()
    await expect(canvasElement.querySelector('[data-delete-phase="deleting"]')).toHaveAttribute('inert')
    await expect(canvasElement.querySelector('.animated-title-wrap')).toHaveClass('opacity-50')
  },
}

export const DeletingSelected: Story = {
  name: 'Delete on the selected row',
  render: () => <DeletingPreview isActive />,
  play: async ({ canvasElement }) => {
    const glyph = await within(canvasElement).findByLabelText('Deleting…')
    await expect(glyph.closest('.sidebar-selected')).not.toBeNull()
    await expect(getComputedStyle(glyph).color).not.toBe(destructiveColor(canvasElement))
  },
}

function SendingPreview() {
  useLayoutEffect(() => {
    const prev = useChatStore.getState()
    const project = createDefaultProjectState()
    const live = createDefaultPerSessionState()
    live.awaitingAssistantReply = true
    project._sessions[session.sessionId] = live
    useChatStore.setState({ projectSessions: { [session.folderPath]: project } })
    return () => useChatStore.setState(prev)
  }, [])
  return (
    <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
      <PinnedSessionRow session={session} isActive={false} status="idle" isUnseen={false} hover={hover} {...callbacks} />
    </div>
  )
}

export const Sending: Story = {
  name: 'Sending before a remote node starts the turn',
  render: () => <SendingPreview />,
  play: async ({ canvasElement }) => {
    const spinner = await within(canvasElement).findByLabelText('Sending…')
    await expect(spinner).toHaveClass('animate-spin')
    await expect(canvasElement.querySelector('.session-icon-ground')).toBeNull()
  },
}

/** The project name stays on the row only when the caller omits the hover model. */
export const WithoutHoverCard: Story = {
  args: { hover: null },
  render: (args) => (
    <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
      <PinnedSessionRow {...args} />
    </div>
  ),
}

export const Active: Story = {
  args: { isActive: true },
  render: (args) => (
    <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
      <PinnedSessionRow {...args} />
    </div>
  ),
}

export const LongTitle: Story = {
  args: {
    session: {
      ...session,
      title: 'Investigate the nightly failure that only reproduces on the remote desktop checkout after the catalog refresh',
    },
  },
  render: (args) => (
    <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
      <PinnedSessionRow {...args} />
    </div>
  ),
}

/** Dimmed, with the disconnected icon, when the session's node is offline. */
export const Offline: Story = {
  args: { environmentOffline: true },
  render: (args) => (
    <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
      <PinnedSessionRow {...args} />
    </div>
  ),
}
