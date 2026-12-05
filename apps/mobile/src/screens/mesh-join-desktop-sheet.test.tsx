import { expect, it, jest } from '@jest/globals'
import { userEvent } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import { MeshJoinDesktopSheet } from './mesh-join-desktop-sheet'
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }))

const desktops = [{ key: 'd1', name: 'Office Mac' }, { key: 'd2', name: 'Studio' }]
it('sends the picked desktop and the six-digit code only once both are given', async () => {
  const onSubmit = jest.fn()
  const view = await renderWithTheme(<MeshJoinDesktopSheet desktops={desktops} onSubmit={onSubmit} onDismiss={() => {}} />)
  const user = userEvent.setup()
  const join = view.getByRole('button', { name: 'Join' })
  expect(join.props.accessibilityState.disabled).toBe(true)
  await user.press(view.getByRole('radio', { name: 'Studio' }))
  await user.type(view.getByTestId('mesh-join-desktop-code'), '12a3456')
  await user.press(view.getByRole('button', { name: 'Join' }))
  expect(onSubmit).toHaveBeenCalledWith('d2', '123456')
})
it('shows the refusal in Chinese and disables Join while sending', async () => {
  const view = await renderWithTheme(<MeshJoinDesktopSheet desktops={desktops.slice(0, 1)} busy error="Only a mesh admin phone can join a desktop to another mesh."
    onSubmit={() => {}} onDismiss={() => {}} />, 'light', 'zh')
  expect(view.getByText('只有 Mesh 管理员手机才能让桌面加入另一个 Mesh。')).toBeTruthy()
  expect(view.getByRole('button', { name: '发送中…' }).props.accessibilityState.disabled).toBe(true)
})
