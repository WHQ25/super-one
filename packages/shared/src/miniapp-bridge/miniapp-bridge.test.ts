import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SuperOneCapabilities, SuperOneEnvironment } from '../miniapp-author-api'
import {
  createGuestComposerApi,
  createPostMessageTransport,
  createSuperoneApi,
  isValidMiniAppMessageEnvelope,
  type MessageEventSourceTarget,
  type MiniAppGuestMessageHandler,
  type MiniAppGuestTransport,
} from './index'

function createMockTransport() {
  const listeners = new Map<string, MiniAppGuestMessageHandler[]>()
  const sent: Array<{ type: string; data?: Record<string, unknown> }> = []
  const transport: MiniAppGuestTransport = {
    send: vi.fn((type: string, data?: Record<string, unknown>) => {
      sent.push({ type, data })
    }),
    on: (type, handler) => {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
      return () => {
        const current = listeners.get(type)
        if (!current) return
        const idx = current.indexOf(handler)
        if (idx >= 0) current.splice(idx, 1)
      }
    },
  }
  const emit = (type: string, data: Record<string, unknown>) => {
    for (const handler of [...(listeners.get(type) ?? [])]) {
      handler(data)
    }
  }
  return { transport, sent, emit }
}

const DEFAULT_ENV: SuperOneEnvironment = {
  environmentId: 'env-local',
  isLocal: true,
  platform: { os: 'darwin', arch: 'arm64' },
}

const FULL_CAPS: SuperOneCapabilities = {
  isLocal: true,
  surface: 'desktop',
  desktopOverlays: true,
  popovers: true,
  layout: true,
  clipboard: true,
  startDrag: true,
  revealInFolder: true,
  downloadFile: true,
}

const MOBILE_CAPS: SuperOneCapabilities = {
  isLocal: false,
  surface: 'mobile',
  desktopOverlays: false,
  popovers: false,
  layout: false,
  clipboard: false,
  startDrag: false,
  revealInFolder: false,
  downloadFile: false,
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('createSuperoneApi v2', () => {
  it('throws actionable error when accessing removed window.superone.node', () => {
    const { transport } = createMockTransport()
    const api = createSuperoneApi(transport, {
      version: '2.0.0',
      environment: DEFAULT_ENV,
      capabilities: FULL_CAPS,
    })
    expect(Object.keys(api)).not.toContain('node')
    expect(() => (api as unknown as { node: unknown }).node).toThrow(/removed in Mini-App API v2/i)
  })

  it('handles backend RPC call success and error responses', async () => {
    const { transport, sent, emit } = createMockTransport()
    const api = createSuperoneApi(transport, {
      version: '2.0.0',
      environment: DEFAULT_ENV,
      capabilities: FULL_CAPS,
    })

    const okPromise = api.backend.call<{ value: number }>('math.add', { a: 1, b: 2 })
    expect(sent[0]?.type).toBe('miniapp-backend-call')
    const okId = sent[0]?.data?.id as string
    expect(sent[0]?.data?.method).toBe('math.add')
    expect(sent[0]?.data?.params).toEqual({ a: 1, b: 2 })
    emit('miniapp-backend-result', { id: okId, result: { value: 3 } })
    await expect(okPromise).resolves.toEqual({ value: 3 })

    const errPromise = api.backend.call('math.fail')
    const errId = sent[1]?.data?.id as string
    emit('miniapp-backend-result', { id: errId, error: 'boom' })
    await expect(errPromise).rejects.toThrow('boom')
  })

  it('times out backend RPC calls and sends miniapp-backend-cancel', async () => {
    vi.useFakeTimers()
    const { transport, sent } = createMockTransport()
    const api = createSuperoneApi(transport, {
      version: '2.0.0',
      environment: DEFAULT_ENV,
      capabilities: FULL_CAPS,
    })

    const promise = api.backend.call('slow.op', {}, { timeoutMs: 250 })
    const id = sent[0]?.data?.id as string
    const assertion = expect(promise).rejects.toThrow('Request timed out after 250ms')
    await vi.advanceTimersByTimeAsync(250)
    await assertion
    expect(sent[1]).toEqual({ type: 'miniapp-backend-cancel', data: { id } })
  })

  it('aborts backend RPC calls via AbortSignal before and during flight', async () => {
    const { transport, sent } = createMockTransport()
    const api = createSuperoneApi(transport, {
      version: '2.0.0',
      environment: DEFAULT_ENV,
      capabilities: FULL_CAPS,
    })

    const preAborted = new AbortController()
    preAborted.abort('already cancelled')
    await expect(api.backend.call('op', {}, { signal: preAborted.signal })).rejects.toThrow('already cancelled')
    expect(sent).toHaveLength(0)

    const controller = new AbortController()
    const pending = api.backend.call('op', {}, { signal: controller.signal })
    const id = sent[0]?.data?.id as string
    controller.abort('user cancelled')
    await expect(pending).rejects.toThrow('user cancelled')
    expect(sent[1]).toEqual({ type: 'miniapp-backend-cancel', data: { id } })
  })

  it('fans out backend events and connection state changes with unsubscribe', () => {
    const { transport, emit } = createMockTransport()
    const api = createSuperoneApi(transport, {
      version: '2.0.0',
      environment: DEFAULT_ENV,
      capabilities: FULL_CAPS,
    })

    const receivedA: unknown[] = []
    const receivedB: unknown[] = []
    const unsubA = api.backend.on('tick', (payload) => receivedA.push(payload))
    api.backend.on('tick', (payload) => receivedB.push(payload))

    emit('miniapp-backend-event', { event: 'tick', payload: 1 })
    unsubA()
    emit('miniapp-backend-event', { event: 'tick', payload: 2 })
    expect(receivedA).toEqual([1])
    expect(receivedB).toEqual([1, 2])

    const states: string[] = []
    const unsubState = api.backend.onStateChange((state) => states.push(state))
    emit('miniapp-backend-state', { state: 'reconnecting' })
    emit('miniapp-backend-state', { state: 'invalid' })
    emit('miniapp-backend-state', { state: 'connected' })
    unsubState()
    emit('miniapp-backend-state', { state: 'stopped' })
    expect(states).toEqual(['reconnecting', 'connected'])
  })

  it('enforces capability gates on host, layout, and ui APIs', async () => {
    const { transport, sent } = createMockTransport()
    const api = createSuperoneApi(transport, {
      version: '2.0.0',
      environment: { ...DEFAULT_ENV, isLocal: false },
      capabilities: MOBILE_CAPS,
    })

    await expect(api.host.clipboard.read()).rejects.toThrow('not supported')
    await expect(api.host.clipboard.write('x')).rejects.toThrow('not supported')
    await expect(api.host.revealInFolder('/tmp')).rejects.toThrow('not supported')
    await expect(api.host.downloadFile('/tmp/a')).rejects.toThrow('not supported')
    await expect(api.layout.snapshot()).rejects.toThrow('not supported')
    await expect(api.layout.act({ action: 'show_panel' })).rejects.toThrow('not supported')
    expect(() => api.ui.showPopover({
      template: 'pop',
      anchorRect: { x: 0, y: 0, width: 10, height: 10 },
    })).toThrow('not supported')
    await expect(api.ui.showContextMenu({ x: 0, y: 0 }, [])).resolves.toBeNull()
    api.ui.showTooltip({ x: 0, y: 0, width: 10, height: 10 }, 'hi')
    api.ui.hideTooltip()
    api.ui.startDrag('/tmp/a')
    expect(sent).toHaveLength(0)
  })

  it('routes host, agent, and layout calls with correlation ids', async () => {
    const { transport, sent, emit } = createMockTransport()
    const api = createSuperoneApi(transport, {
      version: '2.0.0',
      environment: DEFAULT_ENV,
      capabilities: FULL_CAPS,
    })

    const toastP = api.host.toast('Saved', 'success')
    expect(sent[0]?.type).toBe('miniapp-host-toast')
    emit('miniapp-host-result', { id: sent[0]?.data?.id, result: undefined })
    await expect(toastP).resolves.toBeUndefined()

    const promptP = api.agent.sendPrompt('Hello')
    expect(sent[1]?.type).toBe('miniapp-agent-send-prompt')
    emit('miniapp-agent-result', { id: sent[1]?.data?.id, result: undefined })
    await expect(promptP).resolves.toBeUndefined()

    const consumed = vi.fn()
    const unsub = api.agent.onContextConsumed(consumed)
    emit('miniapp-agent-context-consumed', {})
    unsub()
    emit('miniapp-agent-context-consumed', {})
    expect(consumed).toHaveBeenCalledTimes(1)

    const snapP = api.layout.snapshot()
    expect(sent[2]?.type).toBe('miniapp-layout-snapshot')
    emit('miniapp-layout-result', { id: sent[2]?.data?.id, result: { visible: true } })
    await expect(snapP).resolves.toEqual({ visible: true })

    const menuP = api.ui.showContextMenu({ x: 1, y: 2 }, [{ id: 'copy', label: 'Copy' }])
    expect(sent[3]?.type).toBe('miniapp-ui-contextmenu')
    emit('miniapp-ui-contextmenu-result', { id: sent[3]?.data?.id, itemId: 'copy' })
    await expect(menuP).resolves.toBe('copy')
  })

  it('supports composer bridge disposal and validation', async () => {
    let pagehide: (() => void) | undefined
    vi.stubGlobal('addEventListener', vi.fn((type: string, handler: () => void) => {
      if (type === 'pagehide') pagehide = handler
    }))
    const { transport, sent } = createMockTransport()
    const composer = createGuestComposerApi(transport)
    const spec = { title: 'Input', requestedSchema: { type: 'object', properties: {} } }
    await expect(composer.open(spec, { output: 'bad' } as never)).rejects.toThrow('Invalid composer output')
    const pending = composer.open(spec)
    pagehide?.()
    await expect(pending).resolves.toEqual({ status: 'cancelled', reason: 'owner_disposed' })
    expect(sent.some((entry) => entry.type === 'composer-dispose')).toBe(true)
  })
})

describe('createPostMessageTransport', () => {
  function createFakeEventTarget() {
    let listener: ((event: MessageEvent) => void) | null = null
    const target: MessageEventSourceTarget = {
      addEventListener: (_type, fn) => { listener = fn },
      removeEventListener: (_type, fn) => { if (listener === fn) listener = null },
    }
    const dispatch = (origin: string, data: unknown) => {
      listener?.({ origin, data } as MessageEvent)
    }
    return { target, dispatch }
  }

  it('validates envelopes', () => {
    expect(isValidMiniAppMessageEnvelope({ type: 'ping' })).toBe(true)
    expect(isValidMiniAppMessageEnvelope({ type: 'ping', data: { ok: true } })).toBe(true)
    expect(isValidMiniAppMessageEnvelope({ type: '' })).toBe(false)
    expect(isValidMiniAppMessageEnvelope({ type: 'ping', data: [] })).toBe(false)
    expect(isValidMiniAppMessageEnvelope(null)).toBe(false)
  })

  it('filters messages by origin and channel token and parses JSON strings', () => {
    const { target, dispatch } = createFakeEventTarget()
    const postMessage = vi.fn()
    const transport = createPostMessageTransport({
      channelToken: 'tok-123',
      allowedOrigins: ['https://app.example'],
      eventTarget: target,
      target: { postMessage },
      targetOrigin: 'https://app.example',
    })

    const received: Record<string, unknown>[] = []
    transport.on('hello', (data) => received.push(data))

    dispatch('https://evil.example', { __superoneMiniApp: true, token: 'tok-123', type: 'hello', data: { n: 1 } })
    dispatch('https://app.example', { __superoneMiniApp: true, token: 'wrong', type: 'hello', data: { n: 2 } })
    dispatch('https://app.example', { __superoneMiniApp: true, token: 'tok-123', type: 'hello', data: { n: 3 } })
    dispatch('https://app.example', JSON.stringify({ __superoneMiniApp: true, token: 'tok-123', type: 'hello', data: { n: 4 } }))

    expect(received).toEqual([{ n: 3 }, { n: 4 }])

    transport.send('reply', { ok: true })
    expect(postMessage).toHaveBeenCalledWith(
      { __superoneMiniApp: true, token: 'tok-123', type: 'reply', data: { ok: true } },
      'https://app.example',
    )

    transport.dispose?.()
    dispatch('https://app.example', { __superoneMiniApp: true, token: 'tok-123', type: 'hello', data: { n: 5 } })
    expect(received).toHaveLength(2)
    expect(() => transport.send('reply', {})).toThrow('disposed')
  })

  it('falls back to ReactNativeWebView.postMessage with JSON string payload', () => {
    const { target } = createFakeEventTarget()
    const rnPost = vi.fn()
    vi.stubGlobal('ReactNativeWebView', { postMessage: rnPost })
    const transport = createPostMessageTransport({
      channelToken: 'rn-token',
      allowedOrigins: ['null'],
      eventTarget: target,
    })

    transport.send('miniapp-ready', {})
    expect(rnPost).toHaveBeenCalledWith(JSON.stringify({
      __superoneMiniApp: true,
      token: 'rn-token',
      type: 'miniapp-ready',
      data: {},
    }))
  })
})
