import type {
  SuperOne,
  SuperOneAgentContextOptions,
  SuperOneCapabilities,
  SuperOneContextMenuItem,
  SuperOneEnvironment,
  SuperOneLayoutRequest,
  SuperOneLayoutResult,
  SuperOneLayoutSnapshot,
  SuperOneLocale,
  SuperOnePopoverHandle,
  SuperOneThemeVars,
  SuperOneToastType,
} from '../miniapp-author-api'
import {
  buildFilenamePillPng,
  createEmitterList,
  createGuestComposerApi,
  dragBasename,
  IMAGE_EXT,
} from './guest-helpers'
import {
  createBackendRpcClient,
  createMiniAppRequestClient,
  type MiniAppGuestTransport,
} from './transport'

export interface SuperOneInitOptions {
  version: string
  environment: SuperOneEnvironment
  capabilities: SuperOneCapabilities
  initialLocale?: SuperOneLocale
}

const REMOVED_NODE_ERROR =
  'window.superone.node was removed in Mini-App API v2. Use window.superone.backend.call() and window.superone.backend.on() instead.'

function unsupportedError(feature: string): Error {
  return new Error(`Capability "${feature}" is not supported on this surface`)
}

export function createSuperoneApi(
  transport: MiniAppGuestTransport,
  init: SuperOneInitOptions,
): SuperOne {
  const { version, environment, capabilities } = init
  const requestClient = createMiniAppRequestClient(transport)
  const backend = createBackendRpcClient(transport, requestClient)
  const darkModeEvents = createEmitterList<boolean>()
  const themeEvents = createEmitterList<SuperOneThemeVars>()
  const localeEvents = createEmitterList<SuperOneLocale>()
  const contextConsumedEvents = createEmitterList<void>()
  let currentLocale: SuperOneLocale = init.initialLocale ?? 'en'

  transport.on('miniapp-theme', (data) => {
    if (typeof document !== 'undefined') {
      const root = document.documentElement
      if (data.isDark) root.classList.add('dark')
      else root.classList.remove('dark')
      const vars = data.vars as Record<string, string> | undefined
      if (vars) {
        for (const key of Object.keys(vars)) {
          root.style.setProperty(`--${key}`, vars[key])
        }
      }
    }
    darkModeEvents.emit(Boolean(data.isDark))
    themeEvents.emit((data.vars as SuperOneThemeVars | undefined) ?? {})
  })

  transport.on('miniapp-locale', (data) => {
    const next = data.locale
    if ((next !== 'en' && next !== 'zh') || next === currentLocale) return
    currentLocale = next
    localeEvents.emit(currentLocale)
  })

  transport.on('miniapp-agent-context-consumed', () => {
    contextConsumedEvents.emit(undefined)
  })

  let activePopover: {
    msgListeners: Array<(data: unknown) => void>
    closeListeners: Array<() => void>
    closed: boolean
  } | null = null

  transport.on('miniapp-popover-msg', (data) => {
    if (!activePopover) return
    for (const cb of [...activePopover.msgListeners]) cb(data.data)
  })

  transport.on('miniapp-popover-closed', () => {
    if (!activePopover) return
    const current = activePopover
    activePopover = null
    current.closed = true
    for (const cb of [...current.closeListeners]) cb()
  })

  const dismissPopover = (): void => {
    if (!activePopover) return
    const current = activePopover
    activePopover = null
    current.closed = true
    for (const cb of [...current.closeListeners]) cb()
  }

  const hostRequest = <T = void>(reqType: string, data?: Record<string, unknown>): Promise<T> =>
    requestClient.request<T>(reqType, 'miniapp-host-result', data)

  const agentRequest = <T = void>(reqType: string, data?: Record<string, unknown>): Promise<T> =>
    requestClient.request<T>(reqType, 'miniapp-agent-result', data)

  const api: SuperOne = {
    version: version || '0.0.0',
    environment,
    capabilities,
    backend: {
      call: backend.call,
      on: backend.on,
      onStateChange: backend.onStateChange,
    },
    composer: createGuestComposerApi(transport),
    agent: {
      sendPrompt(text: string): Promise<void> {
        return agentRequest<void>('miniapp-agent-send-prompt', { text })
      },
      setContext(opts: SuperOneAgentContextOptions): Promise<void> {
        return agentRequest<void>('miniapp-agent-set-context', { ...opts })
      },
      clearContext(): Promise<void> {
        return agentRequest<void>('miniapp-agent-clear-context', {})
      },
      onContextConsumed(handler: () => void): () => void {
        return contextConsumedEvents.subscribe(handler)
      },
    },
    host: {
      toast(message: string, type?: SuperOneToastType): Promise<void> {
        return hostRequest<void>('miniapp-host-toast', { message, type: type ?? 'info' })
      },
      openExternal(url: string): Promise<void> {
        return hostRequest<void>('miniapp-host-open-external', { url })
      },
      clipboard: {
        read(): Promise<string> {
          if (!capabilities.clipboard) return Promise.reject(unsupportedError('clipboard'))
          return hostRequest<string>('miniapp-host-clipboard-read', {})
        },
        write(text: string): Promise<void> {
          if (!capabilities.clipboard) return Promise.reject(unsupportedError('clipboard'))
          return hostRequest<void>('miniapp-host-clipboard-write', { text })
        },
      },
      revealInFolder(path: string): Promise<void> {
        if (!capabilities.revealInFolder) return Promise.reject(unsupportedError('revealInFolder'))
        return hostRequest<void>('miniapp-host-reveal-in-folder', { path })
      },
      downloadFile(path: string): Promise<void> {
        if (!capabilities.downloadFile) return Promise.reject(unsupportedError('downloadFile'))
        return hostRequest<void>('miniapp-host-download-file', { path })
      },
    },
    layout: {
      snapshot(): Promise<SuperOneLayoutSnapshot> {
        if (!capabilities.layout) return Promise.reject(unsupportedError('layout'))
        return requestClient.request<SuperOneLayoutSnapshot>(
          'miniapp-layout-snapshot',
          'miniapp-layout-result',
          {},
        )
      },
      act(request: SuperOneLayoutRequest): Promise<SuperOneLayoutResult> {
        if (!capabilities.layout) return Promise.reject(unsupportedError('layout'))
        return requestClient.request<SuperOneLayoutResult>(
          'miniapp-layout-act',
          'miniapp-layout-result',
          { request },
        )
      },
    },
    locale: {
      get(): SuperOneLocale {
        return currentLocale
      },
      onChange(callback: (locale: SuperOneLocale) => void): () => void {
        return localeEvents.subscribe(callback)
      },
    },
    theme: {
      getVars(): SuperOneThemeVars {
        if (typeof document === 'undefined') return {}
        const style = document.documentElement.style
        const vars: SuperOneThemeVars = {}
        for (let i = 0; i < style.length; i++) {
          const prop = style[i]
          if (prop.startsWith('--')) vars[prop.slice(2)] = style.getPropertyValue(prop).trim()
        }
        return vars
      },
      onChange(callback: (vars: SuperOneThemeVars) => void): () => void {
        return themeEvents.subscribe(callback)
      },
    },
    ui: {
      showTooltip(anchorRect, text, side): void {
        if (!capabilities.desktopOverlays) return
        transport.send('miniapp-ui-tooltip-show', { anchorRect, text, side: side ?? 'top' })
      },
      hideTooltip(): void {
        if (!capabilities.desktopOverlays) return
        transport.send('miniapp-ui-tooltip-hide', {})
      },
      startDrag(paths: string | string[], opts?: { iconPng?: ArrayBuffer; scaleFactor?: number }): void {
        if (!capabilities.startDrag) return
        const list = (Array.isArray(paths) ? paths : [paths]).filter((p) => typeof p === 'string' && p.length > 0)
        if (list.length === 0) return
        const msg: Record<string, unknown> = { paths: list }
        if (opts?.iconPng) {
          msg.iconPng = opts.iconPng
          msg.scaleFactor = opts.scaleFactor ?? 1
        } else if (!IMAGE_EXT.test(list[0])) {
          const pill = buildFilenamePillPng(dragBasename(list[0]))
          if (pill) {
            msg.iconPng = pill.buffer
            msg.scaleFactor = pill.scaleFactor
          }
        }
        transport.send('miniapp-ui-start-drag', msg)
      },
      showContextMenu(
        position: { x: number; y: number },
        items: SuperOneContextMenuItem[],
      ): Promise<string | null> {
        if (!capabilities.desktopOverlays) return Promise.resolve(null)
        return requestClient
          .request<string | null | undefined>(
            'miniapp-ui-contextmenu',
            'miniapp-ui-contextmenu-result',
            { position, items },
            { resultKey: 'itemId' },
          )
          .then((value) => (value != null ? value : null))
      },
      showPopover(options): SuperOnePopoverHandle {
        if (!capabilities.popovers) throw unsupportedError('popovers')
        dismissPopover()
        const state = {
          msgListeners: [] as Array<(data: unknown) => void>,
          closeListeners: [] as Array<() => void>,
          closed: false,
        }
        activePopover = state
        transport.send('miniapp-popover-show', {
          template: options.template,
          data: options.data,
          anchorRect: options.anchorRect,
          side: options.side,
          align: options.align,
          width: options.width,
          maxHeight: options.maxHeight,
        })
        return {
          postMessage(data: unknown): void {
            if (!state.closed) transport.send('miniapp-popover-msg', { data })
          },
          onMessage(cb: (data: unknown) => void): void {
            state.msgListeners.push(cb)
          },
          close(): void {
            if (state.closed) return
            state.closed = true
            if (activePopover === state) activePopover = null
            transport.send('miniapp-popover-close', {})
            for (const cb of [...state.closeListeners]) cb()
          },
          onClose(cb: () => void): void {
            state.closeListeners.push(cb)
          },
        }
      },
    },
    isDarkMode(): boolean {
      return typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
    },
    onDarkModeChange(callback: (isDark: boolean) => void): () => void {
      return darkModeEvents.subscribe(callback)
    },
  }

  Object.defineProperty(api, 'node', {
    enumerable: false,
    configurable: false,
    get() {
      throw new Error(REMOVED_NODE_ERROR)
    },
  })

  return api
}
