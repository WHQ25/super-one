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
      <output data-testid="hourly-cron">{schedule.cron}</output>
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

describe('SchedulePicker clearing to manual', () => {
  it('does not render a manual preset button', () => {
    render(
      <SchedulePicker
        value={{ type: 'recurring', preset: 'daily', cron: '0 9 * * *', timeOfDay: '09:00' }}
        onChange={() => {}}
      />,
    )
    expect(screen.queryByRole('button', { name: 'manual' })).not.toBeInTheDocument()
  })

  it('switches to manual when deleting the last item in once, hourly, daily, weekly, monthly, or custom cron', () => {
    const cases: Array<{ initial: AutomationSchedule; setup?: () => void }> = [
      { initial: { type: 'one-time', runAt: new Date(2026, 5, 15, 9, 0, 0, 0).toISOString() } },
      { initial: { type: 'recurring', preset: 'hourly', cron: '0 * * * *', minuteOfHour: 0 } },
      { initial: { type: 'recurring', preset: 'daily', cron: '0 9 * * *', timeOfDay: '09:00' } },
      { initial: { type: 'recurring', preset: 'weekly', cron: '0 9 * * 1', dayOfWeek: [1], timeOfDay: '09:00' } },
      { initial: { type: 'recurring', preset: 'monthly', cron: '0 9 1 * *', dayOfMonth: [1], timeOfDay: '09:00' } },
      { initial: { type: 'recurring', preset: 'custom', cron: '0 9 * * *' } },
    ]

    for (const { initial } of cases) {
      let latest: AutomationSchedule = initial
      const { unmount } = render(<SchedulePicker value={initial} onChange={(next) => { latest = next }} />)
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      expect(latest).toEqual({ type: 'manual' })
      unmount()
    }
  })

  it('keeps the other hourly time after editing across its position and blurring', () => {
    render(<Harness initial={{ type: 'recurring', preset: 'hourly', cron: '0,30 * * * *', minutesOfHour: [0, 30] }} />)
    const input = screen.getAllByLabelText('MM:SS')[0]!
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '45:00' } })
    fireEvent.blur(input)
    expect(screen.getByTestId('hourly-cron')).toHaveTextContent('30,45 * * * *')
  })

  it('edits hourly schedule in MM:SS format with partial edit preserved and commits 6-field cron for seconds', () => {
    function Harness() {
      const [schedule, setSchedule] = useState<AutomationSchedule>({
        type: 'recurring',
        preset: 'hourly',
        cron: '15 * * * *',
        minuteOfHour: 15,
      })
      return (
        <>
          <SchedulePicker value={schedule} onChange={setSchedule} />
          <div data-testid="cron">{schedule.cron}</div>
          <div data-testid="times">{(schedule.timesOfDay ?? []).join(',')}</div>
        </>
      )
    }

    render(<Harness />)
    const input = screen.getByLabelText('MM:SS') as HTMLInputElement
    expect(input.value).toBe('15:00')

    fireEvent.change(input, { target: { value: '15:3' } })
    expect(input.value).toBe('15:3')
    expect(screen.getByTestId('cron')).toHaveTextContent('15 * * * *')

    fireEvent.change(input, { target: { value: '15:30' } })
    expect(input.value).toBe('15:30')
    expect(screen.getByTestId('cron')).toHaveTextContent('30 15 * * * *')
    expect(screen.getByTestId('times')).toHaveTextContent('15:30')
  })
})
