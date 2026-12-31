export const AUTOMATION_MAX_WAIT_MS = 60_000
export const AUTOMATION_MISFIRE_MS = 60_000

export interface TickWindow {
  now: number
  previous: number
}

export function isMisfire(nextRunAt: string | undefined, window: TickWindow): boolean {
  const due = nextRunAt ? Date.parse(nextRunAt) : Number.NaN
  // An earlier scan may have deferred this run while its bot or project was unavailable.
  return Number.isFinite(due) && due > window.previous && window.now - due > AUTOMATION_MISFIRE_MS
}

export function createChangeSignal(): { emit: () => void; subscribe: (listener: () => void) => () => void } {
  const listeners = new Set<() => void>()
  return {
    emit: () => {
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export interface DueTimerOptions {
  tick: (window: TickWindow) => void | Promise<void>
  nextDueAfter: (afterIso: string) => string | null | undefined
  maxWaitMs?: number
  onError?: (err: unknown) => void
}

export class DueTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  private active = false
  private ticking = false
  private pending = false
  private lastTickAt = Number.NEGATIVE_INFINITY
  private readonly maxWaitMs: number

  constructor(private readonly opts: DueTimerOptions) {
    this.maxWaitMs = opts.maxWaitMs ?? AUTOMATION_MAX_WAIT_MS
  }

  start(): void {
    if (this.active) return
    this.active = true
    this.lastTickAt = Number.NEGATIVE_INFINITY
    if (this.ticking) this.pending = true
    else void this.fire()
  }

  stop(): void {
    this.active = false
    this.pending = false
    this.clear()
  }

  poke(): void {
    if (!this.active || this.pending) return
    this.pending = true
    if (!this.ticking) this.schedule(0)
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private arm(): void {
    let delay = this.maxWaitMs
    try {
      const after = new Date(Math.min(this.lastTickAt, Date.now())).toISOString()
      const next = Date.parse(this.opts.nextDueAfter(after) ?? '')
      if (Number.isFinite(next)) delay = Math.min(Math.max(next - Date.now(), 0), this.maxWaitMs)
    } catch (err) {
      this.opts.onError?.(err)
    }
    this.schedule(delay)
  }

  private schedule(delay: number): void {
    this.clear()
    this.timer = setTimeout(() => void this.fire(), delay)
    this.timer.unref?.()
  }

  private async fire(): Promise<void> {
    if (!this.active) return
    this.clear()
    this.pending = false
    this.ticking = true
    const window = { now: Date.now(), previous: this.lastTickAt }
    this.lastTickAt = window.now
    try {
      await this.opts.tick(window)
    } catch (err) {
      this.opts.onError?.(err)
    } finally {
      this.ticking = false
    }
    if (!this.active) return
    if (this.pending) this.schedule(0)
    else this.arm()
  }
}
