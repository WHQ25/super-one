import { describe, expect, it, vi } from 'vitest'
import type { AutomationSchedule } from '@superone/shared/agent-types'

vi.mock('croner', () => ({
  Cron: class {
    constructor(private expr: string) {}
    nextRun() {
      if (this.expr === '0 14 15 * *') return new Date('2026-05-15T14:00:00.000Z')
      if (this.expr === '30 18 1 * *') return new Date('2026-05-01T18:30:00.000Z')
      return new Date('2026-05-01T09:00:00.000Z')
    }
    nextRuns(count: number) {
      return [this.nextRun()].slice(0, count)
    }
  },
}))

import { computeNextRunAt, computeNextRuns } from './schedule'

describe('computeNextRunAt (runtime shared)', () => {
  it('returns runAt for one-time schedule', () => {
    const schedule: AutomationSchedule = { type: 'one-time', runAt: '2026-05-01T09:00:00.000Z' }
    expect(computeNextRunAt(schedule)).toBe('2026-05-01T09:00:00.000Z')
  })

  it('returns undefined for one-time without runAt', () => {
    const schedule: AutomationSchedule = { type: 'one-time' }
    expect(computeNextRunAt(schedule)).toBeUndefined()
  })

  it('uses croner for recurring schedule', () => {
    const schedule: AutomationSchedule = { type: 'recurring', cron: '0 9 * * *' }
    expect(computeNextRunAt(schedule)).toBe('2026-05-01T09:00:00.000Z')
  })

  it('merges multiple crons and picks the earliest next run', () => {
    const schedule: AutomationSchedule = {
      type: 'recurring',
      cron: '0 14 15 * *',
      crons: ['0 14 15 * *', '30 18 1 * *', '0 9 1 * *'],
    }
    expect(computeNextRunAt(schedule)).toBe('2026-05-01T09:00:00.000Z')
    expect(computeNextRuns(schedule, 3).map((d) => d.toISOString())).toEqual([
      '2026-05-01T09:00:00.000Z',
      '2026-05-01T18:30:00.000Z',
      '2026-05-15T14:00:00.000Z',
    ])
  })

  it('advances across multiple one-time runAts and stops after the last one', () => {
    const schedule: AutomationSchedule = {
      type: 'one-time',
      runAt: '2026-05-01T09:00:00.000Z',
      runAts: ['2026-05-01T09:00:00.000Z', '2026-05-02T14:30:00.000Z'],
    }
    expect(computeNextRunAt(schedule, new Date('2026-05-01T09:00:00.000Z'))).toBe('2026-05-02T14:30:00.000Z')
    expect(computeNextRunAt(schedule, new Date('2026-05-02T14:30:00.000Z'))).toBeUndefined()
    expect(computeNextRuns(schedule, 3, new Date('2026-05-01T00:00:00.000Z')).map((d) => d.toISOString())).toEqual([
      '2026-05-01T09:00:00.000Z',
      '2026-05-02T14:30:00.000Z',
    ])
  })

  it('returns undefined for recurring without cron', () => {
    const schedule: AutomationSchedule = { type: 'recurring' }
    expect(computeNextRunAt(schedule)).toBeUndefined()
  })
})
