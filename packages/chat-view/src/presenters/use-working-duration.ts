import { useEffect, useState } from 'react'

/**
 * Milliseconds elapsed since `since`, ticking once a second while `since` is set
 * and `paused` is false. Returns 0 when there is nothing to time. Every "working
 * for …" label shares this so the cadence and the parsing of the timestamp stay
 * identical across surfaces.
 */
export function useWorkingDuration(since: string | number | undefined | null, paused = false): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (since === undefined || since === null || paused) return
    const tick = () => setNow(Date.now())
    tick()
    const interval = setInterval(tick, 1000)
    return () => clearInterval(interval)
  }, [paused, since])
  const parsed = typeof since === 'string' ? new Date(since).getTime() : since
  return parsed !== undefined && parsed !== null && Number.isFinite(parsed) ? Math.max(0, now - parsed) : 0
}

/**
 * Whole seconds a tool call has been running, counted from its block's
 * `startedAt` — stamped once when the call opened and kept with the session —
 * so remounting the row (switching sessions, a virtualized row scrolling back)
 * does not restart the count. A call without a stamp counts from mount, offset
 * by any duration the provider already recorded. Returns 0 while not running.
 */
export function useRunningSeconds(startedAt: number | undefined, running: boolean, recordedSeconds = 0): number {
  const [mountStart] = useState(() => Date.now() - recordedSeconds * 1000)
  return Math.floor(useWorkingDuration(running ? (startedAt ?? mountStart) : null) / 1000)
}
