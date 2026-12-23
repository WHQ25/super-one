import type { ReactElement } from 'react'
import { beforeAll, expect, jest, test } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import { MobileThemeProvider } from '../theme/context'
import { ModelPicker } from './model-picker'

function renderPicker(node: ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 844 },
      insets: { top: 47, left: 0, right: 0, bottom: 34 },
    }}>
      <MobileThemeProvider colorScheme="dark" locale="en">
        {node}
      </MobileThemeProvider>
    </SafeAreaProvider>,
  )
}

beforeAll(() => {
  const measure = View.prototype.measureInWindow as jest.Mock<typeof View.prototype.measureInWindow>
  measure.mockImplementation((callback: (x: number, y: number, width: number, height: number) => void) => callback(10, 500, 44, 44))
})

const OPTIONS: RemoteHarnessOption[] = [
  { key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude' },
  { key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex' },
  { key: 'acp-grok:grok-build', provider: 'acp-grok', acpAgentId: 'grok-build', label: 'Grok' },
]

test('expands handoff harness list, marks current harness, and selects a target', async () => {
  const onSelect = jest.fn()
  await renderPicker(
    <ModelPicker
      compact
      harness="claude"
      models={[{ id: 'sonnet', name: 'Sonnet', description: '' }]}
      model="sonnet"
      onModel={() => {}}
      efforts={[]}
      effort=""
      onEffort={() => {}}
      handoff={{ options: OPTIONS, activeKey: 'claude', onSelect }}
    />,
  )

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Model: Sonnet/ })) })
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Hand Off to New Session/ })) })

  expect(screen.getByText('Current')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Codex' })) })
  expect(onSelect).toHaveBeenCalledWith(OPTIONS[1])
})

test('disables handoff entry when busy', async () => {
  await renderPicker(
    <ModelPicker
      compact
      harness="claude"
      models={[{ id: 'sonnet', name: 'Sonnet', description: '' }]}
      model="sonnet"
      onModel={() => {}}
      efforts={[]}
      effort=""
      onEffort={() => {}}
      handoff={{
        options: OPTIONS,
        activeKey: 'claude',
        disabledReason: 'Wait until this session is idle to hand off',
        onSelect: () => {},
      }}
    />,
  )

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Model: Sonnet/ })) })
  expect(screen.getByRole('button', { name: 'Hand Off to New Session' }).props.accessibilityState.disabled).toBe(true)
  expect(screen.getByText('Wait until this session is idle to hand off')).toBeTruthy()
})

test('disables handoff entry when already continued', async () => {
  await renderPicker(
    <ModelPicker
      compact
      harness="claude"
      models={[{ id: 'sonnet', name: 'Sonnet', description: '' }]}
      model="sonnet"
      onModel={() => {}}
      efforts={[]}
      effort=""
      onEffort={() => {}}
      handoff={{
        options: OPTIONS,
        activeKey: 'claude',
        disabledReason: 'Already handed off to a new session',
        onSelect: () => {},
      }}
    />,
  )

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Model: Sonnet/ })) })
  expect(screen.getByRole('button', { name: 'Hand Off to New Session' }).props.accessibilityState.disabled).toBe(true)
  expect(screen.getByText('Already handed off to a new session')).toBeTruthy()
})
