import { expect, test, jest } from '@jest/globals'
import { act, screen, fireEvent } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import { SendingSessionContext, SessionActivityContext } from '../navigation/use-session-activity'
import { WorkspaceButton } from './workspace-button'
import { SessionRowContent } from './session-row-content'
import type { SessionActivity } from '@superone/shared/session-activity'
import { SessionAttentionGallery } from '../preview/SessionAttentionGallery'

const activity: SessionActivity = { sessionId: 'one', projectPath: '/project', status: 'idle', provider: 'codex', pendingCount: 1, pendingReason: { en: 'Allow Bash?', zh: '允许 Bash？' } }
const row = (pending = true) => <SessionActivityContext.Provider value={pending ? { one: activity } : {}}>
  <SessionRowContent item={{ session: { sessionId: 'one', title: 'Pinned', isPinned: true, provider: 'codex' }, child: false, hasChildren: false, collapsed: false }} />
</SessionActivityContext.Provider>

test('shows and clears the pending strip with background session updates', async () => {
  const result = await renderWithTheme(row())
  expect(screen.getByText('Allow Bash?')).toBeTruthy()
  await result.rerender(row(false))
  expect(screen.queryByText('Allow Bash?')).toBeNull()
})

test('uses the localized pending reason', async () => {
  await renderWithTheme(row(), 'light', 'zh')
  expect(screen.getByText('允许 Bash？')).toBeTruthy()
})

test('opens the workspace and announces waiting sessions to screen readers', async () => {
  const onPress = jest.fn()
  await renderWithTheme(<WorkspaceButton pendingCount={3} onPress={onPress} />)
  expect(screen.getByTestId('workspace-pending-badge')).toHaveStyle({ width: 8, height: 8 })
  expect(screen.queryByText('3')).toBeNull()
  await fireEvent.press(screen.getByRole('button', { name: 'Open Workspace, Sessions Need Attention' }))
  expect(onPress).toHaveBeenCalledTimes(1)
})

test('renders and clears the story with multiple requests and an unread session', async () => {
  await renderWithTheme(<SessionAttentionGallery />)
  expect(screen.getByText('Allow Bash?')).toBeTruthy()
  expect(screen.getByText('Review plan')).toBeTruthy()
  expect(screen.getByTestId('harness-icon-unseen')).toBeTruthy()
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: 'Open Workspace, Sessions Need Attention' }))
  })
  expect(screen.queryByText('Allow Bash?')).toBeNull()
  expect(screen.queryByText('Review plan')).toBeNull()
  expect(screen.queryByTestId('harness-icon-unseen')).toBeNull()
  expect(screen.queryByTestId('workspace-pending-badge')).toBeNull()
})

test('announces waiting sessions in Chinese', async () => {
  await renderWithTheme(<WorkspaceButton pendingCount={2} onPress={() => {}} />, 'dark', 'zh')
  expect(screen.getByRole('button', { name: '打开工作区，有会话需要关注' })).toBeTruthy()
})

test('clears the badge when all requests resolve', async () => {
  const result = await renderWithTheme(<WorkspaceButton pendingCount={120} onPress={() => {}} />)
  expect(screen.getByTestId('workspace-pending-badge')).toBeTruthy()
  expect(screen.queryByText('99+')).toBeNull()
  await result.rerender(<WorkspaceButton pendingCount={0} onPress={() => {}} />)
  expect(screen.queryByTestId('workspace-pending-badge')).toBeNull()
  expect(screen.getByRole('button', { name: 'Open Workspace' })).toBeTruthy()
})

test('renders the unseen harness state and restores the pinned idle icon after reading', async () => {
  const renderRow = (isUnseen: boolean) => <SessionActivityContext.Provider value={{ one: { ...activity, isUnseen } }}>
    <SessionRowContent branded item={{ session: { sessionId: 'one', title: 'Pinned', isPinned: true, provider: 'codex' }, child: false, hasChildren: false, collapsed: false }} />
  </SessionActivityContext.Provider>
  const result = await renderWithTheme(renderRow(true))
  expect(screen.getByTestId('harness-icon-unseen')).toBeTruthy()
  await result.rerender(renderRow(false))
  expect(screen.queryByTestId('harness-icon-unseen')).toBeNull()
  expect(screen.getByTestId('harness-icon-default')).toBeTruthy()
})

test('a pinned session in the project list uses the idle list glyph, not the harness mark', async () => {
  await renderWithTheme(<SessionRowContent
    item={{ session: { sessionId: 'one', title: 'Pinned', isPinned: true, provider: 'codex' }, child: false, hasChildren: false, collapsed: false }}
  />)
  expect(screen.getByTestId('session-list-icon')).toBeTruthy()
  expect(screen.queryByTestId('harness-icon-default')).toBeNull()
})

test('the cross-project pinned section keeps the harness mark while idle', async () => {
  await renderWithTheme(<SessionRowContent branded
    item={{ session: { sessionId: 'one', title: 'Pinned', isPinned: true, provider: 'codex' }, child: false, hasChildren: false, collapsed: false }}
  />)
  const icon = screen.getByTestId('harness-icon-default')
  expect(icon).toBeTruthy()
  expect(icon).toHaveStyle({ width: 22, height: 22 })
  expect(screen.queryByTestId('session-list-icon')).toBeNull()
})

test('spins while this phone waits for the host to start a sent turn', async () => {
  const sendingRow = (status: string, sendingId: string | null = 'one') => <SessionActivityContext.Provider value={{ one: { ...activity, status, pendingCount: 0 } }}>
    <SendingSessionContext.Provider value={sendingId}>
      <SessionRowContent item={{ session: { sessionId: 'one', title: 'Sending', provider: 'codex' }, child: false, hasChildren: false, collapsed: false }} />
      <SessionRowContent item={{ session: { sessionId: 'two', title: 'Other', provider: 'codex' }, child: false, hasChildren: false, collapsed: false }} />
    </SendingSessionContext.Provider>
  </SessionActivityContext.Provider>
  const result = await renderWithTheme(sendingRow('idle'), 'light', 'zh')
  expect(screen.getAllByTestId('session-sending')).toHaveLength(1)
  expect(screen.getByLabelText('发送中')).toBeTruthy()
  await result.rerender(sendingRow('running'))
  expect(screen.queryByTestId('session-sending')).toBeNull()
  expect(screen.getByTestId('harness-icon-running')).toBeTruthy()
  await result.rerender(sendingRow('idle', null))
  expect(screen.queryByTestId('session-sending')).toBeNull()
})
