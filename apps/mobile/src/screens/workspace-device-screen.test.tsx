import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, waitFor } from '@testing-library/react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { renderWithTheme } from '../test-render'
import { WorkspaceDeviceScreen } from './workspace-device-screen'

const PHONE_SAFE_AREA = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
}

function renderScreen(ui: React.ReactElement) {
  return renderWithTheme(
    <SafeAreaProvider initialMetrics={PHONE_SAFE_AREA}>{ui}</SafeAreaProvider>,
  )
}

describe('WorkspaceDeviceScreen', () => {
  it('renders full-viewport scroll container with safe-area bottom inset and switches branches', async () => {
    const onClose = jest.fn()
    const onSwitchBranch = jest.fn<(branch: string) => Promise<void>>(async () => {})
    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={onClose}
        branches={['main', 'feat/redesign']}
        currentBranch="main"
        onSwitchBranch={onSwitchBranch}
        onCreateBranch={jest.fn(async () => {})}
      />,
    )

    const scroll = view.getByTestId('workspace-device-screen-scroll')
    expect(scroll).toHaveStyle({ flex: 1 })
    expect(scroll.props.contentContainerStyle.paddingBottom).toBeGreaterThanOrEqual(34)
    // The device is chosen under the new-session title, not in this panel.
    expect(view.queryByTestId('workspace-panel-env-row')).toBeNull()

    await fireEvent.press(view.getByRole('button', { name: 'feat/redesign' }))
    await waitFor(() => {
      expect(onSwitchBranch).toHaveBeenCalledWith('feat/redesign')
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  it('opens on the worktree tab for a worktree plan, and Local drops the plan as on the desktop', async () => {
    const onWorktreeSelectionChange = jest.fn()
    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={jest.fn()}
        initialTab="worktree"
        branches={['main']}
        worktreeSelection={{ kind: 'create', baseBranch: 'main', mode: 'branch', branchName: 'fix/x', carryLocalChanges: false }}
        onWorktreeSelectionChange={onWorktreeSelectionChange}
      />,
    )

    expect(view.getByTestId('workspace-panel-tab-worktree').props.accessibilityState.selected).toBe(true)
    await fireEvent.press(view.getByTestId('workspace-panel-tab-local'))
    expect(onWorktreeSelectionChange).toHaveBeenCalledWith({ kind: 'local' })
    expect(view.getByTestId('workspace-panel-tab-local').props.accessibilityState.selected).toBe(true)
  })

  it('disables Worktree tab for non-git repositories', async () => {
    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={jest.fn()}
        isGitRepo={false}
      />,
    )

    expect(view.getByTestId('workspace-panel-tab-worktree').props.accessibilityState.disabled).toBe(true)
    expect(view.getByTestId('workspace-panel-non-git')).toBeTruthy()
  })

  it('a started session only forks from the Worktree tab, never picks a worktree', async () => {
    const onForkToWorktree = jest.fn()
    const onWorktreeSelectionChange = jest.fn()
    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={jest.fn()}
        initialTab="worktree"
        branches={['main']}
        worktreeSelection={{ kind: 'create', baseBranch: 'main', mode: 'branch', branchName: 'fix/x', carryLocalChanges: false }}
        onWorktreeSelectionChange={onWorktreeSelectionChange}
        sessionStarted
        onForkToWorktree={onForkToWorktree}
      />,
    )

    // A draft for the next session neither shows nor gets dropped here.
    expect(view.queryByText('fix/x')).toBeNull()
    await fireEvent.press(view.getByTestId('workspace-panel-tab-local'))
    await fireEvent.press(view.getByTestId('workspace-panel-tab-worktree'))
    expect(onWorktreeSelectionChange).not.toHaveBeenCalled()
    await fireEvent.press(view.getByRole('button', { name: 'Fork Session' }))
    expect(onForkToWorktree).toHaveBeenCalledWith(true)
  })

  it('a started session whose harness cannot fork says so instead of offering a picker', async () => {
    const view = await renderScreen(<WorkspaceDeviceScreen onClose={jest.fn()} sessionStarted />)

    await fireEvent.press(view.getByTestId('workspace-panel-tab-worktree'))
    expect(view.getByText('This session cannot fork to a worktree.')).toBeTruthy()
  })

  it('hides uncommitted summary on clean branch and shows clean label on clean worktree', async () => {
    const view = await renderScreen(
      <WorkspaceDeviceScreen
        onClose={jest.fn()}
        branches={['main']}
        currentBranch="main"
        dirty={{ files: 0, insertions: 0, deletions: 0 }}
        onSwitchBranch={jest.fn(async () => {})}
        onCreateBranch={jest.fn(async () => {})}
        worktreeSelection={{ kind: 'local' }}
        onWorktreeSelectionChange={jest.fn()}
        worktreeInfo={{
          isWorktree: false,
          currentBranch: 'main',
          entries: [
            { path: '/repo', branch: 'main', head: '1111111', isMain: true, isCurrent: true },
            { path: '/wt/clean', branch: 'feat/clean', head: '2222222', isMain: false, isCurrent: false },
            { path: '/wt/dirty', branch: 'feat/dirty', head: '3333333', isMain: false, isCurrent: false },
          ],
        }}
        worktreeDirty={{
          '/wt/clean': { files: 0, insertions: 0, deletions: 0 },
          '/wt/dirty': { files: 2, insertions: 10, deletions: 1 },
        }}
      />,
    )

    expect(view.queryByText(/uncommitted:/)).toBeNull()
    await fireEvent.press(view.getByTestId('workspace-panel-tab-worktree'))
    expect(view.getByText('Clean worktree')).toBeTruthy()
    expect(view.getByText(/2 files/)).toBeTruthy()
  })
})
