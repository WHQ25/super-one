import { expect, jest, test } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { MobileThemeProvider } from '../theme/context'
import * as menuHost from '../ui/menu-host'
import { Text } from '../ui/text'
import { SidebarFocusBar, type SidebarFocusBarProps } from './sidebar-focus-bar'

jest.mock('../ui/menu-host', () => {
  const actual = jest.requireActual<typeof menuHost>('../ui/menu-host')
  return {
    ...actual,
    useMenuHost: () => {
      const host = actual.useMenuHost()
      return {
        ...host,
        measure: (_ref: unknown, done: (rect: { x: number; y: number; width: number; height: number }) => void) => {
          done({ x: 16, y: 80, width: 140, height: 34 })
        },
      }
    },
  }
})

function renderBar(props: SidebarFocusBarProps) {
  return render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
      <MobileThemeProvider colorScheme="dark" locale="en">
        <SidebarFocusBar {...props} />
      </MobileThemeProvider>
    </SafeAreaProvider>,
  )
}

test('steps back on tap and opens ancestor levels menu on long-press', async () => {
  const onBack = jest.fn()
  const onSelectEnv = jest.fn()
  const onExit = jest.fn()
  await renderBar({
    title: 'app',
    onBack,
    backLabel: 'Linux Box',
    siblings: [{ id: 'app', label: 'app', current: true, onSelect: () => {} }],
    levels: [
      { id: 'environment', label: 'Linux Box', onSelect: onSelectEnv },
      { id: 'root', label: 'Exit focus', onSelect: onExit },
    ],
  })

  await act(async () => { fireEvent.press(screen.getByTestId('sidebar-focus-back')) })
  expect(onBack).toHaveBeenCalledTimes(1)

  await act(async () => { fireEvent(screen.getByTestId('sidebar-focus-back'), 'longPress') })
  expect(screen.getByText('Linux Box')).toBeTruthy()
  expect(screen.getByText('Exit Focus')).toBeTruthy()

  await act(async () => { fireEvent.press(screen.getByText('Exit Focus')) })
  expect(onExit).toHaveBeenCalledTimes(1)
})

test('switches sibling targets via anchored menu and exposes add-project action', async () => {
  const onSelectApi = jest.fn()
  const onAddProject = jest.fn()
  await renderBar({
    title: 'app',
    menuLabel: 'Switch project',
    siblings: [
      { id: 'app', label: 'app', current: true, onSelect: () => {} },
      { id: 'api', label: 'api', current: false, onSelect: onSelectApi },
    ],
    levels: [{ id: 'root', label: 'Exit focus', onSelect: () => {} }],
    onAddProject,
    actions: <Text testID="custom-action">Act</Text>,
  })

  expect(screen.getByTestId('custom-action')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByTestId('sidebar-focus-title')) })
  expect(screen.getByText('api')).toBeTruthy()
  expect(screen.getByText('Add Project')).toBeTruthy()

  await act(async () => { fireEvent.press(screen.getByText('api')) })
  expect(onSelectApi).toHaveBeenCalledTimes(1)
})

test('opens current session on title tap and opens sibling menu via separate chevron', async () => {
  const onOpenCurrent = jest.fn()
  const onSelectOther = jest.fn()
  await renderBar({
    title: 'Parent thread',
    menuLabel: 'Switch session',
    onOpenCurrent,
    siblings: [
      { id: 's1', label: 'Parent thread', current: true, onSelect: () => {} },
      { id: 's2', label: 'Second parent', current: false, onSelect: onSelectOther },
    ],
    levels: [{ id: 'root', label: 'Exit focus', onSelect: () => {} }],
  })

  await act(async () => { fireEvent.press(screen.getByTestId('sidebar-focus-title')) })
  expect(onOpenCurrent).toHaveBeenCalledTimes(1)

  await act(async () => { fireEvent.press(screen.getByTestId('sidebar-focus-switch')) })
  expect(screen.getByText('Second parent')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByText('Second parent')) })
  expect(onSelectOther).toHaveBeenCalledTimes(1)
})
