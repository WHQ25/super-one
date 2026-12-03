import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const warn = vi.hoisted(() => vi.fn())
vi.mock('../logger', () => ({ default: { warn } }))

import { startMainStallMonitor } from './stall-monitor'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'performance'] })
  warn.mockClear()
})
afterEach(() => vi.useRealTimers())

it('logs a blocked event loop and stays quiet otherwise', () => {
  startMainStallMonitor()
  vi.advanceTimersByTime(1000)
  expect(warn).not.toHaveBeenCalled()

  // A synchronous block: the clock moves but the next tick fires late.
  vi.setSystemTime(Date.now())
  const now = performance.now()
  vi.spyOn(performance, 'now').mockReturnValueOnce(now + 250 + 1800)
  vi.advanceTimersByTime(250)
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[stall\] main event loop blocked 18\d\dms$/))
})
