import type {
  SuperOneBackendBridge,
  SuperOneBackendCallOptions,
  SuperOneBackendConnectionState,
} from '../miniapp-author-api'

export type MiniAppGuestMessageHandler = (data: Record<string, unknown>) => void

export interface MiniAppGuestTransport {
  send(type: string, data?: Record<string, unknown>): void
  on(type: string, handler: MiniAppGuestMessageHandler): () => void
  dispose?(): void
}

export interface MiniAppPendingRequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
  cancelType?: string
  cancelPayload?: Record<string, unknown>
  resultKey?: string
}

export interface MiniAppRequestClient {
  request<T = unknown>(
    reqType: string,
    resType: string,
    data?: Record<string, unknown>,
    options?: MiniAppPendingRequestOptions,
  ): Promise<T>
  dispose(): void
}

export interface MiniAppBackendClient extends SuperOneBackendBridge {
  dispose(): void
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function isValidMiniAppMessageEnvelope(
  value: unknown,
): value is { type: string; data: Record<string, unknown> } {
  if (!isPlainRecord(value)) return false
  if (typeof value.type !== 'string' || !value.type) return false
  if (value.data === undefined) return true
  return isPlainRecord(value.data)
}

function createAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason
  if (reason instanceof Error) return reason
  const err = new Error(typeof reason === 'string' && reason ? reason : 'Request aborted')
  err.name = 'AbortError'
  return err
}

function createCorrelationIdGenerator(): () => string {
  const prefix = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  let seq = 0
  return () => `${prefix}:${String(++seq)}`
}

interface PendingEntry {
  resolve(value: unknown): void
  reject(error: Error): void
  cleanup(): void
  cancel(): void
  resultKey?: string
}

export function createMiniAppRequestClient(transport: MiniAppGuestTransport): MiniAppRequestClient {
  const nextId = createCorrelationIdGenerator()
  const pending = new Map<string, PendingEntry>()
  const unsubByResType = new Map<string, () => void>()
  let disposed = false

  function ensureSubscribed(resType: string): void {
    if (unsubByResType.has(resType)) return
    const unsub = transport.on(resType, (data) => {
      const id = typeof data.id === 'string' ? data.id : null
      if (!id) return
      const entry = pending.get(id)
      if (!entry) return
      pending.delete(id)
      entry.cleanup()
      if (data.error !== undefined && data.error !== null && data.error !== '') {
        entry.reject(data.error instanceof Error ? data.error : new Error(String(data.error)))
        return
      }
      if (entry.resultKey) {
        entry.resolve(data[entry.resultKey])
        return
      }
      entry.resolve(data.result)
    })
    unsubByResType.set(resType, unsub)
  }

  return {
    request<T = unknown>(
      reqType: string,
      resType: string,
      data?: Record<string, unknown>,
      options?: MiniAppPendingRequestOptions,
    ): Promise<T> {
      if (disposed) {
        return Promise.reject(new Error('Mini-app transport disposed'))
      }
      const signal = options?.signal
      if (signal?.aborted) {
        return Promise.reject(createAbortError(signal))
      }
      ensureSubscribed(resType)
      const id = nextId()
      const cancelType = options?.cancelType
      const cancelPayload = options?.cancelPayload
      const sendCancel = (): void => {
        if (!cancelType) return
        try {
          transport.send(cancelType, { id, ...(cancelPayload ?? {}) })
        } catch { /* owner frame is already gone */ }
      }

      return new Promise<T>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const onAbort = (): void => {
          if (!pending.delete(id)) return
          cleanup()
          sendCancel()
          reject(createAbortError(signal))
        }
        const cleanup = (): void => {
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          if (signal && onAbort) {
            signal.removeEventListener('abort', onAbort)
          }
        }
        const entry: PendingEntry = {
          resolve: resolve as (value: unknown) => void,
          reject,
          cleanup,
          cancel: () => {
            cleanup()
            sendCancel()
            reject(new Error('Request cancelled'))
          },
          resultKey: options?.resultKey,
        }
        pending.set(id, entry)

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true })
        }
        if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
          timer = setTimeout(() => {
            if (!pending.delete(id)) return
            cleanup()
            sendCancel()
            reject(new Error(`Request timed out after ${String(options.timeoutMs)}ms`))
          }, options.timeoutMs)
        }

        try {
          transport.send(reqType, { ...(data ?? {}), id })
        } catch (error) {
          pending.delete(id)
          cleanup()
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      for (const entry of pending.values()) {
        entry.cancel()
      }
      pending.clear()
      for (const unsub of unsubByResType.values()) {
        unsub()
      }
      unsubByResType.clear()
    },
  }
}

const VALID_CONNECTION_STATES: ReadonlySet<string> = new Set([
  'connected',
  'reconnecting',
  'stopped',
])

export function createBackendRpcClient(
  transport: MiniAppGuestTransport,
  requestClient?: MiniAppRequestClient,
): MiniAppBackendClient {
  const ownsClient = !requestClient
  const client = requestClient ?? createMiniAppRequestClient(transport)
  const eventListeners = new Map<string, Array<(payload: unknown) => void>>()
  const stateListeners: Array<(state: SuperOneBackendConnectionState) => void> = []

  const unsubEvent = transport.on('miniapp-backend-event', (data) => {
    const event = typeof data.event === 'string' ? data.event : ''
    if (!event) return
    const listeners = eventListeners.get(event)
    if (!listeners || listeners.length === 0) return
    for (const cb of [...listeners]) {
      cb(data.payload)
    }
  })

  const unsubState = transport.on('miniapp-backend-state', (data) => {
    const state = typeof data.state === 'string' ? data.state : ''
    if (!VALID_CONNECTION_STATES.has(state)) return
    for (const cb of [...stateListeners]) {
      cb(state as SuperOneBackendConnectionState)
    }
  })

  return {
    call<TResult = unknown>(
      method: string,
      params?: unknown,
      options?: SuperOneBackendCallOptions,
    ): Promise<TResult> {
      return client.request<TResult>(
        'miniapp-backend-call',
        'miniapp-backend-result',
        { method, params },
        {
          timeoutMs: options?.timeoutMs,
          signal: options?.signal,
          cancelType: 'miniapp-backend-cancel',
        },
      )
    },
    on<TPayload = unknown>(event: string, handler: (payload: TPayload) => void): () => void {
      const listeners = eventListeners.get(event) ?? []
      const wrapped = handler as (payload: unknown) => void
      listeners.push(wrapped)
      eventListeners.set(event, listeners)
      return () => {
        const current = eventListeners.get(event)
        if (!current) return
        const idx = current.indexOf(wrapped)
        if (idx >= 0) current.splice(idx, 1)
        if (current.length === 0) eventListeners.delete(event)
      }
    },
    onStateChange(handler: (state: SuperOneBackendConnectionState) => void): () => void {
      stateListeners.push(handler)
      return () => {
        const idx = stateListeners.indexOf(handler)
        if (idx >= 0) stateListeners.splice(idx, 1)
      }
    },
    dispose(): void {
      unsubEvent()
      unsubState()
      eventListeners.clear()
      stateListeners.length = 0
      if (ownsClient) client.dispose()
    },
  }
}
