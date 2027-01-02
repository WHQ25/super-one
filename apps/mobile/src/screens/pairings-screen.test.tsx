import { expect, it, jest } from '@jest/globals'
import { act, fireEvent } from '@testing-library/react-native'
import type { ComponentProps } from 'react'
import { Alert, AppState } from 'react-native'
import type { SavedPairing } from '@superone/relay-client'
import type { StoredPhoneMesh } from '../mesh-channel'
import { renderWithTheme } from '../test-render'
import { PairingsScreen } from './pairings-screen'

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}))
jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react')
  const { View } = jest.requireActual<typeof import('react-native')>('react-native')
  return { CameraView: (props: object) => React.createElement(View, { ...props, testID: 'scanner-camera' }) }
})

function pairing(id: string, extra: Partial<SavedPairing> = {}): SavedPairing {
  return { id, hostName: id, relayUrl: 'wss://relay.example', secret: 'a'.repeat(64), ...extra }
}

function mesh(meshId: string, targetIds: string[], extra: Partial<StoredPhoneMesh> = {}): StoredPhoneMesh {
  return { meshId, primaryTargetId: targetIds[0] ?? 'desk-a', targetIds, ...extra }
}

function screen(pairings: SavedPairing[], onOpenSettings = jest.fn(), overrides: Partial<ComponentProps<typeof PairingsScreen>> = {}) {
  return <PairingsScreen
    scannerOpen={false}
    paste=""
    lan=""
    code={null}
    pairings={pairings}
    statusOf={() => 'offline'}
    reconnect={null}
    activePairingId={null}
    connectingPairingId={null}
    refreshing={false}
    onRefresh={jest.fn()}
    onBarcodeScanned={jest.fn()}
    onCancelScanner={jest.fn()}
    onPasteChange={jest.fn()}
    onLanChange={jest.fn()}
    onPair={jest.fn()}
    onOpenScanner={jest.fn()}
    onCancelPairing={jest.fn()}
    onOpenSettings={onOpenSettings}
    onConnect={jest.fn()}
    onRename={jest.fn()}
    onForget={jest.fn()}
    {...overrides}
  />
}

it('drops the device section and keeps the hint under the pair button when nothing is paired', async () => {
  const view = await renderWithTheme(screen([]))
  expect(view.queryByText('My Devices')).toBeNull()
  expect(view.getByText('Pair New Device')).toBeTruthy()
  expect(view.getByText('Scan the QR code from your desktop app to pair a device.')).toBeTruthy()
})

it('lists the devices under the wordmark with the pair button right after them', async () => {
  const view = await renderWithTheme(screen([pairing('desk-a'), pairing('desk-b')]))
  expect(view.getByText('My Devices')).toBeTruthy()
  expect(view.getByText('2')).toBeTruthy()
  expect(view.queryByText('Scan the QR code from your desktop app to pair a device.')).toBeNull()
  // Only the list may shrink: the wordmark and the button keep their size when
  // the devices outgrow the screen, and the group stays centred when they do not.
  expect(view.getByTestId('device-list')).toHaveStyle({ flexGrow: 0, flexShrink: 1 })
})

it('opens settings from the device list before any device is connected', async () => {
  const onOpenSettings = jest.fn()
  const view = await renderWithTheme(screen([], onOpenSettings))
  await fireEvent.press(view.getByLabelText('Settings'))
  expect(onOpenSettings).toHaveBeenCalledTimes(1)
})

it('waits for a tap and submits the chosen QR rather than the first detected one', async () => {
  AppState.currentState = 'active'
  const onSelect = jest.fn()
  const view = await renderWithTheme(screen([], jest.fn(), { scannerOpen: true, onBarcodeScanned: onSelect }))
  const download = { type: 'qr', data: 'https://example.com/mobile.apk', cornerPoints: [], bounds: { origin: { x: 20, y: 50 }, size: { width: 100, height: 100 } } }
  const pairing = { ...download, data: 'superone://pair?channel=selected', bounds: { origin: { x: 180, y: 240 }, size: { width: 100, height: 100 } } }

  await act(async () => { fireEvent(view.getByTestId('scanner-camera'), 'barcodeScanned', download) })
  expect(onSelect).not.toHaveBeenCalled()

  await act(async () => { fireEvent(view.getByTestId('qr-scanner'), 'layout', { nativeEvent: { layout: { width: 360, height: 640 } } }) })
  await act(async () => {
    fireEvent(view.getByTestId('scanner-camera'), 'barcodeScanned', download)
    fireEvent(view.getByTestId('scanner-camera'), 'barcodeScanned', pairing)
  })
  expect(view.getByLabelText('QR Code 1')).toBeTruthy()
  const second = view.getByLabelText('QR Code 2')
  await act(async () => { fireEvent.press(second) })
  await act(async () => { fireEvent.press(second) })
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect).toHaveBeenCalledWith(pairing)
})

it('shows Join New Mesh and empty mesh hint when experimental mesh is enabled with no meshes', async () => {
  const view = await renderWithTheme(screen([pairing('legacy-desk')], jest.fn(), {
    meshEnabled: true,
    meshes: [],
  }))
  expect(view.queryByText('My Devices')).toBeNull()
  expect(view.queryByText('My Meshes')).toBeNull()
  expect(view.queryByText('Pair New Device')).toBeNull()
  expect(view.queryByText('legacy-desk')).toBeNull()
  expect(view.getByText('Join New Mesh')).toBeTruthy()
  expect(view.getByText('Scan the QR code from your desktop app to join a mesh.')).toBeTruthy()
})

it('lists joined meshes as mesh cards under My Meshes and connects on press', async () => {
  const onConnectMesh = jest.fn()
  const home = mesh('mesh-home', ['desk-a', 'desk-b'], { meshName: 'Home' })
  const studio = mesh('mesh-studio', ['desk-c'], { ownerName: 'Studio' })
  const view = await renderWithTheme(screen(
    [
      pairing('desk-a', { keyId: 'mesh:desk-a', roomId: 'desk-a', desktopDeviceId: 'desk-a' }),
      pairing('desk-b', { keyId: 'mesh:desk-b', roomId: 'desk-b', desktopDeviceId: 'desk-b' }),
      pairing('desk-c', { keyId: 'mesh:desk-c', roomId: 'desk-c', desktopDeviceId: 'desk-c' }),
    ],
    jest.fn(),
    {
      meshEnabled: true,
      meshes: [home, studio],
      statusOf: (row) => (row.id === 'desk-b' ? 'onlineLan' : 'offline'),
      onConnectMesh,
    },
  ))
  expect(view.getByText('My Meshes')).toBeTruthy()
  expect(view.queryByText('My Devices')).toBeNull()
  expect(view.getByText('2')).toBeTruthy()
  expect(view.getByText('Join New Mesh')).toBeTruthy()
  expect(view.getByTestId('mesh-list')).toHaveStyle({ flexGrow: 0, flexShrink: 1 })
  expect(view.getByText('Home')).toBeTruthy()
  expect(view.getByText("Studio's mesh")).toBeTruthy()
  expect(view.getByText('Online')).toBeTruthy()
  expect(view.getByText('Offline')).toBeTruthy()

  await fireEvent.press(view.getByText('Home'))
  expect(onConnectMesh).toHaveBeenCalledWith(home)
})

it('renames a mesh through the rename sheet', async () => {
  const onRenameMesh = jest.fn()
  const home = mesh('mesh-home', ['desk-a'], { meshName: 'Home' })
  const view = await renderWithTheme(screen(
    [pairing('desk-a', { keyId: 'mesh:desk-a', roomId: 'desk-a', desktopDeviceId: 'desk-a' })],
    jest.fn(),
    {
      meshEnabled: true,
      meshes: [home],
      onRenameMesh,
    },
  ))
  await fireEvent(view.getByRole('button', { name: /Home/ }), 'accessibilityAction', { nativeEvent: { actionName: 'rename' } })
  expect(view.getByText('Rename Mesh')).toBeTruthy()
  await fireEvent.changeText(view.getByPlaceholderText('Mesh Name'), 'My Home Lab')
  await fireEvent.press(view.getByRole('button', { name: 'Rename' }))
  expect(onRenameMesh).toHaveBeenCalledWith(home, 'My Home Lab')
})

it('confirms and forgets a mesh from the mesh card', async () => {
  const onForgetMesh = jest.fn()
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((btn) => btn.style === 'destructive')?.onPress?.()
  })
  const home = mesh('mesh-home', ['desk-a'], { meshName: 'Home' })
  const view = await renderWithTheme(screen(
    [pairing('desk-a', { keyId: 'mesh:desk-a', roomId: 'desk-a', desktopDeviceId: 'desk-a' })],
    jest.fn(),
    {
      meshEnabled: true,
      meshes: [home],
      onForgetMesh,
    },
  ))
  await fireEvent(view.getByRole('button', { name: /Home/ }), 'accessibilityAction', { nativeEvent: { actionName: 'forget' } })
  expect(alertSpy).toHaveBeenCalledWith('Forget Mesh?', 'Remove “Home” from your meshes?', expect.any(Array))
  expect(onForgetMesh).toHaveBeenCalledWith(home)
  alertSpy.mockRestore()
})

it('renders mesh mode copy in Chinese', async () => {
  const studio = mesh('mesh-studio', ['desk-a'], { ownerName: 'Mac Studio' })
  const view = await renderWithTheme(screen(
    [pairing('desk-a', { keyId: 'mesh:desk-a', roomId: 'desk-a', desktopDeviceId: 'desk-a' })],
    jest.fn(),
    {
      meshEnabled: true,
      meshes: [studio],
    },
  ), 'dark', 'zh')
  expect(view.getByText('我的 Mesh')).toBeTruthy()
  expect(view.getByText('加入新 Mesh')).toBeTruthy()
  expect(view.getByText('Mac Studio 的 Mesh')).toBeTruthy()
})
