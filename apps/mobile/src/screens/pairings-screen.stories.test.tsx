import { expect, jest, test } from '@jest/globals'
import { renderWithTheme } from '../test-render'
import { PairingsScreen } from './pairings-screen'
import stories, {
  LegacyDevices,
  MeshConnecting,
  MeshConnectingSharedDesktop,
  MeshEmpty,
  MeshPopulated,
  MeshPopulatedDark,
} from './pairings-screen.stories'

jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react')
  const { View } = jest.requireActual<typeof import('react-native')>('react-native')
  return { CameraView: (props: object) => React.createElement(View, { ...props, testID: 'scanner-camera' }) }
})

test('pairings screen stories render mesh and legacy device states', async () => {
  expect(stories.component).toBe(PairingsScreen)

  const populated = await renderWithTheme(<PairingsScreen {...stories.args} {...MeshPopulated} />)
  expect(populated.getByText('My Meshes')).toBeTruthy()
  expect(populated.getByText('Join New Mesh')).toBeTruthy()
  expect(populated.getByText('Home')).toBeTruthy()

  const empty = await renderWithTheme(<PairingsScreen {...stories.args} {...MeshEmpty.args} />)
  expect(empty.queryByText('My Meshes')).toBeNull()
  expect(empty.getByText('Join New Mesh')).toBeTruthy()

  const connecting = await renderWithTheme(<PairingsScreen {...stories.args} {...MeshConnecting.args} />)
  expect(connecting.getByText('Connecting…')).toBeTruthy()

  const shared = await renderWithTheme(<PairingsScreen {...stories.args} {...MeshConnectingSharedDesktop.args} />)
  expect(shared.getAllByText('Connecting…')).toHaveLength(1)
  expect(shared.getAllByText('Connected')).toHaveLength(1)

  const legacy = await renderWithTheme(<PairingsScreen {...stories.args} {...LegacyDevices.args} />)
  expect(legacy.getByText('My Devices')).toBeTruthy()
  expect(legacy.getByText('Pair New Device')).toBeTruthy()

  expect(MeshPopulatedDark.render).toBeDefined()
})
