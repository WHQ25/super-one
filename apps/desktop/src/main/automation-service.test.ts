import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '@superone/shared/agent-types'

const db = vi.hoisted(() => ({
  due: [] as Automation[],
  listDueAutomations: vi.fn(() => db.due),
  updateAutomationRunStatus: vi.fn(),
  updateAutomation: vi.fn(),
  recordAutomationFailure: vi.fn(() => 1),
  resetAutomationFailures: vi.fn(),
  getAutomation: vi.fn(),
  computeNextRunAt: vi.fn(() => '2099-01-01T00:00:00.000Z'),
  clearStaleRunningAutomations: vi.fn(() => 0),
  refreshAllNextRunAt: vi.fn(),
}))
vi.mock('./db/db-automations', () => db)
vi.mock('./logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { AutomationService, BOT_ROUTINE_MAX_FAILURES } from './automation-service'
import type { BotRoutineRunner } from './bots/bot-routines'
import type { AwakeClock } from './awake-clock'

const routine: Automation = {
  id: 'r1', name: 'Nightly', prompt: 'Check CI', agentConfig: { type: 'claude' }, schedule: { type: 'recurring', cron: '0 * * * *' },
  projectPath: '/bots/b1', enabled: true, botId: 'b1', runTarget: 'isolated', createdAt: '', updatedAt: '',
}

function setup(opts: { mayStart?: boolean; awake?: boolean; slept?: boolean } = {}) {
  const run = vi.fn<BotRoutineRunner['run']>()
  const runner = { mayStart: vi.fn(() => opts.mayStart ?? true), run } as unknown as BotRoutineRunner
  const clock = { isFullyAwake: vi.fn(async () => opts.awake ?? true), sleptSince: vi.fn(() => opts.slept ?? false) } as unknown as AwakeClock
  const service = new AutomationService()
  service.setAgentService({} as never)
  service.setBotRoutines(runner, clock)
  return { service, run, runner, clock }
}

beforeEach(() => {
  vi.clearAllMocks()
  db.due = [routine]
  db.recordAutomationFailure.mockReturnValue(1)
})

describe('bot routines in the scheduler', () => {
  it('waits while bots are off, the bot is paused, or the machine is not fully awake', async () => {
    const off = setup({ mayStart: false })
    await off.service.checkDue()
    expect(off.run).not.toHaveBeenCalled()
    const asleep = setup({ awake: false })
    await asleep.service.checkDue()
    expect(asleep.run).not.toHaveBeenCalled()
    expect(db.updateAutomationRunStatus).not.toHaveBeenCalled()
  })

  it('records a completed run and clears the failure count', async () => {
    const { service, run } = setup()
    run.mockResolvedValue({ status: 'completed', sessionId: 's1' })
    expect(await service.runNow('r1').catch(() => null)).toBeNull()
    db.getAutomation.mockReturnValue(routine)
    expect(await service.runNow('r1')).toEqual({ status: 'completed', sessionId: 's1' })
    expect(db.resetAutomationFailures).toHaveBeenCalledWith('r1')
    expect(db.updateAutomationRunStatus).toHaveBeenLastCalledWith('r1', 'completed', 's1', '2099-01-01T00:00:00.000Z')
  })

  it('skips a Home Thread routine that is not free, without queuing it', async () => {
    const { service, run } = setup()
    db.getAutomation.mockReturnValue({ ...routine, runTarget: 'home' })
    run.mockResolvedValue({ status: 'skipped', reason: 'busy' })
    expect(await service.runNow('r1')).toEqual({ status: 'skipped' })
    expect(db.updateAutomationRunStatus).toHaveBeenLastCalledWith('r1', 'skipped', undefined, '2099-01-01T00:00:00.000Z')
    expect(db.recordAutomationFailure).not.toHaveBeenCalled()
  })

  it('never overlaps a routine with itself', async () => {
    const { service, run } = setup()
    let finish!: () => void
    run.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ status: 'completed' }) }))
    await service.checkDue()
    await service.checkDue()
    expect(run).toHaveBeenCalledTimes(1)
    finish()
  })

  it('counts failures and switches the routine off at ten', async () => {
    const { service, run } = setup()
    db.getAutomation.mockReturnValue(routine)
    run.mockResolvedValue({ status: 'error', error: 'boom' })
    expect(await service.runNow('r1')).toEqual({ status: 'error' })
    expect(db.updateAutomation).not.toHaveBeenCalled()
    db.recordAutomationFailure.mockReturnValue(BOT_ROUTINE_MAX_FAILURES)
    await service.runNow('r1')
    expect(db.updateAutomation).toHaveBeenCalledWith('r1', { enabled: false })
  })

  it('retries a run cut short by sleep instead of counting it', async () => {
    const { service, run } = setup({ slept: true })
    db.getAutomation.mockReturnValue(routine)
    run.mockRejectedValue(new Error('stream closed'))
    await service.runNow('r1')
    expect(db.recordAutomationFailure).not.toHaveBeenCalled()
    const next = db.updateAutomationRunStatus.mock.calls.at(-1)![3] as string
    expect(new Date(next).getTime() - Date.now()).toBeLessThan(5 * 60_000)
  })

  it('disables a one-time automation once all scheduled times complete', async () => {
    const oneTime: Automation = {
      id: 'once-1',
      name: 'Once',
      prompt: 'Run once',
      agentConfig: { type: 'acp', acpAgentId: 'grok-build' },
      schedule: { type: 'one-time', runAt: '2026-12-13T20:00:00.000Z' },
      projectPath: '/proj',
      enabled: true,
      createdAt: '',
      updatedAt: '',
    }
    db.getAutomation.mockReturnValue(oneTime)
    db.computeNextRunAt.mockReturnValue(undefined as never)
    const service = new AutomationService()
    const listeners = new Set<(event: unknown) => void>()
    service.setAgentService({
      addEventSubscriber: (cb: (event: unknown) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      runAutomationSession: vi.fn(async (_path: string, opts: { onSessionCreated?: (sid: string) => void }) => {
        opts.onSessionCreated?.('sid-once-1')
        for (const cb of listeners) cb({ type: 'message_complete', sessionId: 'sid-once-1', projectPath: '/proj' })
        return { sessionId: 'sid-once-1', completed: true }
      }),
    } as never)

    const result = await service.runNow('once-1')
    expect(result).toEqual({ status: 'completed', sessionId: 'sid-once-1' })
    expect(db.updateAutomationRunStatus).toHaveBeenCalledWith('once-1', 'completed', 'sid-once-1', null)
    expect(db.updateAutomation).toHaveBeenCalledWith('once-1', { enabled: false })
  })
})
