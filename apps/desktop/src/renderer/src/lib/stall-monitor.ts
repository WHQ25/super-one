import { UI_STALL_TRACE_SOURCE } from '@superone/shared/ui-stall-trace'

const REPORT_MS = 500
const TOP_SCRIPTS = 3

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

const ms = (value: number) => `${Math.round(value)}ms`

function scriptLabel(script: LoafScript): string {
  const file = script.sourceURL.split(/[?#]/)[0]!.split('/').pop() || 'inline'
  const fn = script.sourceFunctionName || 'anonymous'
  return `${fn}@${file}:${script.sourceCharPosition} ${ms(script.duration)} (${script.invoker})`
}

/** One `main.log` line for a long animation frame, naming the scripts that ran longest. */
export function formatFrameStall(frame: LoafEntry): string {
  const top = [...frame.scripts].sort((a, b) => b.duration - a.duration).slice(0, TOP_SCRIPTS).map(scriptLabel)
  return `[stall] renderer frame ${ms(frame.duration)} blocking=${ms(frame.blockingDuration)} scripts=[${top.join('; ')}]`
}

function describeTarget(node: Node | null): string {
  if (!(node instanceof Element)) return node?.nodeName ?? 'unknown'
  const label = node.getAttribute('aria-label') || node.getAttribute('title') || node.getAttribute('data-slot')
  return label ? `${node.tagName.toLowerCase()}[${label.slice(0, 40)}]` : node.tagName.toLowerCase()
}

/** One `main.log` line for a slow input event, split into wait, handler and paint time. */
export function formatEventStall(event: EventTimingEntry): string {
  const end = event.startTime + event.duration
  return `[stall] renderer ${event.name} on ${describeTarget(event.target)} ${ms(event.duration)}`
    + ` input=${ms(event.processingStart - event.startTime)} handler=${ms(event.processingEnd - event.processingStart)}`
    + ` paint=${ms(end - event.processingEnd)}`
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

/**
 * Writes renderer long frames and slow input events to `main.log`. Chromium
 * measures these anyway; the callbacks only format entries over the threshold.
 */
export function startRendererStallMonitor(): void {
  try {
    observe('long-animation-frame', (entry) => {
      if (entry.duration >= REPORT_MS) report(formatFrameStall(entry as unknown as LoafEntry))
    })
    observe('event', (entry) => {
      if (entry.duration >= REPORT_MS) report(formatEventStall(entry as unknown as EventTimingEntry))
    }, { durationThreshold: REPORT_MS })
  } catch {
    // A diagnostic must never keep the window from starting.
  }
}
