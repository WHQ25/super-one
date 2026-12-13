/** @vitest-environment jsdom */
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AutomationSchedule } from '@superone/shared/agent-types'
import { SchedulePicker } from './SchedulePicker'

function Harness({ initial }: { initial: AutomationSchedule }) {
  const [schedule, setSchedule] = useState(initial)
  return (
    <>
      <SchedulePicker value={schedule} onChange={setSchedule} />
      <output data-testid="run-at">{schedule.runAt}</output>
    </>
  )
}

describe('SchedulePicker one-time time', () => {
  it('keeps a partial edit instead of snapping back to the saved clock time', () => {
    const start = new Date(2026, 5, 15, 9, 0, 0, 0)
    render(<Harness initial={{ type: 'one-time', runAt: start.toISOString() }} />)
    const input = screen.getByRole('textbox', { name: 'HH:MM' })
    expect(input).toHaveValue('09:00')

    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '09:0' } })
    expect(input).toHaveValue('09:0')
    expect(screen.getByTestId('run-at')).toHaveTextContent(start.toISOString())

    fireEvent.change(input, { target: { value: '14:3' } })
    expect(input).toHaveValue('14:3')
    expect(screen.getByTestId('run-at')).toHaveTextContent(start.toISOString())

    fireEvent.blur(input)
    expect(input).toHaveValue('14:03')
    const committed = new Date(screen.getByTestId('run-at').textContent ?? '')
    expect(committed.getFullYear()).toBe(2026)
    expect(committed.getMonth()).toBe(5)
    expect(committed.getDate()).toBe(15)
    expect(committed.getHours()).toBe(14)
    expect(committed.getMinutes()).toBe(3)
  })

  it('commits a finished HH:MM as soon as it is typed', () => {
    const start = new Date(2026, 5, 15, 9, 0, 0, 0)
    render(<Harness initial={{ type: 'one-time', runAt: start.toISOString() }} />)
    const input = screen.getByRole('textbox', { name: 'HH:MM' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '18:45' } })
    expect(input).toHaveValue('18:45')
    const committed = new Date(screen.getByTestId('run-at').textContent ?? '')
    expect(committed.getHours()).toBe(18)
    expect(committed.getMinutes()).toBe(45)
    expect(committed.getDate()).toBe(15)
  })
})
