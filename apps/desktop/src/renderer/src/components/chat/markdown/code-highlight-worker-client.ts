import type { CodeHighlighterPlugin } from '@streamdown/code'
import type { CodeHighlightRequest, CodeHighlightResponse, CodeHighlightResult, CodeTheme } from './code-highlight-protocol'

type Options = Parameters<CodeHighlighterPlugin['highlight']>[0]
type Callback = (result: CodeHighlightResult) => void

interface PendingRequest {
  key: string
  /** Highlights the same code on this thread, for a worker that failed. */
  fallback: () => void
}

/** Results kept for blocks that mount again, e.g. a transcript row scrolling back into range. */
const MAX_RESULTS = 300

let worker: Worker | null = null
let workerFailed = false
let nextRequestId = 1
const results = new Map<string, CodeHighlightResult>()
const waiting = new Map<string, Set<Callback>>()
const pending = new Map<number, PendingRequest>()

function remember(key: string, result: CodeHighlightResult): void {
  // Re-inserting moves the key to the end, so the first key is the least recently used.
  results.delete(key)
  results.set(key, result)
  if (results.size > MAX_RESULTS) results.delete(results.keys().next().value!)
}

function settle(key: string, result: CodeHighlightResult): void {
  remember(key, result)
  const callbacks = waiting.get(key)
  waiting.delete(key)
  callbacks?.forEach(callback => callback(result))
}

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null
  if (worker) return worker
  try {
    const created = new Worker(new URL('./code-highlight-worker.ts', import.meta.url), { type: 'module', name: 'code-highlight' })
    created.onmessage = (event: MessageEvent<CodeHighlightResponse>) => {
      const request = pending.get(event.data.id)
      if (!request) return
      pending.delete(event.data.id)
      if (event.data.ok) settle(request.key, event.data.result)
      else request.fallback()
    }
    created.onerror = () => {
      workerFailed = true
      created.terminate()
      worker = null
      const requests = [...pending.values()]
      pending.clear()
      requests.forEach(request => request.fallback())
    }
    worker = created
    return created
  } catch {
    workerFailed = true
    return null
  }
}

/**
 * The same plugin with tokenizing moved to a worker. Shiki tokenizes a block in
 * one synchronous pass, which on the renderer thread drops frames whenever code
 * scrolls into the transcript. Results keep the plugin's contract: `null` now
 * and the callback later, or the tokens at once when this code was highlighted
 * before. Without a worker the plugin runs as it did.
 */
export function offThreadCodePlugin(base: CodeHighlighterPlugin, theme: CodeTheme): CodeHighlighterPlugin {
  return {
    ...base,
    highlight(options: Options, callback?: Callback) {
      const key = `${theme}\0${options.language}\0${options.code}`
      const known = results.get(key)
      if (known) {
        remember(key, known)
        return known
      }
      const target = getWorker()
      if (!target) return base.highlight(options, callback)
      const callbacks = waiting.get(key)
      if (callbacks) {
        if (callback) callbacks.add(callback)
        return null
      }
      waiting.set(key, new Set(callback ? [callback] : []))
      const id = nextRequestId++
      pending.set(id, {
        key,
        fallback: () => {
          const ready = base.highlight(options, result => settle(key, result))
          if (ready) settle(key, ready)
        },
      })
      const request: CodeHighlightRequest = { id, theme, code: options.code, language: options.language }
      target.postMessage(request)
      return null
    },
  }
}
