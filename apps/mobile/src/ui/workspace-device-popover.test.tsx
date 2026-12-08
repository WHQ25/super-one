import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { BackHandler } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { MobileThemeProvider } from '../theme/context'
import { computeWorkspacePopoverFrame, WorkspaceDevicePopover } from './workspace-device-popover'

const TABLET_SAFE_AREA = {
  frame: { x: 0, y: 0, width: 1024, height: 768 },
  insets: { top: 24, left: 0, right: 0, bottom: 20 },
}

function renderPopover(ui: React.ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={TABLET_SAFE_AREA}>
      <MobileThemeProvider colorScheme="dark" locale="en">
        {ui}
      </MobileThemeProvider>
    </SafeAreaProvider>,
  )
}

describe('computeWorkspacePopoverFrame', () => {
  const viewport = { width: 1024, height: 768, top: 24, bottom: 20 }

  it('anchors below the trigger and centers horizontally within bounds', () => {
    const frame = computeWorkspacePopoverFrame({ x: 450, y: 56, width: 180, height: 24 }, viewport)
    expect(frame.width).toBe(320)
    expect(frame.left).toBe(380)
    expect(frame.top).toBe(88)
    expect(frame.maxHeight).toBe(460)
  })

  it('clamps horizontally near screen edges and flips above near bottom', () => {
    const edgeFrame = computeWorkspacePopoverFrame({ x: 960, y: 680, width: 50, height: 24 }, viewport, 320, 460, 300)
    expect(edgeFrame.left).toBe(1024 - 320 - 8)
    expect(edgeFrame.top).toBe(680 - 8 - 300)
  })

  it('uses a centered top fallback when anchor is null', () => {
    const frame = computeWorkspacePopoverFrame(null, viewport)
    expect(frame.left).toBe(Math.round((1024 - 320) / 2))
    expect(frame.top).toBe(80)
    expect(frame.width).toBe(320)
  })
})

describe('WorkspaceDevicePopover', () => {
  it('mounts floating card in MenuHost portal and dismisses on backdrop press or hardware back', async () => {
    const onDismiss = jest.fn()
    type BackListener = Parameters<typeof BackHandler.addEventListener>[1]
    const listeners: BackListener[] = []
    const backSpy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      listeners.push(handler)
      return { remove: () => {} }
    })

    const view = await renderPopover(
      <WorkspaceDevicePopover
        visible
        anchor={{ x: 400, y: 60, width: 160, height: 24 }}
        onDismiss={onDismiss}
        branches={['main', 'feat/ui']}
        currentBranch="main"
        onSwitchBranch={jest.fn(async () => {})}
        onCreateBranch={jest.fn(async () => {})}
      />,
    )

    expect(view.getByTestId('workspace-device-popover-card')).toBeTruthy()
    expect(view.getByTestId('workspace-panel-tab-local')).toBeTruthy()
    expect(view.queryByTestId('workspace-panel-env-row')).toBeNull()

    await fireEvent.press(view.getByTestId('workspace-device-popover-backdrop'))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    expect(listeners[0]?.({} as Parameters<BackListener>[0])).toBe(true)
    expect(onDismiss).toHaveBeenCalledTimes(2)

    backSpy.mockRestore()
  })

  it('renders nothing when visible is false', async () => {
    const view = await renderPopover(
      <WorkspaceDevicePopover
        visible={false}
        anchor={null}
        onDismiss={jest.fn()}
      />,
    )

    expect(view.queryByTestId('workspace-device-popover-card')).toBeNull()
  })

  it('forwards the started-session fork to the panel', async () => {
    const onForkToWorktree = jest.fn()
    const view = await renderPopover(
      <WorkspaceDevicePopover
        visible
        anchor={{ x: 400, y: 60, width: 160, height: 24 }}
        onDismiss={jest.fn()}
        sessionStarted
        onForkToWorktree={onForkToWorktree}
      />,
    )

    await fireEvent.press(view.getByTestId('workspace-panel-tab-worktree'))
    await fireEvent.press(view.getByRole('button', { name: 'Fork Session' }))
    expect(onForkToWorktree).toHaveBeenCalledWith(true)
  })

  it('shows a worktree session as its status and actions, with no tabs', async () => {
    const onHandoff = jest.fn(async () => ({ ok: true as const }))
    const onDismiss = jest.fn()
    const view = await renderPopover(
      <WorkspaceDevicePopover
        visible
        anchor={{ x: 400, y: 60, width: 160, height: 24 }}
        onDismiss={onDismiss}
        sessionStarted
        worktreeSession={{
          worktreePath: '/repo/.worktrees/a', label: 'feat/a', detached: false,
          dirty: { files: 1, insertions: 2, deletions: 0 },
          onAssignBranch: jest.fn(async () => ({ ok: true as const, branch: 'x' })),
          loadHandoffPreview: async () => ({ files: 1, insertions: 2, deletions: 0 }),
          onHandoff,
        }}
      />,
    )

    expect(view.queryByTestId('workspace-panel-tab-worktree')).toBeNull()
    expect(view.getByText('feat/a')).toBeTruthy()
    await waitFor(() => expect(view.getByRole('button', { name: 'Hand Off' })).toBeEnabled())
    await fireEvent.press(view.getByRole('button', { name: 'Hand Off' }))
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1))
    expect(onHandoff).toHaveBeenCalledTimes(1)
  })
})
