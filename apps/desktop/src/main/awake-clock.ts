/**
 * Whether the machine is really awake (docs/features/bots.md §Sleep). macOS
 * wakes briefly with the lid closed (Dark Wake); scheduled bot work starts only
 * in a full wake, two minutes after it began. Gaps between heartbeats are
 * counted as sleep, so a run cut short by sleep can be told apart from one
 * that failed.
 *
 * No Electron import: the platform probe is injected.
 */

import { execFile } from 'node:child_process'

export const AWAKE_HEARTBEAT_MS = 15_000
/** A heartbeat gap this much longer than the interval is sleep. */
const SLEEP_GAP_FACTOR = 3
export const AWAKE_SETTLE_MS = 2 * 60_000

export interface AwakeClockOptions {
  now?: () => number
  heartbeatMs?: number
  settleMs?: number
  /** True when the display is on (a full wake). Default: `pmset -g systemstate` reports `Graphics` on macOS; true elsewhere. */
  fullWake?: () => Promise<boolean>
}

/** `pmset -g systemstate` lists the capabilities of the current power state; `Graphics` means the display is up. */
export function pmsetReportsFullWake(output: string): boolean {
  return /Graphics/.test(output)
}

export function defaultFullWakeProbe(platform: NodeJS.Platform = process.platform): () => Promise<boolean> {
  if (platform !== 'darwin') return async () => true
  return () => new Promise((resolve) => {
    execFile('pmset', ['-g', 'systemstate'], { timeout: 5_000 }, (err, stdout) => {
      // A probe that cannot run must not stop the scheduler for good.
      resolve(err ? true : pmsetReportsFullWake(String(stdout)))
    })
  })
}

export class AwakeClock {
  private readonly now: () => number
  private readonly heartbeatMs: number
  private readonly settleMs: number
  private readonly fullWake: () => Promise<boolean>
  private timer: ReturnType<typeof setInterval> | null = null
  private lastBeat: number
  private wokeAt: number
  private readonly sleeps: Array<{ from: number; to: number }> = []

  constructor(options: AwakeClockOptions = {}) {
    this.now = options.now ?? Date.now
    this.heartbeatMs = options.heartbeatMs ?? AWAKE_HEARTBEAT_MS
    this.settleMs = options.settleMs ?? AWAKE_SETTLE_MS
    this.fullWake = options.fullWake ?? defaultFullWakeProbe()
    this.lastBeat = this.now()
    // The app just started: treat launch like a wake, so work waits to settle.
    this.wokeAt = this.lastBeat
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.beat(), this.heartbeatMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** One heartbeat; public so tests (and a power-resume event) can drive it. */
  beat(): void {
    const now = this.now()
    if (now - this.lastBeat > this.heartbeatMs * SLEEP_GAP_FACTOR) {
      this.sleeps.push({ from: this.lastBeat, to: now })
      if (this.sleeps.length > 100) this.sleeps.shift()
      this.wokeAt = now
    }
    this.lastBeat = now
  }

  /** A full wake that has lasted at least the settle time. */
  async isFullyAwake(): Promise<boolean> {
    this.beat()
    if (this.now() - this.wokeAt < this.settleMs) return false
    return this.fullWake()
  }

  /** Time awake since `since`, sleep gaps left out. */
  awakeElapsedSince(since: number): number {
    this.beat()
    const now = this.now()
    let slept = 0
    for (const gap of this.sleeps) {
      const from = Math.max(gap.from, since)
      const to = Math.min(gap.to, now)
      if (to > from) slept += to - from
    }
    return Math.max(0, now - since - slept)
  }

  /** Whether the machine slept after `since` — a run that failed across it is retried, not counted. */
  sleptSince(since: number): boolean {
    this.beat()
    return this.sleeps.some((gap) => gap.to > since)
  }
}
