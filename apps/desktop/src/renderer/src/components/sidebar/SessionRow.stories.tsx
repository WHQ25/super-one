import { useEffectEvent, useLayoutEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import type { SessionHistoryEntry } from '@superone/shared/agent-types'
import type { SessionActivity } from '@superone/shared/session-activity'
import { useAppStore } from '@/stores/app'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { useRealtimeCallStore } from '@/stores/realtime-call'
import { useScheduledSendsStore } from '@/stores/scheduled-sends'
import { connectionIdForProjectKey } from '@/lib/session-list-ops'
import { Button } from '@superone/ui/components/ui/button'
import { runSessionDelete, setSessionDeletePhase, setSessionSettlePending, type SessionDeletePhase } from '@/lib/session-action-pending'
import { SessionRow } from './SessionRow'
import { destructiveColor } from './session-delete-story-utils'

const FOLDER = '/storybook/super-one'

const noop = {
  onSwitchSession: () => {},
  onPinSession: () => {},
  onSettleSession: () => {},
  onRenameSession: () => {},
  onDeleteSession: () => {},
}

function entry(sessionId: string, title: string, extra?: Partial<SessionHistoryEntry>): SessionHistoryEntry {
  return { sessionId, title, lastActiveAt: '0', messageCount: 1, ...extra }
}

function armed(sessionId: string) {
  return {
    sessionId,
    sendAt: Date.now() + 3_600_000,
    message: 'Continue',
    armed: true as const,
    source: 'manual' as const,
  }
}

interface RowSpec {
  session: SessionHistoryEntry
  hasChildren?: boolean
  childrenCollapsed?: boolean
  status?: 'streaming' | 'background'
  unseen?: boolean
  pendingPlan?: boolean
  /** A paired machine's summary of its prompt, held until the transcript loads. */
  remotePendingReason?: SessionActivity['pendingReason']
  /** A sent turn the host has not started yet. */
  sending?: boolean
}

function Preview({
  rows,
  activeId,
  scheduledIds = [],
  voiceCallSessionId,
  width = 280,
  folderPath = FOLDER,
}: {
  rows: RowSpec[]
  activeId?: string
  scheduledIds?: string[]
  voiceCallSessionId?: string
  folderPath?: string
  width?: number
}) {
  const scheduledKey = scheduledIds.join(',')
  const liveKey = rows.map((row) => `${row.session.sessionId}:${row.status ?? ''}:${row.unseen ? 1 : 0}:${row.pendingPlan ? 1 : 0}:${row.remotePendingReason?.en ?? ''}:${row.sending ? 1 : 0}`).join('|')
  // Re-seeds only when the row content (the keys below) changes, reading the rows as they are then.
  const seedStores = useEffectEvent(() => {
    const prevApp = useAppStore.getState()
    const prevChat = useChatStore.getState()
    const prevSched = useScheduledSendsStore.getState()
    const prevRealtimeCall = useRealtimeCallStore.getState()
    const project = createDefaultProjectState()
    project._activeSessionId = activeId ?? null
    for (const row of rows) {
      if (!row.status && !row.unseen && !row.pendingPlan && !row.remotePendingReason && !row.sending) continue
      const session = createDefaultPerSessionState()
      if (row.status) session.status = row.status
      if (row.sending) session.awaitingAssistantReply = true
      if (row.pendingPlan) {
        session.pendingPlanApproval = {
          requestId: 'plan-1',
          planContent: 'Review the approach',
          planFilePath: '/tmp/plan.md',
          allowedPrompts: [],
        }
      }
      if (row.remotePendingReason) {
        session._historyHydrated = false
        session.activityPendingCount = 1
        session.activityPendingReason = row.remotePendingReason
      }
      project._sessions[row.session.sessionId] = session
      if (row.unseen) project.unseenCompletedSessions.add(row.session.sessionId)
    }
    useAppStore.setState({ currentFolder: folderPath, tmpFolder: null })
    useChatStore.setState({
      activeProject: folderPath,
      projectSessions: { [folderPath]: project },
    })
    useScheduledSendsStore.setState({ bySession: {} })
    const connectionId = connectionIdForProjectKey(folderPath)
    for (const id of scheduledIds) useScheduledSendsStore.getState().apply(id, armed(id), connectionId)
    useRealtimeCallStore.setState({
      ...prevRealtimeCall,
      sessionId: voiceCallSessionId ?? null,
      state: voiceCallSessionId ? 'active' : 'idle',
    })
    return () => {
      useAppStore.setState(prevApp)
      useChatStore.setState(prevChat)
      useScheduledSendsStore.setState(prevSched)
      useRealtimeCallStore.setState(prevRealtimeCall)
    }
  })
  useLayoutEffect(() => seedStores(), [activeId, folderPath, scheduledKey, liveKey, voiceCallSessionId])

  return (
    <div className="bg-sidebar p-1.5 text-sidebar-foreground" style={{ width }} data-sidebar-inner>
      {rows.map(({ session, hasChildren, childrenCollapsed }) => (
        <SessionRow
          key={session.sessionId}
          session={session}
          folderPath={folderPath}
          hasChildren={hasChildren}
          childrenCollapsed={childrenCollapsed}
          onToggleChildren={hasChildren ? () => {} : undefined}
          {...noop}
        />
      ))}
    </div>
  )
}

const meta = {
  title: 'Sidebar/SessionRow',
  component: SessionRow,
  parameters: { layout: 'centered' },
  args: { session: entry('idle', 'Idle session'), folderPath: FOLDER, ...noop },
} satisfies Meta<typeof SessionRow>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: () => <Preview rows={[{ session: entry('idle', 'Idle session') }]} />,
}

export const ScheduledClocksAlignAtRest: Story = {
  name: 'Scheduled clocks replace the leading glyph',
  render: () => (
    <Preview
      activeId="live"
      scheduledIds={['long', 'live', 'nested']}
      rows={[
        { session: entry('long', '补齐 session sync zone 全部 §9 未完成项') },
        { session: entry('live', '实现移动端 Live Activity 与推送通知', { provider: 'codex' }), status: 'streaming' },
        { session: entry('nested', '调研移动端 Live Notification'), hasChildren: true, childrenCollapsed: true },
      ]}
    />
  ),
}

function SettlingPreview({ settled = false }: { settled?: boolean }) {
  const sessionId = settled ? 'unsettling' : 'settling'
  useLayoutEffect(() => {
    setSessionSettlePending(FOLDER, sessionId, true)
    return () => setSessionSettlePending(FOLDER, sessionId, false)
  }, [sessionId])
  return (
    <div className="w-[280px] bg-sidebar p-1.5 text-sidebar-foreground" data-sidebar-inner>
      <SessionRow
        session={entry(sessionId, settled ? 'Restoring a settled session' : 'Settling a remote session', settled ? { isSettled: true } : undefined)}
        folderPath={FOLDER}
        {...noop}
      />
    </div>
  )
}

export const Settling: Story = {
  name: 'Settle shows a spinner',
  render: () => <SettlingPreview />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const spinner = await canvas.findByRole('button', { name: 'Settling…' })
    await expect(spinner.querySelector('.lucide-loader-circle')).not.toBeNull()
    await expect(spinner.className).toContain('opacity-100')
    await expect(spinner.className).not.toContain('group-hover/session:opacity-100')
    await expect(canvasElement.querySelector('.lucide-circle-check')).toBeNull()
    await expect(canvas.getByText('Settling a remote session')).toBeInTheDocument()
  },
}

export const Unsettling: Story = {
  name: 'Unsettle shows a spinner',
  render: () => <SettlingPreview settled />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const spinner = await canvas.findByRole('button', { name: 'Unsettling…' })
    await expect(spinner.querySelector('.lucide-loader-circle')).not.toBeNull()
    await expect(spinner.className).toContain('opacity-100')
    await expect(spinner.className.split(/\s+/)).not.toContain('w-0')
    await expect(canvasElement.querySelector('.lucide-undo-2')).toBeNull()
  },
}

const DELETE_ROWS = [
  entry('before', 'Fix relay reconnect loop'),
  entry('doomed', 'Delete this remote session'),
  entry('after', 'Review PR 412 settle flow'),
]

function DeletePhasePreview({ phase, activeId }: { phase: SessionDeletePhase; activeId?: string }) {
  useLayoutEffect(() => {
    setSessionDeletePhase(FOLDER, 'doomed', phase)
    return () => setSessionDeletePhase(FOLDER, 'doomed', null)
  }, [phase])
  return <Preview activeId={activeId} rows={DELETE_ROWS.map((session) => ({ session }))} />
}

export const Deleting: Story = {
  name: 'Delete shows a breathing trash',
  render: () => <DeletePhasePreview phase="deleting" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const glyph = await canvas.findByLabelText('Deleting…')
    await expect(glyph).toHaveClass('animate-session-deleting', 'text-destructive')
    await expect(canvasElement.querySelector('[data-delete-phase="deleting"]')).toHaveAttribute('inert')
    await expect(canvas.getByText('Delete this remote session').closest('.opacity-50')).not.toBeNull()
    await expect(canvas.getByText('Fix relay reconnect loop').closest('.opacity-50')).toBeNull()
  },
}

export const DeletingSelected: Story = {
  name: 'Delete on the selected row',
  render: () => <DeletePhasePreview phase="deleting" activeId="doomed" />,
  play: async ({ canvasElement }) => {
    const glyph = await within(canvasElement).findByLabelText('Deleting…')
    await expect(glyph.closest('.sidebar-selected')).not.toBeNull()
    await expect(getComputedStyle(glyph).color).not.toBe(destructiveColor(canvasElement))
  },
}

/** Runs the real delete phases against a fake host call that settles after a moment. */
function DeleteFlowPreview() {
  const [rows, setRows] = useState(DELETE_ROWS)
  useLayoutEffect(() => () => setSessionDeletePhase(FOLDER, 'doomed', null), [])
  const run = (fail: boolean) => {
    void runSessionDelete(FOLDER, 'doomed', {
      remove: () => new Promise<void>((resolve, reject) => {
        setTimeout(() => (fail ? reject(new Error('Node offline')) : resolve()), 1200)
      }),
      commit: () => setRows((current) => current.filter((row) => row.sessionId !== 'doomed')),
    }).catch(() => {})
  }
  return (
    <div className="flex flex-col gap-2">
      <Preview rows={rows.map((session) => ({ session }))} />
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => run(false)}>Delete (succeeds)</Button>
        <Button size="sm" variant="outline" onClick={() => run(true)}>Delete (fails)</Button>
        <Button size="sm" variant="ghost" onClick={() => setRows(DELETE_ROWS)}>Reset</Button>
      </div>
    </div>
  )
}

export const DeleteSucceeds: Story = {
  name: 'Delete collapses the row once the host confirms',
  render: () => <DeleteFlowPreview />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'Delete (succeeds)' }))
    await expect(await canvas.findByLabelText('Deleting…')).toBeInTheDocument()
    await waitFor(() => expect(canvasElement.querySelector('[data-delete-phase="removing"]')).not.toBeNull(), { timeout: 3000 })
    await waitFor(() => expect(canvas.queryByText('Delete this remote session')).toBeNull(), { timeout: 3000 })
    await expect(canvas.getByText('Review PR 412 settle flow')).toBeInTheDocument()
  },
}

export const DeleteFails: Story = {
  name: 'Delete shakes the row back when the host fails',
  render: () => <DeleteFlowPreview />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'Delete (fails)' }))
    await waitFor(() => expect(canvasElement.querySelector('[data-delete-phase="failed"]')).toHaveClass('animate-session-delete-shake'), { timeout: 3000 })
    await waitFor(() => expect(canvasElement.querySelector('[data-delete-phase]')).toBeNull(), { timeout: 3000 })
    await expect(canvas.getByText('Delete this remote session')).toBeInTheDocument()
    await expect(canvas.queryByLabelText('Deleting…')).toBeNull()
  },
}

export const Opening: Story = {
  name: 'Opening replaces the leading glyph',
  render: () => (
    <div className="w-[280px] bg-sidebar p-1.5 text-sidebar-foreground" data-sidebar-inner>
      <SessionRow
        session={entry('open', 'Hydrating the remote transcript')}
        folderPath={FOLDER}
        opening
        {...noop}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const spinner = canvas.getByLabelText('Loading...')
    const row = spinner.closest('.group\\/session')
    await expect(row).not.toBeNull()
    await expect(spinner.parentElement?.className ?? '').not.toContain('group-hover/session:opacity-0')
    await expect(row?.querySelector('.lucide-circle-check')).toBeNull()
    await expect(canvas.getByText('Hydrating the remote transcript')).toBeInTheDocument()
  },
}

export const OfflineEnvironment: Story = {
  name: 'Offline environment dims the row',
  render: () => (
    <div className="w-[240px] bg-sidebar p-1.5 text-sidebar-foreground" data-sidebar-inner>
      <SessionRow
        session={entry('off', 'Nightly CI failure', { gitBranch: 'main' })}
        folderPath={FOLDER}
        environmentOffline
        {...noop}
      />
    </div>
  ),
}

export const LongTitleNarrow: Story = {
  render: () => (
    <div className="w-[180px] bg-sidebar p-1.5 text-sidebar-foreground" data-sidebar-inner>
      <SessionRow
        session={entry('long', 'Investigate the nightly failure that only shows up on the remote desktop')}
        folderPath={FOLDER}
        {...noop}
      />
    </div>
  ),
}

export const Selected: Story = {
  render: () => (
    <Preview
      activeId="sel"
      rows={[{ session: entry('sel', 'Selected session') }]}
    />
  ),
}

export const Hidden: Story = {
  render: () => (
    <Preview rows={[{ session: entry('hid', 'Hidden session', { isHidden: true }) }]} />
  ),
}

/** Settled rows stay at full opacity. They leave the project list for the Settled group. */
export const Settled: Story = {
  render: () => (
    <Preview rows={[{ session: entry('set', 'Settled session', { isSettled: true }) }]} />
  ),
  play: async ({ canvasElement }) => {
    const row = canvasElement.querySelector('.group\\/session')
    await expect(row?.className ?? '').not.toContain('opacity-50')
    const undo = row?.querySelector('.lucide-undo-2')
    await expect(undo).not.toBeNull()
    await expect(undo?.closest('button')?.className ?? '').toContain('w-0')
    await expect(row?.querySelector('.lucide-pin')).toBeNull()
    await expect(row?.querySelector('.relative > span')?.className ?? '').not.toContain('group-hover/session:opacity-0')
    await expect(within(canvasElement).getByText('Settled session')).toBeInTheDocument()
  },
}

export const Running: Story = {
  render: () => (
    <Preview
      activeId="run"
      rows={[{ session: entry('run', 'Streaming a long turn'), status: 'streaming' }]}
    />
  ),
  play: async ({ canvasElement }) => {
    const row = canvasElement.querySelector('.group\\/session')
    await expect(row?.querySelector('.lucide-circle-check')).toBeNull()
    await expect(row?.querySelector('.relative > span')?.className ?? '').not.toContain('group-hover/session:opacity-0')
  },
}

export const Sending: Story = {
  name: 'Sending before a remote node starts the turn',
  render: () => (
    <Preview
      folderPath="remote:lab:/work"
      activeId="send"
      rows={[
        { session: entry('send', 'Waiting for the remote node to start'), sending: true },
        { session: entry('idle', 'Idle session') },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByLabelText('Sending…')).toHaveClass('animate-spin')
    await expect(canvasElement.querySelectorAll('.lucide-message-square')).toHaveLength(1)
  },
}

export const Background: Story = {
  name: 'Background task hides settle',
  render: () => (
    <Preview rows={[{ session: entry('bg', 'Running a background task'), status: 'background' }]} />
  ),
  play: async ({ canvasElement }) => {
    const row = canvasElement.querySelector('.group\\/session')
    await expect(row?.querySelector('.lucide-circle-check')).toBeNull()
    await expect(row?.querySelector('.lucide-undo-2')).toBeNull()
  },
}

export const VoiceCallWhileIdle: Story = {
  name: 'Voice call while Codex is idle',
  render: () => (
    <Preview
      voiceCallSessionId="voice-idle"
      rows={[{ session: entry('voice-idle', 'Realtime voice session', { provider: 'codex' }) }]}
    />
  ),
  play: async ({ canvasElement }) => {
    const row = canvasElement.querySelector('.group\\/session')
    await expect(row?.querySelector('.lucide-circle-check')).toBeNull()
  },
}

export const VoiceCallWhileWorking: Story = {
  name: 'Voice call while Codex is working',
  render: () => (
    <Preview
      activeId="voice-working"
      voiceCallSessionId="voice-working"
      rows={[{ session: entry('voice-working', 'Realtime voice session', { provider: 'codex' }), status: 'streaming' }]}
    />
  ),
}

export const Unseen: Story = {
  render: () => (
    <Preview rows={[{ session: entry('done', 'Turn finished while you were away'), unseen: true }]} />
  ),
}

export const PendingPlan: Story = {
  name: 'Pending plan approval',
  render: () => (
    <Preview rows={[{ session: entry('plan', 'Needs a plan review'), pendingPlan: true }]} />
  ),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('.lucide-circle-check')).not.toBeNull()
  },
}

export const RemotePendingBeforeHydration: Story = {
  name: 'Remote prompt before its transcript loads',
  render: () => (
    <Preview
      folderPath="remote:conn-b:/work/app"
      width={220}
      rows={[
        { session: entry('remote-bash', 'Run the migration'), status: 'streaming', remotePendingReason: { en: 'Allow Bash?', zh: '允许 Bash？' } },
        {
          session: entry('remote-question', 'Pick a storage layout'),
          remotePendingReason: {
            en: 'Which implementation should this project use for its session cache?',
            zh: '这个项目的会话缓存应该使用哪一种实现方式？',
          },
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/Allow Bash\?|允许 Bash？/)).toBeInTheDocument()
  },
}

export const LongTitle: Story = {
  render: () => (
    <Preview
      scheduledIds={['long']}
      rows={[{ session: entry('long', 'A very long session title that should marquee on hover instead of wrapping onto a second line') }]}
    />
  ),
}

export const Narrow: Story = {
  render: () => (
    <Preview
      width={180}
      activeId="live"
      scheduledIds={['a', 'b']}
      rows={[
        { session: entry('a', '补齐 session sync zone 全部 §9 未完成项') },
        { session: entry('b', '实现移动端 Live Activity 与推送通知') },
      ]}
    />
  ),
}

export const WithChildren: Story = {
  render: () => (
    <Preview
      rows={[
        { session: entry('parent', 'Collaboration parent'), hasChildren: true, childrenCollapsed: true },
        { session: entry('open', 'Expanded parent'), hasChildren: true, childrenCollapsed: false },
      ]}
    />
  ),
}

export const HoverRevealsPin: Story = {
  name: 'Hover reveals pin (interactive)',
  render: () => (
    <Preview
      scheduledIds={['hover']}
      rows={[{ session: entry('hover', 'Hover this row to reveal pin') }]}
    />
  ),
}

const startedFrom = (label: string | null) => ({ remoteController: { label } })

/** Sessions another desktop started here: short, long and unnamed controllers, running and idle. */
export const StartedFromAnotherDevice: Story = {
  name: 'Started from another device',
  render: () => (
    <Preview
      activeId="remote-run"
      rows={[
        { session: entry('remote-run', 'Fix the flaky upload test', startedFrom('MacBook Air')), status: 'streaming' },
        { session: entry('remote-long', 'Port the relay client to the encrypted channel', startedFrom('Hangqi’s 16-inch MacBook Pro (Office)')) },
        { session: entry('remote-anon', 'Run the iOS simulator suite', startedFrom(null)) },
      ]}
    />
  ),
}

export const StartedFromAnotherDeviceNarrow: Story = {
  name: 'Started from another device (narrow)',
  render: () => (
    <Preview
      width={180}
      rows={[
        { session: entry('remote-narrow', '补齐 session sync zone 全部 §9 未完成项', startedFrom('Hangqi’s 16-inch MacBook Pro')) },
      ]}
    />
  ),
}

export const RemoteScheduledSend: Story = {
  render: () => <Preview folderPath="remote:lab:/work" scheduledIds={['queued']}
    rows={[{ session: entry('queued', 'Review the overnight build') }]} />,
}
