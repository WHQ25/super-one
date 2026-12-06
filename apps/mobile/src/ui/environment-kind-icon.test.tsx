import { describe, expect, it } from '@jest/globals'
import { renderWithTheme } from '../test-render'
import { EnvironmentKindIcon } from './environment-kind-icon'

describe('EnvironmentKindIcon', () => {
  it('renders monitor icon for local host', async () => {
    const view = await renderWithTheme(<EnvironmentKindIcon kind="local" connection="connected" />)
    expect(view.getByTestId('environment-icon-local')).toBeTruthy()
    expect(view.queryByTestId('environment-upgrade-badge')).toBeNull()
  })

  it('renders wifi icon for remote LAN connection', async () => {
    const view = await renderWithTheme(
      <EnvironmentKindIcon kind="cli-node" connection="connected" activePath="lan" />,
    )
    expect(view.getByTestId('environment-icon-lan')).toBeTruthy()
  })

  it('renders cloud icon for remote relay or tailscale connection', async () => {
    const view = await renderWithTheme(
      <EnvironmentKindIcon kind="remote-desktop" connection="connected" activePath="relay" />,
    )
    expect(view.getByTestId('environment-icon-cloud')).toBeTruthy()
  })

  it('renders cloud-off icon when offline or unreachable and hides upgrade badge', async () => {
    const offline = await renderWithTheme(
      <EnvironmentKindIcon kind="cli-node" connection="offline" activePath="lan" />,
    )
    expect(offline.getByTestId('environment-icon-offline')).toBeTruthy()
    expect(offline.queryByTestId('environment-upgrade-badge')).toBeNull()

    const unreachable = await renderWithTheme(
      <EnvironmentKindIcon kind="cli-node" connection="needs-upgrade" unreachable />,
      'light',
    )
    expect(unreachable.getByTestId('environment-icon-offline')).toBeTruthy()
    expect(unreachable.queryByTestId('environment-upgrade-badge')).toBeNull()
  })

  it('renders trailing warning badge for needs-upgrade unless disabled', async () => {
    const view = await renderWithTheme(
      <EnvironmentKindIcon kind="cli-node" connection="needs-upgrade" activePath="tailscale" />,
    )
    expect(view.getByTestId('environment-icon-cloud')).toBeTruthy()
    expect(view.getByTestId('environment-upgrade-badge')).toBeTruthy()

    await view.rerender(
      <EnvironmentKindIcon kind="cli-node" connection="needs-upgrade" activePath="tailscale" showUpgradeBadge={false} />,
    )
    expect(view.queryByTestId('environment-upgrade-badge')).toBeNull()
  })
})
