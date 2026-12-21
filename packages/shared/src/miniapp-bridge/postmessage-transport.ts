import {
  isValidMiniAppMessageEnvelope,
  type MiniAppGuestMessageHandler,
  type MiniAppGuestTransport,
} from './transport'

const ENVELOPE_MARKER = '__superoneMiniApp'

export interface PostMessageTarget {
  postMessage(message: unknown, targetOrigin?: string): void
}

export interface ReactNativeWebViewBridge {
  postMessage(message: string): void
}

export interface MessageEventSourceTarget {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void
}

export interface PostMessageTransportOptions {
  channelToken: string
  allowedOrigins: readonly string[]
  target?: PostMessageTarget
  targetOrigin?: string
  eventTarget?: MessageEventSourceTarget
}

function getReactNativeWebView(): ReactNativeWebViewBridge | null {
  const candidate = (globalThis as { ReactNativeWebView?: unknown }).ReactNativeWebView
  if (candidate && typeof (candidate as ReactNativeWebViewBridge).postMessage === 'function') {
    return candidate as ReactNativeWebViewBridge
  }
  return null
}

function parseIncomingData(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
  }
  return null
}

export function createPostMessageTransport(
  options: PostMessageTransportOptions,
): MiniAppGuestTransport {
  const { channelToken, allowedOrigins } = options
  const allowedOriginSet = new Set(allowedOrigins)
  const targetOrigin = options.targetOrigin ?? allowedOrigins[0] ?? '*'
  const eventTarget: MessageEventSourceTarget | null =
    options.eventTarget ?? (typeof window !== 'undefined' ? window : null)
  const handlers = new Map<string, MiniAppGuestMessageHandler[]>()
  let disposed = false

  const listener = (event: MessageEvent): void => {
    if (disposed) return
    if (!allowedOriginSet.has(event.origin)) return
    const record = parseIncomingData(event.data)
    if (!record) return
    if (record[ENVELOPE_MARKER] !== true) return
    if (record.token !== channelToken) return
    if (!isValidMiniAppMessageEnvelope(record)) return
    const list = handlers.get(record.type)
    if (!list || list.length === 0) return
    const payload = record.data ?? {}
    for (const cb of [...list]) {
      cb(payload)
    }
  }

  if (eventTarget) {
    eventTarget.addEventListener('message', listener)
  }

  return {
    send(type: string, data?: Record<string, unknown>): void {
      if (disposed) {
        throw new Error('Mini-app postMessage transport disposed')
      }
      const envelope = {
        [ENVELOPE_MARKER]: true,
        token: channelToken,
        type,
        data: data ?? {},
      }
      if (options.target) {
        options.target.postMessage(envelope, targetOrigin)
        return
      }
      const rnBridge = getReactNativeWebView()
      if (rnBridge) {
        rnBridge.postMessage(JSON.stringify(envelope))
        return
      }
      if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
        window.parent.postMessage(envelope, targetOrigin)
        return
      }
      throw new Error('No postMessage host bridge available')
    },
    on(type: string, handler: MiniAppGuestMessageHandler): () => void {
      const list = handlers.get(type) ?? []
      list.push(handler)
      handlers.set(type, list)
      return () => {
        const current = handlers.get(type)
        if (!current) return
        const idx = current.indexOf(handler)
        if (idx >= 0) current.splice(idx, 1)
        if (current.length === 0) handlers.delete(type)
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      if (eventTarget) {
        eventTarget.removeEventListener('message', listener)
      }
      handlers.clear()
    },
  }
}
