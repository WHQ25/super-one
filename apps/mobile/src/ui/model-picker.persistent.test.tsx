import { useState, type ReactElement } from 'react'
import { beforeAll, expect, jest, test } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { MobileThemeProvider } from '../theme/context'
import { ModelPicker } from './model-picker'

function renderPicker(node: ReactElement, colorScheme: 'light' | 'dark' = 'dark') {
  return render(
    <SafeAreaProvider initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 844 },
      insets: { top: 47, left: 0, right: 0, bottom: 34 },
    }}>
      <MobileThemeProvider colorScheme={colorScheme} locale="en">
        {node}
      </MobileThemeProvider>
    </SafeAreaProvider>,
  )
}

beforeAll(() => {
  const measure = View.prototype.measureInWindow as jest.Mock<typeof View.prototype.measureInWindow>
  measure.mockImplementation((callback: (x: number, y: number, width: number, height: number) => void) => callback(10, 500, 44, 44))
})

const EFFORTS = [
  { value: 'low', label: 'Low', description: 'Quick answers' },
  { value: 'high', label: 'High', description: 'Deeper reasoning' },
  { value: 'ultra', label: 'Ultra', description: 'Maximum reasoning' },
  { value: 'persistent', label: 'Persistent', description: 'Allow more time for long tasks' },
]

function Picker({
  initial = 'low',
  goalActive = false,
  efforts = EFFORTS,
  onEffortChange,
}: {
  initial?: string
  goalActive?: boolean
  efforts?: typeof EFFORTS
  onEffortChange?: (value: string) => void
}) {
  const [effort, setEffort] = useState(initial)
  return (
    <ModelPicker
      compact
      harness="codex"
      models={[{ id: 'astra', name: 'Astra', description: '', defaultReasoningEffort: 'high' }]}
      model="astra"
      onModel={() => {}}
      efforts={efforts}
      effort={effort}
      goalActive={goalActive}
      onEffort={(value) => {
        onEffortChange?.(value)
        setEffort(value)
      }}
    />
  )
}

test('keeps Persistent out of the slider, toggles via button, and restores previous effort after reopening', async () => {
  await renderPicker(<Picker />)
  const trigger = screen.getByRole('button', { name: /Model: Astra, Low/ })
  await act(async () => { fireEvent.press(trigger) })

  const slider = screen.getByRole('adjustable', { name: 'Effort' })
  expect(slider.props.accessibilityValue).toEqual({ min: 0, max: 2, now: 0, text: 'Low' })

  const toggle = screen.getByRole('checkbox', { name: 'Persistent' })
  expect(toggle.props.accessibilityState.checked).toBe(false)
  await act(async () => { fireEvent.press(toggle) })

  expect(screen.getByRole('checkbox', { name: 'Persistent' }).props.accessibilityState.checked).toBe(true)
  expect(screen.queryByRole('adjustable', { name: 'Effort' })).toBeNull()
  expect(screen.getByText('Allow more time for long tasks')).toBeTruthy()

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Close Models' })) })
  expect(screen.getByRole('button', { name: /Model: Astra, Persistent/ })).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Model: Astra, Persistent/ })) })
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Low' })) })

  expect(screen.getByRole('adjustable', { name: 'Effort' }).props.accessibilityValue).toEqual({ min: 0, max: 2, now: 0, text: 'Low' })
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Close Models' })) })
  expect(screen.getByRole('button', { name: /Model: Astra, Low/ })).toBeTruthy()
})

test('restores the model default effort when opening an already Persistent session', async () => {
  await renderPicker(<Picker initial="persistent" />)
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Model: Astra, Persistent/ })) })
  await act(async () => { fireEvent.press(screen.getByRole('checkbox', { name: 'Persistent' })) })

  expect(screen.getByRole('adjustable', { name: 'Effort' }).props.accessibilityValue).toEqual({ min: 0, max: 2, now: 1, text: 'High' })
})

test('hides Persistent and falls back display when a goal is active', async () => {
  await renderPicker(<Picker initial="persistent" goalActive />)
  const trigger = screen.getByRole('button', { name: /Model: Astra, High/ })
  await act(async () => { fireEvent.press(trigger) })

  expect(screen.queryByRole('checkbox', { name: 'Persistent' })).toBeNull()
  expect(screen.getByRole('adjustable', { name: 'Effort' }).props.accessibilityValue).toEqual({ min: 0, max: 2, now: 1, text: 'High' })
})

test('keeps the Persistent button available when only one regular effort exists', async () => {
  const onEffortChange = jest.fn()
  await renderPicker(
    <Picker
      initial="high"
      efforts={[
        { value: 'high', label: 'High', description: 'Deeper reasoning' },
        { value: 'persistent', label: 'Persistent', description: 'Allow more time for long tasks' },
      ]}
      onEffortChange={onEffortChange}
    />,
  )
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Model: Astra, High/ })) })
  expect(screen.queryByRole('adjustable', { name: 'Effort' })).toBeNull()
  await act(async () => { fireEvent.press(screen.getByRole('checkbox', { name: 'Persistent' })) })
  expect(onEffortChange).toHaveBeenCalledWith('persistent')
})

test('applies glow styles for Ultra and Persistent labels', async () => {
  await renderPicker(<Picker initial="ultra" />)
  const ultraLabel = screen.getByText('Ultra')
  expect(ultraLabel.props.style).toEqual(expect.arrayContaining([
    expect.objectContaining({ color: 'rgb(167, 139, 250)' }),
  ]))

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: /Model: Astra, Ultra/ })) })
  await act(async () => { fireEvent.press(screen.getByRole('checkbox', { name: 'Persistent' })) })
  const menuPersistent = screen.getByText('Persistent')
  const menuFlat = Array.isArray(menuPersistent.props.style) ? Object.assign({}, ...menuPersistent.props.style) : menuPersistent.props.style
  expect(menuFlat.color).toBe('rgb(206, 116, 250)')

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Close Models' })) })
  const triggerPersistent = screen.getByText('Persistent')
  const triggerFlat = Array.isArray(triggerPersistent.props.style) ? Object.assign({}, ...triggerPersistent.props.style) : triggerPersistent.props.style
  expect(triggerFlat.color).toBe('rgb(206, 116, 250)')
})
