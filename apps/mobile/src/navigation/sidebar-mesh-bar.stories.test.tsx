import { expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import type * as menuHost from '../ui/menu-host'
import { SidebarMeshBar } from './sidebar-mesh-bar'
import stories, { OneMesh, SeveralMeshes } from './sidebar-mesh-bar.stories'

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}))
jest.mock('../ui/menu-host', () => {
  const actual = jest.requireActual<typeof menuHost>('../ui/menu-host')
  return {
    ...actual,
    useMenuHost: () => ({
      ...actual.useMenuHost(),
      measure: (_ref: unknown, done: (rect: { x: number; y: number; width: number; height: number }) => void) => done({ x: 16, y: 80, width: 140, height: 34 }),
    }),
  }
})

test('several meshes open a menu and the current one is not selected again', async () => {
  const onSelect = jest.fn()
  await renderWithTheme(<SidebarMeshBar {...stories.args} {...SeveralMeshes} onSelect={onSelect} />)
  await act(async () => { fireEvent.press(screen.getByTestId('sidebar-focus-title')) })
  expect(screen.getByLabelText('Offline')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getAllByText('Home').at(-1)!) })
  expect(onSelect).not.toHaveBeenCalled()
})

test('a single mesh is plain text', async () => {
  await renderWithTheme(<SidebarMeshBar {...stories.args} {...OneMesh.args} />)
  expect(screen.getByText('Home')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})
