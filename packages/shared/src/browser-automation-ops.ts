import {
  clickScript,
  dragDispatchScript,
  hoverScript,
  inspectScript,
  pressScript,
  queryScript,
  resolvePointScript,
  scrollScript,
  selectScript,
  snapshotScript,
  typeScript,
  waitCheckScript,
  type ActionKind,
} from './browser-automation-scripts'

export type PageScriptExecutor = (script: string) => Promise<unknown>

export interface PagePointTarget {
  selector?: string
  text?: string
  x?: number
  y?: number
}

export interface PageScriptInput extends PagePointTarget {
  include?: string[]
  filter?: string
  max?: number
  depth?: number
  treeMax?: number
  textMaxChars?: number
  diff?: boolean
  expression?: string
  from?: PagePointTarget
  to?: PagePointTarget
  steps?: number
  holdMs?: number
  humanize?: boolean
  selectorGone?: string
  urlIncludes?: string
  timeoutMs?: number
  actionKind?: ActionKind
  [key: string]: unknown
}

export const DEFAULT_SNAPSHOT_INCLUDE = ['meta', 'elements', 'console']

export const PAGE_SCRIPT_OPS = new Set(['query', 'inspect', 'click', 'hover', 'type', 'press', 'scroll', 'select', 'drag', 'wait_for'])

/** How long an action waits for its target to become actionable before failing. */
export const ACTIONABILITY_TIMEOUT_MS = 5_000
/** Pauses between actionability checks: quick at first, for a target that only needs a frame. */
const ACTIONABILITY_BACKOFF_MS = [0, 20, 50, 100, 100, 250, 500]

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export function snapshotInclude(input: PageScriptInput): string[] {
  return input.include?.length ? input.include : DEFAULT_SNAPSHOT_INCLUDE
}

export async function snapshotPage(exec: PageScriptExecutor, input: PageScriptInput): Promise<Record<string, unknown>> {
  const include = snapshotInclude(input)
  const needsPage = include.some((s) => s === 'meta' || s === 'elements' || s === 'tree' || s === 'text')
  if (!needsPage) return {}
  return (await exec(snapshotScript({ include, filter: input.filter, max: input.max, depth: input.depth, treeMax: input.treeMax, textMaxChars: input.textMaxChars, diff: input.diff }))) as Record<string, unknown>
}

export function evaluateExpressionScript(expression: unknown): string {
  return `(async () => { return (${String(expression ?? '')}); })()`
}

export function assertEvaluateResultSize(value: unknown): void {
  if (JSON.stringify(value ?? null).length > 5_000_000) throw new Error('Evaluate result exceeds 5MB; narrow the expression')
}

/**
 * Run an action script until its target is actionable. A script that is not
 * ready yet answers `{ ok: false, retry: true, reason }`; anything else is
 * its final result. Polling from here, not with timers in the page, keeps
 * the wait independent of a background tab's timer throttling.
 */
export async function untilActionable(exec: PageScriptExecutor, script: string, timeoutMs = ACTIONABILITY_TIMEOUT_MS): Promise<unknown> {
  const deadline = Date.now() + timeoutMs
  for (let attempt = 0; ; attempt++) {
    const result = await exec(script)
    const pending = result as { retry?: unknown; reason?: unknown } | null
    if (!pending || typeof pending !== 'object' || pending.retry !== true) return result
    if (Date.now() >= deadline) {
      return { ok: false, error: `${String(pending.reason ?? 'target not actionable')} (waited ${timeoutMs}ms)` }
    }
    await sleep(ACTIONABILITY_BACKOFF_MS[Math.min(attempt, ACTIONABILITY_BACKOFF_MS.length - 1)])
  }
}

async function waitForCondition(exec: PageScriptExecutor, input: PageScriptInput): Promise<unknown> {
  const timeoutMs = Math.min(input.timeoutMs ?? 15_000, 60_000)
  const start = Date.now()
  const deadline = start + timeoutMs
  const script = waitCheckScript(input)
  while (Date.now() <= deadline) {
    if ((await exec(script)) === true) return { ok: true, waitedMs: Date.now() - start }
    await sleep(100)
  }
  throw new Error(`wait_for timed out after ${timeoutMs}ms`)
}

async function dragPage(exec: PageScriptExecutor, input: PageScriptInput): Promise<unknown> {
  const from = await resolvePagePoint(exec, { ...input.from, actionKind: 'drag' })
  if (from.ok === false) throw new Error(String(from.error ?? 'drag source not found'))
  const to = await resolvePagePoint(exec, { ...input.to, actionKind: 'hover' })
  if (to.ok === false) throw new Error(String(to.error ?? 'drag target not found'))
  await exec(dragDispatchScript(Number(from.x), Number(from.y), Number(to.x), Number(to.y), {
    steps: input.steps ?? 10,
    holdMs: input.holdMs ?? 0,
    humanize: input.humanize === true,
  }))
  return { ok: true, from: { ref: from.ref, name: from.name }, to: { ref: to.ref, name: to.name } }
}

/** The viewport point for a trusted pointer action, once the target is actionable there. */
export async function resolvePagePoint(exec: PageScriptExecutor, input: PageScriptInput): Promise<Record<string, unknown>> {
  return (await untilActionable(exec, resolvePointScript(input))) as Record<string, unknown>
}

export function runPageScriptOp(exec: PageScriptExecutor, op: string, input: PageScriptInput): Promise<unknown> {
  switch (op) {
    case 'query':
      return exec(queryScript(input as Parameters<typeof queryScript>[0]))
    case 'inspect':
      return exec(inspectScript(input as Parameters<typeof inspectScript>[0]))
    case 'click':
      return untilActionable(exec, clickScript(input))
    case 'hover':
      return untilActionable(exec, hoverScript(input))
    case 'type':
      return untilActionable(exec, typeScript(input as Parameters<typeof typeScript>[0]))
    case 'press':
      return untilActionable(exec, pressScript(input as Parameters<typeof pressScript>[0]))
    case 'scroll':
      return untilActionable(exec, scrollScript(input as Parameters<typeof scrollScript>[0]))
    case 'select':
      return untilActionable(exec, selectScript(input as Parameters<typeof selectScript>[0]))
    case 'drag':
      return dragPage(exec, input)
    case 'wait_for':
      return waitForCondition(exec, input)
    default:
      throw new Error(`Unknown browser automation op: ${op}`)
  }
}
