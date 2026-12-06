import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import { WorkspaceDeviceIndicator } from './workspace-device-indicator'

describe('WorkspaceDeviceIndicator', () => {
  it('renders full multi-device chip with icon, environment name, worktree icon, detached badge, dirty dot, and chevron', async () => {
    const onPress = jest.fn()
    const view = await renderWithTheme(
      <WorkspaceDeviceIndicator
        display={{
          environmentName: 'Linux Dev',
          locationLabel: 'a1b2c3d',
          isDetached: true,
          isWorktree: true,
          dirtyDotTone: 'dirty',
          isNonGit: false,
        }}
        environmentKind="cli-node"
        environmentConnection="connected"
        activePath="lan"
        multiHostVisible
        onPress={onPress}
      />,
    )

    const indicator = view.getByTestId('workspace-device-indicator')
    expect(indicator).toHaveStyle({
      borderWidth: 0,
      backgroundColor: 'transparent',
      borderRadius: 8,
    })
    expect(indicator).not.toHaveStyle({ borderRadius: 999 })
    expect(view.getByTestId('environment-icon-lan')).toBeTruthy()
    expect(view.getByTestId('workspace-device-indicator-env-name')).toHaveTextContent('Linux Dev')
    expect(view.getByTestId('workspace-device-indicator-icon-worktree')).toBeTruthy()
    expect(view.getByTestId('workspace-device-indicator-location')).toHaveTextContent('a1b2c3d')
    expect(view.getByTestId('workspace-device-indicator-detached-badge')).toBeTruthy()
    expect(view.getByTestId('workspace-device-indicator-dirty-dot')).toBeTruthy()
    expect(view.getByTestId('workspace-device-indicator-chevron')).toBeTruthy()

    await fireEvent.press(indicator)
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('shows working computer prefix even when single-device and allows hiding via showEnvironment=false', async () => {
    const view = await renderWithTheme(
      <WorkspaceDeviceIndicator
        display={{
          environmentName: 'This Mac',
          locationLabel: 'main',
          isDetached: false,
          isWorktree: false,
          dirtyDotTone: 'clean',
          isNonGit: false,
        }}
        multiHostVisible={false}
        onPress={jest.fn()}
      />,
    )

    expect(view.getByTestId('workspace-device-indicator-env-name')).toHaveTextContent('This Mac')
    expect(view.getByTestId('workspace-device-indicator-icon-branch')).toBeTruthy()
    expect(view.getByTestId('workspace-device-indicator-location')).toHaveTextContent('main')
    expect(view.getByTestId('workspace-device-indicator-clean-dot')).toBeTruthy()

    await view.rerender(
      <WorkspaceDeviceIndicator
        display={{
          environmentName: 'This Mac',
          locationLabel: 'main',
          isDetached: false,
          isWorktree: false,
          dirtyDotTone: 'clean',
          isNonGit: false,
        }}
        multiHostVisible={false}
        showEnvironment={false}
        onPress={jest.fn()}
      />,
    )

    expect(view.queryByTestId('workspace-device-indicator-env-name')).toBeNull()
  })

  it('renders narrow-screen compact mode with single-line tail truncation, detached badge, and omits chevron when non-interactive', async () => {
    const view = await renderWithTheme(
      <WorkspaceDeviceIndicator
        display={{
          environmentName: 'Very Long Workstation Name In Office',
          locationLabel: 'feature/very-long-branch-name-that-truncates',
          isDetached: true,
          isWorktree: false,
          dirtyDotTone: 'none',
          isNonGit: false,
        }}
        environmentKind="remote-desktop"
        environmentConnection="connected"
        activePath="relay"
        multiHostVisible
        compact
      />,
    )

    const envText = view.getByTestId('workspace-device-indicator-env-name')
    const locText = view.getByTestId('workspace-device-indicator-location')
    expect(envText.props.numberOfLines).toBe(1)
    expect(envText.props.ellipsizeMode).toBe('tail')
    expect(locText.props.numberOfLines).toBe(1)
    expect(locText.props.ellipsizeMode).toBe('tail')
    expect(view.getByTestId('workspace-device-indicator-detached-badge')).toBeTruthy()
    expect(view.queryByTestId('workspace-device-indicator-chevron')).toBeNull()
  })
})
