import { UI_STALL_TRACE_SOURCE } from '@superone/shared/ui-stall-trace'

const REPORT_MS = 500
const TOP_SCRIPTS = 3
const SCROLL_SLOW_FRAME_MS = 50
const SCROLL_IDLE_MS = 250
const SCROLL_REPORT_MIN_MAX_MS = 100
const SCROLL_REPORT_MIN_SLOW_FRAMES = 3
const SCROLL_REPORT_COOLDOWN_MS = 5000
const SCROLL_MAX_FRAME_GAP_MS = 10_000

export interface LoafScript {
  invoker: string
  sourceURL: string
  sourceFunctionName: string
  sourceCharPosition: number
  duration: number
}

export interface LoafEntry {
  duration: number
  blockingDuration: number
  scripts: readonly LoafScript[]
}

export interface EventTimingEntry {
  name: string
  startTime: number
  duration: number
  processingStart: number
  processingEnd: number
  target: Node | null
}

export interface ScrollJankSummary {
  target: Node | null
  frames: number
  slowFrames: number
  maxFrameMs: number
  totalSlowMs: number
  scripts: readonly LoafScript[]
}

const ms = (value: number) => `${Math.round(value)}ms`

function scriptLabel(script: LoafScript): string {
  const file = script.sourceURL.split(/[?#]/)[0]!.split('/').pop() || 'inline'
  const fn = script.sourceFunctionName || 'anonymous'
  return `${fn}@${file}:${script.sourceCharPosition} ${ms(script.duration)} (${script.invoker})`
}

function topScripts(scripts: readonly LoafScript[]): string[] {
  return [...scripts].sort((a, b) => b.duration - a.duration).slice(0, TOP_SCRIPTS).map(scriptLabel)
}

export function formatFrameStall(frame: LoafEntry): string {
  return `[stall] renderer frame ${ms(frame.duration)} blocking=${ms(frame.blockingDuration)} scripts=[${topScripts(frame.scripts).join('; ')}]`
}

function describeTarget(node: Node | null): string {
  if (!(node instanceof Element)) return node?.nodeName ?? 'unknown'
  const label = node.getAttribute('aria-label')
    || node.getAttribute('title')
    || node.getAttribute('data-slot')
    || (node.hasAttribute('data-room-viewport') ? 'room-viewport' : null)
  return label ? `${node.tagName.toLowerCase()}[${label.slice(0, 40)}]` : node.tagName.toLowerCase()
}

export function formatEventStall(event: EventTimingEntry): string {
  const end = event.startTime + event.duration
  return `[stall] renderer ${event.name} on ${describeTarget(event.target)} ${ms(event.duration)}`
    + ` input=${ms(event.processingStart - event.startTime)} handler=${ms(event.processingEnd - event.processingStart)}`
    + ` paint=${ms(end - event.processingEnd)}`
}

export function formatScrollStall(summary: ScrollJankSummary): string {
  const top = topScripts(summary.scripts)
  const scriptsPart = top.length > 0 ? ` scripts=[${top.join('; ')}]` : ''
  return `[stall] renderer scroll on ${describeTarget(summary.target)} frames=${summary.frames}`
    + ` slow=${summary.slowFrames} max=${ms(summary.maxFrameMs)} total=${ms(summary.totalSlowMs)}${scriptsPart}`
}

export function createScrollJankTracker(onReport: (summary: ScrollJankSummary) => void) {
  let active = false
  let target: Node | null = null
  let lastScrollAt = 0
  let prevFrameAt = 0
  let lastReportAt = -Infinity
  let frames = 0
  let slowFrames = 0
  let maxFrameMs = 0
  let totalSlowMs = 0
  let scripts: LoafScript[] = []

  const reset = () => {
    active = false
    target = null
    prevFrameAt = 0
    frames = 0
    slowFrames = 0
    maxFrameMs = 0
    totalSlowMs = 0
    scripts = []
  }

  const flush = (now: number) => {
    const shouldReport =
      (maxFrameMs >= SCROLL_REPORT_MIN_MAX_MS || slowFrames >= SCROLL_REPORT_MIN_SLOW_FRAMES)
      && now - lastReportAt >= SCROLL_REPORT_COOLDOWN_MS
    if (shouldReport) {
      lastReportAt = now
      onReport({ target, frames, slowFrames, maxFrameMs, totalSlowMs, scripts })
    }
    reset()
  }

  return {
    onScroll(scrollTarget: Node | null, now: number): boolean {
      lastScrollAt = now
      if (scrollTarget) target = scrollTarget
      if (active) return false
      active = true
      prevFrameAt = now
      return true
    },
    onLoaf(entry: LoafEntry, now: number): void {
      if (!active || entry.duration < SCROLL_SLOW_FRAME_MS) return
      if (now - lastScrollAt > SCROLL_IDLE_MS + SCROLL_SLOW_FRAME_MS) return
      if (entry.scripts.length === 0) return
      scripts = [...scripts, ...entry.scripts]
        .sort((a, b) => b.duration - a.duration)
        .slice(0, TOP_SCRIPTS * 2)
    },
    onFrame(now: number): boolean {
      if (!active) return false
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        reset()
        return false
      }
      const dt = now - prevFrameAt
      prevFrameAt = now
      if (dt >= SCROLL_MAX_FRAME_GAP_MS) {
        reset()
        return false
      }
      if (dt > 0) {
        frames += 1
        if (dt >= SCROLL_SLOW_FRAME_MS) {
          slowFrames += 1
          totalSlowMs += dt
          if (dt > maxFrameMs) maxFrameMs = dt
        }
      }
      if (now - lastScrollAt > SCROLL_IDLE_MS) {
        flush(now)
        return false
      }
      return true
    },
  }
}

function report(line: string): void {
  const trace = window.app?.trace
  if (typeof trace === 'function') trace(UI_STALL_TRACE_SOURCE, 'stall', line)
  else console.warn(line)
}

function observe(type: string, onEntry: (entry: PerformanceEntry) => void, options: Record<string, unknown> = {}): void {
  if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) onEntry(entry)
  }).observe({ type, ...options } as PerformanceObserverInit)
}

export function startRendererStallMonitor(): void {
  try {
    const scrollTracker = createScrollJankTracker((summary) => report(formatScrollStall(summary)))
    let rafId = 0
    const tick = () => {
      rafId = 0
      if (scrollTracker.onFrame(performance.now())) {
        rafId = requestAnimationFrame(tick)
      }
    }
    window.addEventListener('scroll', (event) => {
      const started = scrollTracker.onScroll(event.target as Node | null, performance.now())
      if (started && rafId === 0) {
        rafId = requestAnimationFrame(tick)
      }
    }, { capture: true, passive: true })

    observe('long-animation-frame', (entry) => {
      const loaf = entry as unknown as LoafEntry
      if (entry.duration >= REPORT_MS) report(formatFrameStall(loaf))
      if (entry.duration >= SCROLL_SLOW_FRAME_MS) scrollTracker.onLoaf(loaf, performance.now())
    })
    observe('event', (entry) => {
      if (entry.duration >= REPORT_MS) report(formatEventStall(entry as unknown as EventTimingEntry))
    }, { durationThreshold: REPORT_MS })
  } catch {
    // PerformanceObserver throws when this browser has no long-animation-frame or event timing.
  }
}
