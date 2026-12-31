import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionRuntime } from '../session/session-runtime'
import { AUTOMATION_MAX_WAIT_MS, DueTimer, isMisfire, type TickWindow } from './scheduler'
import { AutomationService } from './service'
import type { AutomationRecord, AutomationStore } from './store'

const NOW = Date.parse('2026-12-31T00:30:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

describe('isMisfire', () => {
  it('skips a run first seen more than a minute late', () => {
    expect(isMisfire(iso(NOW - 61_000), { now: NOW, previous: Number.NEGATIVE_INFINITY })).toBe(true)
    expect(isMisfire(iso(NOW - 30_000), { now: NOW, previous: Number.NEGATIVE_INFINITY })).toBe(false)
  })

  it('keeps a run deferred since an earlier tick', () => {
    expect(isMisfire(iso(NOW - 120_000), { now: NOW, previous: NOW - 30_000 })).toBe(false)
  })

  it('ignores rows without a valid time', () => {
    expect(isMisfire(undefined, { now: NOW, previous: 0 })).toBe(false)
    expect(isMisfire('not a date', { now: NOW, previous: 0 })).toBe(false)
  })
})

describe('DueTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function setup(nextDue: (after: string) => string | undefined) {
    const ticks: TickWindow[] = []
    const nextDueAfter = vi.fn(nextDue)
    const timer = new DueTimer({ tick: (window) => { ticks.push(window) }, nextDueAfter })
    return { timer, ticks, nextDueAfter }
  }

  it('ticks on start and wakes exactly at the next due time', async () => {
    const { timer, ticks } = setup(() => iso(NOW + 5_000))
    timer.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(ticks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(ticks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(ticks).toHaveLength(2)
    expect(ticks[1]).toEqual({ now: NOW + 5_000, previous: NOW })
    timer.stop()
  })

  it('waits at most the cap when nothing is due', async () => {
    const { timer, ticks } = setup(() => undefined)
    timer.start()
    await vi.advanceTimersByTimeAsync(AUTOMATION_MAX_WAIT_MS - 1)
    expect(ticks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(ticks).toHaveLength(2)
    timer.stop()
  })

  it('asks only for rows after the last tick, so a deferred row does not spin', async () => {
    const { timer, ticks, nextDueAfter } = setup(() => undefined)
    timer.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(nextDueAfter).toHaveBeenLastCalledWith(iso(NOW))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ticks).toHaveLength(1)
    timer.stop()
  })

  it('re-arms on poke and stops cleanly', async () => {
    const nextDue = vi.fn<(after: string) => string | undefined>()
    const { timer, ticks } = setup(nextDue)
    timer.start()
    await vi.advanceTimersByTimeAsync(0)
    const due = iso(NOW + 1_000)
    nextDue.mockImplementation((after) => due > after ? due : undefined)
    timer.poke()
    await vi.advanceTimersByTimeAsync(0)
    expect(ticks).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ticks).toHaveLength(3)
    timer.stop()
    await vi.advanceTimersByTimeAsync(AUTOMATION_MAX_WAIT_MS * 2)
    expect(ticks).toHaveLength(3)
  })
})

describe('AutomationService scheduling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function harness(automation: AutomationRecord, failSend = false) {
    const store = {
      get: () => automation,
      listDue: vi.fn(() => [automation]),
      updateRunStatus: vi.fn(),
      update: vi.fn(),
      clearStaleRunning: () => 0,
      nextRunAfter: () => undefined,
      onChange: () => () => {},
    }
    const sessions = {
      create: vi.fn(() => ({ sessionId: 's1' })),
      sendWithoutLease: vi.fn(async () => {
        if (failSend) throw new Error('usage limit reached')
      }),
      get: () => ({ sessionId: 's1', status: 'idle' }),
      list: () => [],
    }
    const service = new AutomationService({
      store: store as unknown as AutomationStore,
      sessions: sessions as unknown as SessionRuntime,
      resolveProjectPath: () => '/tmp/repo',
      log: { info: () => {}, error: () => {} },
    })
    return { service, store, sessions }
  }

  const oneTime = (runAt: string): AutomationRecord => ({
    id: 'once',
    projectId: 'p1',
    projectPath: '/tmp/repo',
    name: 'Quota check',
    prompt: 'Check quota.',
    schedule: { type: 'one-time', runAt },
    agentConfig: { type: 'claude' },
    enabled: true,
    nextRunAt: runAt,
    createdAt: '',
    updatedAt: '',
  })

  it('switches a failed one-time run off instead of retrying it', async () => {
    const { service, store, sessions } = harness(oneTime(iso(NOW - 5_000)), true)
    store.listDue.mockReturnValue([])
    service.start()
    expect(await service.runNow('once')).toEqual({ sessionId: 's1', status: 'error' })
    service.stop()
    expect(store.updateRunStatus).toHaveBeenLastCalledWith('once', 'error', 's1', null)
    expect(store.update).toHaveBeenCalledWith('once', { enabled: false })
    expect(sessions.create).toHaveBeenCalledTimes(1)
  })

  it('skips a run missed while the scheduler was not running', async () => {
    const { service, store, sessions } = harness(oneTime(iso(NOW - 10 * 60_000)))
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    service.stop()
    expect(sessions.create).not.toHaveBeenCalled()
    expect(store.updateRunStatus).toHaveBeenCalledWith('once', 'skipped', undefined, null)
    expect(store.update).toHaveBeenCalledWith('once', { enabled: false })
  })
})
