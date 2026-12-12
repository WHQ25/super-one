/**
 * The Codex app-server process and its JSON-RPC stdio link, shared by desktop
 * and the remote node. Callers own policy: which binary, CLI overrides, the
 * final environment, `initialize` params, diagnostics and redaction
 * (docs/harness/codex/README.md, "Integration shape").
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { CodexUserInputBudget } from './user-input-budget'
import { invalidateCodexMcpAppsCatalog } from './mcp-apps-catalog'

export const APP_SERVER_RESPONSE_TIMEOUT_MS = 15_000
export const APP_SERVER_THREAD_LIFECYCLE_TIMEOUT_MS = 70_000
// MCP tool calls run the server's tool; Codex applies its own per-tool timeout.
const APP_SERVER_SLOW_METHODS = new Set<string>(['thread/start', 'thread/resume', 'thread/fork', 'plugin/reconcile', 'mcpServer/tool/call'])

export function appServerTimeoutForMethod(method: string): number {
  return APP_SERVER_SLOW_METHODS.has(method) ? APP_SERVER_THREAD_LIFECYCLE_TIMEOUT_MS : APP_SERVER_RESPONSE_TIMEOUT_MS
}

export const APP_SERVER_BACKPRESSURE_CODE = -32001
export const APP_SERVER_BACKPRESSURE_MAX_ATTEMPTS = 3
export const APP_SERVER_BACKPRESSURE_BASE_DELAY_MS = 100

export const APP_SERVER_IDEMPOTENT_METHODS = new Set<string>([
  'account/read',
  'model/list',
  'permissionProfile/list',
  'experimentalFeature/list',
  'thread/list',
  'thread/read',
  'thread/loaded/list',
  'thread/realtime/listVoices',
  'skills/list',
  'hooks/list',
  'plugin/list',
  'plugin/installed',
  'plugin/reconcile',
  'plugin/read',
  'app/installed',
  'mcpServerStatus/list',
  'config/read',
])

export class JsonRpcError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.name = 'JsonRpcError'
    this.code = code
  }
}

/** The link to the app-server failed, as opposed to the server answering with an error. */
export function isCodexAppServerConnectionError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : ''
  if (['EPIPE', 'ECONNRESET', 'ERR_STREAM_WRITE_AFTER_END'].includes(code)) return true
  const message = error instanceof Error ? error.message : String(error)
  return /app-server (?:closed unexpectedly|connection closed|thread\/resume timed out)|broken pipe|write after end|\bEPIPE\b|\bECONNRESET\b/i.test(message)
}

export type JsonRpcRequestId = string | number

/** A notification, or a server request when `requestIdRaw` is set; both arrive in wire order. */
export interface AppServerNotification {
  requestIdRaw?: JsonRpcRequestId
  requestId?: string
  method: string
  params: Record<string, unknown>
}

export interface AppServerConnection {
  request(
    method: string,
    params?: Record<string, unknown>,
    options?: { signal?: AbortSignal, timeoutMs?: number },
  ): Promise<Record<string, unknown>>
  respond(requestId: JsonRpcRequestId, result?: Record<string, unknown>): Promise<void>
  respondError(requestId: JsonRpcRequestId, code: number, message: string): Promise<void>
  /** Pause RPC deadlines only once a native request has a user-facing consumer. */
  beginUserInput?(requestId: JsonRpcRequestId, threadId: unknown): void
  endUserInput?(requestId: JsonRpcRequestId): void
  notify(method: string, params?: Record<string, unknown>): Promise<void>
  nextNotification(): Promise<AppServerNotification>
  pollNotification?(timeoutMs: number): Promise<AppServerNotification | null>
}

export interface AppServerExitInfo {
  code: number | null
  signal: NodeJS.Signals | null
  stderr: string
}

export type CodexTransportSpawn = (
  command: string,
  args: string[],
  options: {
    env: Record<string, string>
    stdio: ['pipe', 'pipe', 'pipe']
    windowsHide: boolean
    shell?: boolean
    argv0?: string
  },
) => ChildProcess

/** What the transport reports to its caller's logs and traces. */
export type CodexTransportEvent =
  | { type: 'spawned'; pid: number | null }
  | { type: 'inbound'; message: Record<string, unknown> }
  | { type: 'request'; requestId: number; method: string; params?: Record<string, unknown> }
  | { type: 'response'; requestId: number; method: string; ok: true; result: Record<string, unknown> }
  | { type: 'response'; requestId: number; method: string; ok: false; error: string }
  | { type: 'respond'; requestId: JsonRpcRequestId; result?: Record<string, unknown>; error?: { code: number; message: string } }
  | { type: 'notify'; method: string; params?: Record<string, unknown> }
  | { type: 'retry'; method: string; attempt: number; delay: number }
  | { type: 'stderr'; chunk: string }
  | { type: 'notification'; method: string; params: Record<string, unknown> }
  | { type: 'spawn-error'; error: Error }
  | { type: 'connection-error'; error: Error }
  | { type: 'writer-wait'; method: string; threadId: string }
  | { type: 'exit'; pid: number | null; info: AppServerExitInfo }
  | { type: 'close'; pid: number | null }

export interface CodexTransportOptions {
  binaryPath: string
  /** CLI overrides placed before `app-server --listen stdio://`. */
  args: readonly string[]
  /** The final child environment; the transport does not merge `process.env`. */
  env: Record<string, string>
  spawn?: CodexTransportSpawn
  shell?: boolean
  argv0?: string
  /** Aborting terminates the process, as `close()` does. */
  signal?: AbortSignal
  initializeParams: Record<string, unknown>
  /** Applied to each stderr chunk before it is kept. */
  redactStderr?(chunk: string): string
  /** Keep only the last N stderr characters; unbounded when omitted. */
  stderrLimit?: number
  observe?(event: CodexTransportEvent): void
  /** Wraps each request attempt, including `initialize`, for timing diagnostics. */
  wrapRequest?<T>(method: string, params: Record<string, unknown> | undefined, run: () => Promise<T>): Promise<T>
}

export interface CodexAppServerTransport {
  readonly pid: number | null
  readonly connection: AppServerConnection
  readonly initializeResult: Record<string, unknown>
  /** Settles when the process exits; `close()` does not wait for it. */
  readonly exited: Promise<AppServerExitInfo>
  close(): Promise<void>
  getStderr(): string
  getUserInputWaitMs(): number
  onClosed(cb: (info: AppServerExitInfo) => void): () => void
}

/** `initialize` failed; the transport is already closed. */
export class CodexAppServerInitError extends Error {
  readonly stderr: string
  constructor(cause: unknown, stderr: string) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'CodexAppServerInitError'
    this.stderr = stderr
  }
}

const THREAD_OWNING_METHODS = new Set<string>(['thread/start', 'thread/resume', 'thread/fork'])

/** A wait shorter than this is a normal exit (tens of ms) and is not announced. */
export const THREAD_WRITER_WAIT_NOTICE_MS = 1_000

interface ThreadWriterHandoff {
  released: Promise<void>
  /** SIGKILL the exiting app-server. Codex may lose what it had not yet written. */
  forceQuit(): void
}

/**
 * Codex keeps a per-thread writer lock until its process exits and rejects
 * `thread/resume` elsewhere with "already has an active writer"
 * (docs/harness/codex/contracts.md, "One writer per thread until its process
 * exits"). A terminating app-server registers every thread it opened here; a
 * connection opening one of them waits for that exit. The user, not a timer,
 * decides whether to cut the drain short.
 */
const threadWriterHandoffs = new Map<string, ThreadWriterHandoff>()

export interface ThreadWriterWait {
  threadId: string
  waiting: boolean
}

const threadWriterWaitListeners = new Set<(wait: ThreadWriterWait) => void>()

/** Announces a thread open blocked on an exiting app-server, and its end. */
export function onThreadWriterWait(listener: (wait: ThreadWriterWait) => void): () => void {
  threadWriterWaitListeners.add(listener)
  return () => { threadWriterWaitListeners.delete(listener) }
}

/** Force the exiting app-server that holds `threadId` to quit. False when none does. */
export function forceQuitThreadWriter(threadId: string): boolean {
  const handoff = threadWriterHandoffs.get(threadId)
  if (!handoff) return false
  handoff.forceQuit()
  return true
}

/** Waits for the old process to exit; the request's signal (Stop) gives up the wait. */
async function waitForThreadWriter(threadId: string, handoff: ThreadWriterHandoff, signal?: AbortSignal): Promise<void> {
  const notify = (waiting: boolean) => {
    for (const listener of threadWriterWaitListeners) {
      try { listener({ threadId, waiting }) } catch { /* a listener must not stop the handoff */ }
    }
  }
  let announced = false
  const timer = setTimeout(() => { announced = true; notify(true) }, THREAD_WRITER_WAIT_NOTICE_MS)
  timer.unref?.()
  const interrupted = signal && new Promise<never>((_, reject) => {
    const onAbort = () => reject(new Error('Codex request interrupted'))
    if (signal.aborted) onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    void handoff.released.then(() => signal.removeEventListener('abort', onAbort))
  })
  try {
    await (interrupted ? Promise.race([handoff.released, interrupted]) : handoff.released)
  } finally {
    clearTimeout(timer)
    if (announced) notify(false)
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function compactRecord(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value
  }
  return output
}

function extractJsonRpcError(raw: unknown): JsonRpcError {
  const rec = asRecord(raw)
  const code = typeof rec?.code === 'number' ? rec.code : 0
  const message = typeof rec?.message === 'string' ? rec.message : 'Unknown app-server error'
  return new JsonRpcError(code, message)
}

const defaultSpawn: CodexTransportSpawn = (command, args, options) => nodeSpawn(command, args, options)

export async function openCodexAppServerTransport(opts: CodexTransportOptions): Promise<CodexAppServerTransport> {
  const { signal } = opts
  const observe = (event: CodexTransportEvent) => {
    try { opts.observe?.(event) } catch { /* an observer must not break the link */ }
  }
  const child = (opts.spawn ?? defaultSpawn)(opts.binaryPath, [...opts.args, 'app-server', '--listen', 'stdio://'], {
    env: opts.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    ...(opts.shell ? { shell: true } : {}),
    ...(opts.argv0 ? { argv0: opts.argv0 } : {}),
  })
  const pid = child.pid ?? null
  observe({ type: 'spawned', pid })

  const stdout = child.stdout
  const stdin = child.stdin
  if (!stdout || !stdin) {
    child.kill()
    throw new Error('Failed to start Codex app-server')
  }

  const rl = createInterface({ input: stdout })
  const iterator = rl[Symbol.asyncIterator]()
  let stderr = ''
  const keepStderr = (text: string) => {
    stderr += text
    if (opts.stderrLimit !== undefined && stderr.length > opts.stderrLimit) stderr = stderr.slice(-opts.stderrLimit)
  }
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    keepStderr(opts.redactStderr ? opts.redactStderr(chunk) : chunk)
    observe({ type: 'stderr', chunk })
  })

  const closedListeners = new Set<(info: AppServerExitInfo) => void>()
  let exitInfo: AppServerExitInfo | null = null
  let markExited!: (info: AppServerExitInfo) => void
  const exited = new Promise<AppServerExitInfo>(resolve => { markExited = resolve })
  const ownedThreadIds = new Set<string>()

  const terminate = (): void => {
    if (exitInfo || child.killed) return
    const handoff: ThreadWriterHandoff = {
      released: exited.then(() => {
        for (const threadId of ownedThreadIds) {
          if (threadWriterHandoffs.get(threadId) === handoff) threadWriterHandoffs.delete(threadId)
        }
      }),
      forceQuit: () => { if (!exitInfo) child.kill('SIGKILL') },
    }
    for (const threadId of ownedThreadIds) threadWriterHandoffs.set(threadId, handoff)
    child.kill('SIGTERM')
  }

  const onAbort = () => terminate()
  signal?.addEventListener('abort', onAbort)

  child.on('exit', (code, sigName) => {
    exitInfo = { code, signal: sigName, stderr }
    markExited(exitInfo)
    observe({ type: 'exit', pid, info: exitInfo })
    for (const cb of closedListeners) {
      try { cb(exitInfo) } catch { /* a listener must not stop the others */ }
    }
  })

  const readMessage = async (): Promise<Record<string, unknown>> => {
    while (true) {
      const next = await iterator.next()
      if (next.done) throw new Error('Codex app-server closed unexpectedly')
      const line = `${next.value}`.trim()
      if (!line) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      const rec = asRecord(parsed)
      if (rec) return rec
    }
  }

  interface ResponseWaiter {
    resolve: (value: Record<string, unknown>) => void
    reject: (err: Error) => void
    cancelDeadline: () => void
  }

  const responseWaiters = new Map<string, ResponseWaiter>()
  const inputBudget = new CodexUserInputBudget()
  const notificationQueue: AppServerNotification[] = []
  const notificationWaiters: Array<(n: AppServerNotification | null, err?: Error) => void> = []
  let readerError: Error | null = null
  let nextRequestId = 1

  const rejectAllWaiters = (err: Error): void => {
    for (const waiter of responseWaiters.values()) {
      waiter.cancelDeadline()
      waiter.reject(err)
    }
    responseWaiters.clear()
    while (notificationWaiters.length > 0) notificationWaiters.shift()?.(null, err)
  }

  const setConnectionError = (error: unknown): Error => {
    const nextError = error instanceof Error ? error : new Error(String(error))
    observe({ type: 'connection-error', error: nextError })
    if (!readerError) readerError = nextError
    rejectAllWaiters(readerError)
    return readerError
  }

  stdin.on('error', error => { setConnectionError(error) })

  const sendMessage = async (payload: Record<string, unknown>): Promise<void> => {
    if (readerError) throw readerError
    if (stdin.destroyed || stdin.writableEnded) throw setConnectionError(new Error('Codex app-server connection closed'))
    await new Promise<void>((resolve, reject) => {
      stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (error) reject(setConnectionError(error))
        else resolve()
      })
    })
  }

  const dispatchNotification = (notif: AppServerNotification): void => {
    if (notif.method.startsWith('mcpServer/') && notif.method.endsWith('/updated')) invalidateCodexMcpAppsCatalog(connection)
    observe({ type: 'notification', method: notif.method, params: notif.params })
    const waiter = notificationWaiters.shift()
    if (waiter) waiter(notif)
    else notificationQueue.push(notif)
  }

  child.on('error', (err) => {
    const spawnError = err instanceof Error ? err : new Error(String(err))
    keepStderr(`spawn error: ${spawnError.message}`)
    observe({ type: 'spawn-error', error: spawnError })
    setConnectionError(spawnError)
  })

  void (async () => {
    try {
      while (true) {
        const msg = await readMessage()
        observe({ type: 'inbound', message: msg })
        const method = readString(msg.method)
        const rawId = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : undefined

        if (method) {
          const params = asRecord(msg.params) ?? {}
          if (rawId !== undefined && method === 'mcpServer/elicitation/request') inputBudget.begin(rawId, params.threadId)
          if (method === 'serverRequest/resolved') {
            const requestId = params.requestId
            if (typeof requestId === 'string' || typeof requestId === 'number') inputBudget.end(requestId, params.threadId)
          }
          dispatchNotification({
            requestIdRaw: rawId,
            requestId: rawId !== undefined ? String(rawId) : undefined,
            method,
            params,
          })
          continue
        }

        if (rawId === undefined) continue
        const key = String(rawId)
        const waiter = responseWaiters.get(key)
        if (!waiter) continue
        responseWaiters.delete(key)
        waiter.cancelDeadline()
        if ('error' in msg && msg.error) waiter.reject(extractJsonRpcError(msg.error))
        else waiter.resolve(asRecord(msg.result) ?? {})
      }
    } catch (err) {
      setConnectionError(err)
    }
  })()

  const cancelThreadSample = (requestId: number): void => {
    void sendMessage({ method: 'thread/sample/cancel', params: { requestId } }).catch(() => {})
  }

  const waitForResponse = (
    id: number,
    label: string,
    timeoutMs: number,
    requestSignal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    if (readerError) return Promise.reject(readerError)
    if (requestSignal?.aborted) {
      if (label === 'thread/sample') cancelThreadSample(id)
      return Promise.reject(new Error('Codex request interrupted'))
    }
    const key = String(id)
    return new Promise((resolve, reject) => {
      const abandon = (error: Error) => {
        const waiter = responseWaiters.get(key)
        if (!waiter) return
        responseWaiters.delete(key)
        waiter.cancelDeadline()
        requestSignal?.removeEventListener('abort', onAbortRequest)
        if (label === 'thread/sample') cancelThreadSample(id)
        waiter.reject(error)
      }
      const onAbortRequest = () => abandon(new Error('Codex request interrupted'))
      const cancelDeadline = inputBudget.deadline(timeoutMs, () => {
        abandon(new Error(`Codex app-server ${label} timed out after ${timeoutMs}ms`))
      })
      responseWaiters.set(key, {
        resolve: value => {
          requestSignal?.removeEventListener('abort', onAbortRequest)
          resolve(value)
        },
        reject: err => {
          requestSignal?.removeEventListener('abort', onAbortRequest)
          reject(err)
        },
        cancelDeadline,
      })
      if (requestSignal) {
        requestSignal.addEventListener('abort', onAbortRequest, { once: true })
        if (requestSignal.aborted) onAbortRequest()
      }
    })
  }

  const sendOnce = (
    method: string,
    params?: Record<string, unknown>,
    options?: { signal?: AbortSignal, timeoutMs?: number },
  ): Promise<Record<string, unknown>> => {
    const run = async () => {
      if (options?.signal?.aborted) throw new Error('Codex request interrupted')
      const requestId = nextRequestId
      nextRequestId += 1
      observe({ type: 'request', requestId, method, params })
      // Wait before writing: the reply can be read before the write callback runs.
      const response = waitForResponse(requestId, method, options?.timeoutMs ?? appServerTimeoutForMethod(method), options?.signal)
      response.catch(() => { /* a failed send rejects every waiter; the send error is thrown below */ })
      await sendMessage(compactRecord({ id: requestId, method, params }))
      try {
        const result = await response
        observe({ type: 'response', requestId, method, ok: true, result })
        return result
      } catch (err) {
        observe({ type: 'response', requestId, method, ok: false, error: (err as Error).message })
        throw err
      }
    }
    return opts.wrapRequest ? opts.wrapRequest(method, params, run) : run()
  }

  const connection: AppServerConnection = {
    request: async (method, params, options) => {
      if (method === 'config/mcpServer/reload') invalidateCodexMcpAppsCatalog(connection)
      if (THREAD_OWNING_METHODS.has(method)) {
        const requestedThreadId = readString(params?.threadId)
        // A fork takes no lock on its source thread (docs/harness/codex/contracts.md), so only a resume waits.
        const handoff = method === 'thread/resume' && requestedThreadId ? threadWriterHandoffs.get(requestedThreadId) : undefined
        if (requestedThreadId && handoff) {
          observe({ type: 'writer-wait', method, threadId: requestedThreadId })
          await waitForThreadWriter(requestedThreadId, handoff, options?.signal)
        }
        // A resume that times out here may still take the writer in Codex; an
        // explicit refusal did not.
        const claimed = method === 'thread/resume' && requestedThreadId && !ownedThreadIds.has(requestedThreadId)
          ? requestedThreadId
          : null
        if (claimed) ownedThreadIds.add(claimed)
        try {
          // Once sent, the open takes its reply: Codex may already hold the writer.
          const result = await sendOnce(method, params, options && { timeoutMs: options.timeoutMs })
          const openedThreadId = readString(asRecord(result.thread)?.id)
          if (openedThreadId) ownedThreadIds.add(openedThreadId)
          return result
        } catch (err) {
          if (claimed && err instanceof JsonRpcError) ownedThreadIds.delete(claimed)
          throw err
        }
      }
      if (!APP_SERVER_IDEMPOTENT_METHODS.has(method)) return sendOnce(method, params, options)
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await sendOnce(method, params, options)
        } catch (err) {
          const backpressure = err instanceof JsonRpcError && err.code === APP_SERVER_BACKPRESSURE_CODE
          if (!backpressure || attempt === APP_SERVER_BACKPRESSURE_MAX_ATTEMPTS - 1) throw err
          const delay = APP_SERVER_BACKPRESSURE_BASE_DELAY_MS * 3 ** attempt + Math.floor(Math.random() * 50)
          observe({ type: 'retry', method, attempt: attempt + 1, delay })
          await new Promise<void>(resolve => setTimeout(resolve, delay))
        }
      }
    },

    beginUserInput: (requestId, threadId) => inputBudget.begin(requestId, threadId),
    endUserInput: requestId => inputBudget.end(requestId),

    respond: async (requestId, result) => {
      observe({ type: 'respond', requestId, result })
      try { await sendMessage(compactRecord({ id: requestId, result: result ?? {} })) }
      finally { inputBudget.end(requestId) }
    },

    respondError: async (requestId, code, message) => {
      observe({ type: 'respond', requestId, error: { code, message } })
      try { await sendMessage({ id: requestId, error: { code, message } }) }
      finally { inputBudget.end(requestId) }
    },

    notify: async (method, params) => {
      observe({ type: 'notify', method, params })
      await sendMessage(compactRecord({ method, params }))
    },

    nextNotification: async () => {
      const queued = notificationQueue.shift()
      if (queued) return queued
      if (readerError) throw readerError
      return new Promise<AppServerNotification>((resolve, reject) => {
        notificationWaiters.push((notif, err) => {
          if (err) reject(err)
          else if (notif) resolve(notif)
          else reject(new Error('Codex app-server connection closed'))
        })
      })
    },

    pollNotification: async (timeoutMs) => {
      const queued = notificationQueue.shift()
      if (queued) return queued
      if (readerError) throw readerError
      return new Promise<AppServerNotification | null>((resolve, reject) => {
        let settled = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          const idx = notificationWaiters.indexOf(waiter)
          if (idx >= 0) notificationWaiters.splice(idx, 1)
          resolve(null)
        }, Math.max(0, timeoutMs))
        const waiter: (n: AppServerNotification | null, err?: Error) => void = (notif, err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (err) reject(err)
          else resolve(notif)
        }
        notificationWaiters.push(waiter)
      })
    },
  }

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    observe({ type: 'close', pid })
    signal?.removeEventListener('abort', onAbort)
    rl.close()
    // Codex keeps writing while it drains; a paused pipe would block its exit.
    stdout.resume()
    try {
      stdin.end()
    } catch {
      // The pipe is already gone.
    }
    terminate()
  }

  let initializeResult: Record<string, unknown>
  try {
    initializeResult = await connection.request('initialize', opts.initializeParams)
    await connection.notify('initialized')
  } catch (error) {
    const stderrAtFailure = stderr
    await close()
    throw new CodexAppServerInitError(error, stderrAtFailure)
  }

  return {
    pid,
    connection,
    initializeResult,
    exited,
    close,
    getStderr: () => stderr,
    getUserInputWaitMs: () => inputBudget.getWaitMs(),
    onClosed: (cb) => {
      closedListeners.add(cb)
      if (exitInfo) {
        try { cb(exitInfo) } catch { /* a listener must not stop the others */ }
      }
      return () => { closedListeners.delete(cb) }
    },
  }
}
