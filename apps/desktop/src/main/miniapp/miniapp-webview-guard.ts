import { join, resolve } from 'path'
import { session, shell, type BrowserWindow } from 'electron'
import { miniAppPartition } from '@superone/shared/miniapp-url'
import log from '../logger'
import { ensureMiniAppLoopbackRoute } from './miniapp-loopback-route'
import { resolveMiniAppOrigin, type RegisteredMiniAppOrigin } from './miniapp-origin-registry'
import { registerMiniAppProtocolHandlers } from './miniapp-protocol'

const registeredPartitions = new Set<string>()

export function ensureMiniAppPartition(partition: string, origin?: RegisteredMiniAppOrigin): void {
  if (!registeredPartitions.has(partition)) {
    registerMiniAppProtocolHandlers(session.fromPartition(partition).protocol)
    registeredPartitions.add(partition)
  }
  if (origin?.isDev && origin.loopbackConnectionId && origin.loopbackTunnelV1) {
    void ensureMiniAppLoopbackRoute(partition, origin.loopbackConnectionId).catch((err) => {
      log.warn('[miniapp-webview] loopback route setup failed for %s: %s', partition, String(err))
    })
  }
}

export interface WebviewAttachParams {
  src: string
  partition: string
  preload: string
  expectedPreload: string
  resolveOrigin?: (originHost: string) => RegisteredMiniAppOrigin | null
}

export type WebviewAttachDecision =
  | { kind: 'miniapp'; appId: string; environmentId: string; partition: string; origin: RegisteredMiniAppOrigin }
  | { kind: 'foreign' }
  | { kind: 'blocked'; reason: string }

export function miniAppPreloadPath(): string {
  return join(__dirname, '../preload/miniapp-preload.js')
}

export function evaluateWebviewAttach(params: WebviewAttachParams): WebviewAttachDecision {
  const hasPreload = params.preload.length > 0
  const isMiniAppPreload = hasPreload && resolve(params.preload) === resolve(params.expectedPreload)
  if (hasPreload && !isMiniAppPreload) {
    return { kind: 'blocked', reason: 'preload is not the mini-app preload' }
  }

  let originHost = ''
  try {
    const src = new URL(params.src)
    if (src.protocol === 'superone-app:') originHost = src.host
  } catch { /* src is not a URL */ }

  const claimsMiniApp = originHost !== '' || params.partition.startsWith('persist:miniapp-') || isMiniAppPreload
  if (!claimsMiniApp) return { kind: 'foreign' }

  if (!originHost) return { kind: 'blocked', reason: 'src is not a superone-app:// mini-app URL' }

  const resolveOrigin = params.resolveOrigin ?? resolveMiniAppOrigin
  const registered = resolveOrigin(originHost)
  if (!registered) return { kind: 'blocked', reason: `unregistered mini-app origin ${originHost}` }

  const expectedPartition = miniAppPartition(registered.environmentId, registered.appId)
  if (params.partition !== expectedPartition) {
    return { kind: 'blocked', reason: `partition must be ${expectedPartition}` }
  }
  if (!isMiniAppPreload) return { kind: 'blocked', reason: 'preload is not the mini-app preload' }
  return {
    kind: 'miniapp',
    appId: registered.appId,
    environmentId: registered.environmentId,
    partition: expectedPartition,
    origin: registered,
  }
}

export function attachMiniAppWebviewGuards(win: BrowserWindow): void {
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const decision = evaluateWebviewAttach({
      src: params.src ?? '',
      partition: (params as { partition?: string }).partition ?? '',
      preload: typeof webPreferences.preload === 'string' ? webPreferences.preload : '',
      expectedPreload: miniAppPreloadPath(),
    })
    if (decision.kind === 'blocked') {
      event.preventDefault()
      log.warn('[miniapp-webview] blocked attachment src=%s: %s', params.src, decision.reason)
      return
    }
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.webviewTag = false
    if (decision.kind === 'foreign') return
    ensureMiniAppPartition(decision.partition, decision.origin)
    webPreferences.sandbox = true
  })

  win.webContents.on('did-attach-webview', (_event, contents) => {
    let allowedHost = ''
    try {
      const current = new URL(contents.getURL())
      if (current.protocol === 'superone-app:') allowedHost = current.host
    } catch { /* attached URL is not a URL */ }
    if (!allowedHost) return
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event, url) => {
      try {
        const next = new URL(url)
        if (next.protocol !== 'superone-app:' || next.host !== allowedHost) event.preventDefault()
      } catch {
        event.preventDefault()
      }
    })
  })
}
