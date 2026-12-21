import { contextBridge, ipcRenderer } from 'electron'
import {
  createSuperoneApi,
  installSuperoneMediaProbe,
  startSuperoneReady,
  startSuperoneResize,
  type MiniAppGuestMessageHandler,
  type MiniAppGuestTransport,
} from '@superone/shared/miniapp-bridge'
import type { SuperOneCapabilities, SuperOneEnvironment, SuperOneLocale } from '@superone/shared/miniapp-author-api'

const listeners = new Map<string, Set<MiniAppGuestMessageHandler>>()

const transport: MiniAppGuestTransport = {
  send(type, data) {
    ipcRenderer.sendToHost(type, data)
  },
  on(type, handler) {
    let set = listeners.get(type)
    if (!set) {
      set = new Set()
      listeners.set(type, set)
    }
    set.add(handler)
    return () => {
      const current = listeners.get(type)
      if (!current) return
      current.delete(handler)
      if (current.size === 0) listeners.delete(type)
    }
  },
}

const HOST_CHANNELS = [
  'miniapp-theme',
  'miniapp-locale',
  'miniapp-backend-result',
  'miniapp-backend-event',
  'miniapp-backend-state',
  'miniapp-host-result',
  'miniapp-agent-result',
  'miniapp-agent-context-consumed',
  'miniapp-layout-result',
  'miniapp-ui-contextmenu-result',
  'composer-result',
  'miniapp-popover-msg',
  'miniapp-popover-closed',
  'miniapp-standalone-data',
] as const

for (const ch of HOST_CHANNELS) {
  ipcRenderer.on(ch, (_event, data: Record<string, unknown>) => {
    const set = listeners.get(ch)
    if (!set) return
    const payload = data && typeof data === 'object' ? data : {}
    for (const handler of [...set]) handler(payload)
  })
}

declare const __APP_VERSION__: string
declare const location: { search: string; host: string }

const params = new URLSearchParams(location.search)
const initialLocale = ((params.get('_locale') as SuperOneLocale | null) === 'zh' ? 'zh' : 'en')
const isLocal = params.get('_envLocal') !== '0'
const environment: SuperOneEnvironment = {
  environmentId: params.get('_envId') || 'local',
  isLocal,
  platform: {
    os: params.get('_envOs') || process.platform,
    arch: params.get('_envArch') || process.arch,
  },
}
const capabilities: SuperOneCapabilities = {
  isLocal,
  surface: 'desktop',
  desktopOverlays: true,
  popovers: true,
  layout: true,
  clipboard: true,
  startDrag: true,
  revealInFolder: isLocal,
  downloadFile: true,
}

const api = createSuperoneApi(transport, { version: __APP_VERSION__, environment, capabilities, initialLocale })

function parseJsonParam(name: string): unknown {
  const raw = params.get(name)
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

const callId = params.get('_toolCallId') || ''
const toolName = params.get('_toolName') || ''
if (params.has('_toolIntercept')) {
  let settled = false
  ;(api as unknown as Record<string, unknown>).tool = {
    phase: 'intercept',
    callId,
    toolName,
    data: parseJsonParam('_toolData'),
    submit(userInput: Record<string, unknown>) {
      if (settled) return
      settled = true
      transport.send('miniapp-tool-submit', { callId, userInput: userInput ?? {} })
    },
    cancel(reason?: string | null) {
      if (settled) return
      settled = true
      transport.send('miniapp-tool-cancel', { callId, reason: reason ?? null })
    },
  }
} else if (params.has('_toolResult')) {
  ;(api as unknown as Record<string, unknown>).tool = {
    phase: 'result',
    callId,
    toolName,
    data: parseJsonParam('_toolData'),
    close() { transport.send('miniapp-tool-result-close', { callId }) },
  }
} else if (params.has('_standalone')) {
  type StandaloneState = { args: Record<string, unknown> | null; result: unknown; error: string | null }
  let state: StandaloneState = { args: null, result: null, error: null }
  const subs = new Set<(value: StandaloneState) => void>()
  ;(api as unknown as Record<string, unknown>).tool = {
    phase: 'standalone',
    callId,
    toolName,
    getState: () => state,
    onDidChange(callback: (value: StandaloneState) => void) {
      subs.add(callback)
      return () => subs.delete(callback)
    },
  }
  transport.on('miniapp-standalone-data', (data) => {
    state = {
      args: (data.arguments as Record<string, unknown> | null) ?? null,
      result: data.result,
      error: typeof data.error === 'string' ? data.error : null,
    }
    subs.forEach((listener) => listener(state))
  })
}

if (params.get('_popover')) {
  delete (api.ui as Record<string, unknown>).showPopover
  const popoverData = parseJsonParam('_popoverData')
  const popoverMsgListeners: Array<(data: unknown) => void> = []
  ;(api as unknown as Record<string, unknown>).popover = {
    data: popoverData,
    postMessage(data: unknown) { transport.send('miniapp-popover-msg', { data }) },
    onMessage(cb: (data: unknown) => void) { popoverMsgListeners.push(cb) },
    close() { transport.send('miniapp-popover-close', {}) },
  }
  transport.on('miniapp-popover-msg', (d) => {
    popoverMsgListeners.forEach((cb) => cb(d.data))
  })
}

contextBridge.exposeInMainWorld('superone', api)
contextBridge.exposeInMainWorld('__superoneIpcToHost', (type: string, data: Record<string, unknown>) => {
  ipcRenderer.sendToHost(type, data)
})
installSuperoneMediaProbe(transport)
startSuperoneResize(transport)
startSuperoneReady(transport)
