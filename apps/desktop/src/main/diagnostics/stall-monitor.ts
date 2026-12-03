import log from '../logger'

const TICK_MS = 250
const REPORT_MS = 500

/**
 * Logs when the main-process event loop is blocked. A blocked main process also
 * stops input from reaching every window, so UI freezes show up here first.
 * One timer comparison per tick; nothing is written unless a stall happens.
 */
export function startMainStallMonitor(): void {
  let expected = performance.now() + TICK_MS
  setInterval(() => {
    const now = performance.now()
    const lag = now - expected
    if (lag >= REPORT_MS) log.warn(`[stall] main event loop blocked ${Math.round(lag)}ms`)
    expected = now + TICK_MS
  }, TICK_MS).unref()
}
