import { expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import { SidebarDeviceFooter } from './sidebar-device-footer'

test('renders mesh name, connection status, Disconnect and Settings actions', async () => {
  const onDisconnect = jest.fn()
  const onOpenSettings = jest.fn()
  await renderWithTheme(
    <SidebarDeviceFooter
      meshName="Home Lab Mesh"
      deviceName="Office Mac"
      deviceStatus="connectedLan"
      onDisconnect={onDisconnect}
      onOpenSettings={onOpenSettings}
    />,
  )

  expect(screen.getByTestId('sidebar-device-footer')).toBeTruthy()
  expect(screen.getByText('Home Lab Mesh')).toBeTruthy()
  expect(screen.queryByText('Office Mac')).toBeNull()
  expect(screen.getByText('Connected')).toBeTruthy()
  expect(screen.queryByTestId('sidebar-device-summary')).toBeNull()

  await act(async () => { fireEvent.press(screen.getByLabelText('Disconnect')) })
  expect(onDisconnect).toHaveBeenCalledTimes(1)

  await act(async () => { fireEvent.press(screen.getByLabelText('Settings')) })
  expect(onOpenSettings).toHaveBeenCalledTimes(1)
})

test('falls back to deviceName when meshName is empty or null', async () => {
  const { rerender } = await renderWithTheme(
    <SidebarDeviceFooter
      meshName={null}
      deviceName="Office Mac"
      deviceStatus="offline"
      onOpenSettings={() => {}}
    />,
  )

  expect(screen.getByText('Office Mac')).toBeTruthy()
  expect(screen.getByText('Offline')).toBeTruthy()
  expect(screen.queryByLabelText('Disconnect')).toBeNull()

  await rerender(
    <SidebarDeviceFooter
      meshName="   "
      deviceName="Studio Mac"
      deviceStatus="connecting"
      reconnect={{ attempting: true, waiting: false, delayMs: 500, nextAtMs: null }}
      onOpenSettings={() => {}}
    />,
  )

  expect(screen.getByText('Studio Mac')).toBeTruthy()
  expect(screen.getByText('Reconnecting…')).toBeTruthy()
})
