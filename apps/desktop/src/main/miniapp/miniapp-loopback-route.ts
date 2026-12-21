import { session } from 'electron'
import { LOOPBACK_PROXY_BYPASS_RULES, loopbackCertificateVerdict } from '../browser/loopback-browser-route'
import { isOwnLoopbackPeer } from '../browser/loopback-peer-owner'
import { startLoopbackH2Proxy, startLoopbackProxy, type LoopbackProxy } from '../browser/loopback-proxy'

type ProxyKind = 'socks' | 'h2'

const proxies = new Map<string, Promise<LoopbackProxy>>()
const configured = new Map<string, Promise<void>>()

async function proxyFor(connectionId: string, kind: ProxyKind): Promise<LoopbackProxy> {
  const key = `${kind}:${connectionId}`
  let proxy = proxies.get(key)
  if (!proxy) {
    const { getEnvironmentHost } = await import('../environment')
    const host = getEnvironmentHost()
    proxy = (kind === 'h2'
      ? startLoopbackH2Proxy({
          openStream: (handlers) => host.openLoopbackStream(connectionId, { proxy: 'h2c' }, handlers),
          verifyPeer: isOwnLoopbackPeer,
        })
      : startLoopbackProxy({
          openStream: (port, handlers) => host.openLoopbackStream(connectionId, { port }, handlers),
          verifyPeer: isOwnLoopbackPeer,
        })
    ).catch((err) => {
      proxies.delete(key)
      throw err
    })
    proxies.set(key, proxy)
  }
  return proxy
}

async function configureMiniAppLoopback(partition: string, connectionId: string): Promise<void> {
  const { getEnvironmentHost } = await import('../environment')
  const host = getEnvironmentHost()
  const offer = await host.loopbackOffer(connectionId).catch(() => null)
  if (offer !== 'h2' && offer !== 'tunnel') return
  const kind: ProxyKind = offer === 'h2' ? 'h2' : 'socks'
  const proxy = await proxyFor(connectionId, kind)
  const ses = session.fromPartition(partition)
  ses.setCertificateVerifyProc((request, callback) => callback(loopbackCertificateVerdict(request.hostname)))
  await ses.setProxy({
    mode: 'fixed_servers',
    proxyRules: `${kind === 'h2' ? 'https' : 'socks5'}://127.0.0.1:${proxy.port}`,
    proxyBypassRules: LOOPBACK_PROXY_BYPASS_RULES,
  })
  await ses.closeAllConnections()
}

export function ensureMiniAppLoopbackRoute(partition: string, connectionId: string): Promise<void> {
  const key = `${partition}\0${connectionId}`
  let route = configured.get(key)
  if (!route) {
    route = configureMiniAppLoopback(partition, connectionId).catch((err) => {
      configured.delete(key)
      throw err
    })
    configured.set(key, route)
  }
  return route
}

export function clearMiniAppLoopbackRoutesForPartition(partition: string): void {
  const prefix = `${partition}\0`
  for (const key of configured.keys()) {
    if (key.startsWith(prefix)) configured.delete(key)
  }
}
