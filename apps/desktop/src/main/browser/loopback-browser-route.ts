import { parseBrowserPartition } from '@superone/shared/agent-types'
import { isLoopbackHost } from '@superone/shared/environment/loopback-tunnel'
import { ensureBrowserPartition } from './browser-profiles'
import { isOwnLoopbackPeer } from './loopback-peer-owner'
import { startLoopbackH2Proxy, startLoopbackProxy, type LoopbackProxy } from './loopback-proxy'

/**
 * Routes the loopback hosts of a browser partition to a remote node. A
 * partition built with a `loopbackConnectionId` (`browserPartitionForProfile`)
 * gets a fixed proxy for loopback only, one listener per node and kind
 * (`loopback-proxy.ts`); every other host keeps its direct connection. The
 * proxy is HTTPS (HTTP/2) once the node is known to serve its HTTP/2 proxy,
 * and SOCKS5 otherwise, including while the node has not connected yet.
 * Design: docs/features/browser-loopback-tunnel.md.
 */

/**
 * `*` sends everything direct; the later `<-loopback>` takes the implicit
 * loopback bypass back out, link-local with it, which the two ranges restore.
 * The last matching rule wins. Chromium never asks a PAC script about loopback
 * hosts, so the split has to be made here, and a fixed proxy has no direct
 * retry: when the node is unreachable the page fails instead of loading this
 * machine's port of the same number.
 */
export const LOOPBACK_PROXY_BYPASS_RULES = '*,<-loopback>,169.254.0.0/16,fe80::/10'

/** `*://` matches only http and https, so the WebSocket schemes are listed too. */
const UNSPECIFIED_ADDRESS_URLS = ['http', 'https', 'ws', 'wss'].flatMap((scheme) => [
  `${scheme}://0.0.0.0/*`,
  `${scheme}://[::]/*`,
])

/**
 * A dev server often prints `http://0.0.0.0:3000`. The bypass rules do not
 * cover the unspecified address, so it would reach this machine: send it to
 * `localhost`, which the proxy carries. A WebSocket handshake cannot be
 * redirected and is cancelled.
 */
export function redirectUnspecifiedAddress(url: string): { cancel: true } | { redirectURL: string } {
  const target = new URL(url)
  if (target.protocol === 'ws:' || target.protocol === 'wss:') return { cancel: true }
  target.hostname = 'localhost'
  return { redirectURL: target.toString() }
}

/** Chromium's verdict codes for `setCertificateVerifyProc`. */
const CERT_TRUSTED = 0
const CERT_CHROMIUM_VERDICT = -3

/**
 * A node partition trusts any certificate for a loopback host. Such a host is
 * only ever reached through the node connection (the proxy has no direct
 * retry), which authenticates the node, so the certificate proves nothing a
 * dev server's self-signed one could. Accepting it lets an HTTPS dev server
 * load without a warning and over HTTP/2, which multiplexes every request on
 * one connection instead of HTTP/1.1's few. Other hosts keep Chromium's check.
 */
export function loopbackCertificateVerdict(hostname: string): number {
  return isLoopbackHost(hostname) ? CERT_TRUSTED : CERT_CHROMIUM_VERDICT
}

type ProxyKind = 'socks' | 'h2'
type EnvironmentHost = ReturnType<typeof import('../environment').getEnvironmentHost>

/** Listeners by `kind:connectionId`. */
const proxies = new Map<string, Promise<LoopbackProxy>>()
/** Configured partitions and the kind of proxy each points at now. */
const kinds = new Map<string, ProxyKind>()
const routes = new Map<string, Promise<void>>()
const ready = new Set<string>()
let watchingCapabilities = false

function proxyFor(host: EnvironmentHost, connectionId: string, kind: ProxyKind): Promise<LoopbackProxy> {
  const key = `${kind}:${connectionId}`
  let proxy = proxies.get(key)
  if (!proxy) {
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

/**
 * HTTP/2 when the connected node serves its proxy, SOCKS5 for a node with the
 * tunnel alone. A node not connected now keeps `current`: its capabilities are
 * unknown until it connects.
 */
async function proxyKind(host: EnvironmentHost, connectionId: string, current: ProxyKind = 'socks'): Promise<ProxyKind> {
  const offer = await host.loopbackOffer(connectionId)
  return offer === 'h2' ? 'h2' : offer === 'tunnel' ? 'socks' : current
}

async function pointProxy(host: EnvironmentHost, partition: string, connectionId: string, kind: ProxyKind): Promise<void> {
  const proxy = await proxyFor(host, connectionId, kind)
  const ses = ensureBrowserPartition(partition)
  await ses.setProxy({
    mode: 'fixed_servers',
    proxyRules: `${kind === 'h2' ? 'https' : 'socks5'}://127.0.0.1:${proxy.port}`,
    proxyBypassRules: LOOPBACK_PROXY_BYPASS_RULES,
  })
  // Connections pooled through the previous proxy would keep using it.
  await ses.closeAllConnections()
  kinds.set(partition, kind)
}

/**
 * Re-point a configured partition whose node turned out to serve another kind
 * of proxy. Queued on the route, so a webview mounting meanwhile waits for it.
 */
function repoint(host: EnvironmentHost, partition: string, connectionId: string): void {
  const recheck = async (): Promise<void> => {
    const current = kinds.get(partition)
    if (!current) return
    const next = await proxyKind(host, connectionId, current)
    if (next !== current) await pointProxy(host, partition, connectionId, next)
  }
  // A failed switch is retried when the node next connects.
  routes.set(partition, (routes.get(partition) ?? Promise.resolve()).then(recheck).catch(() => {}))
}

function watchCapabilities(host: EnvironmentHost): void {
  if (watchingCapabilities) return
  watchingCapabilities = true
  host.onStatusChange((snapshot) => {
    if (snapshot.state !== 'connected') return
    for (const partition of kinds.keys()) {
      if (parseBrowserPartition(partition)?.loopbackConnectionId === snapshot.connectionId) repoint(host, partition, snapshot.connectionId)
    }
  })
}

async function configure(partition: string, connectionId: string): Promise<void> {
  const host = (await import('../environment')).getEnvironmentHost()
  const ses = ensureBrowserPartition(partition)
  // Before the proxy: the HTTPS proxy's own certificate is a loopback one too.
  ses.setCertificateVerifyProc((request, callback) => callback(loopbackCertificateVerdict(request.hostname)))
  ses.webRequest.onBeforeRequest({ urls: UNSPECIFIED_ADDRESS_URLS }, (details, callback) => callback(redirectUnspecifiedAddress(details.url)))
  watchCapabilities(host)
  await pointProxy(host, partition, connectionId, await proxyKind(host, connectionId))
  ready.add(partition)
  // The node may have connected while the proxy was being set.
  repoint(host, partition, connectionId)
}

/**
 * Make `partition` ready to load pages. Resolves at once for a partition that
 * targets this machine. For a node's partition it resolves once the session's
 * proxy is in place, whether or not the node is reachable now: a webview must
 * not start loading before then, or its first request would go direct.
 */
export function ensureLoopbackRoute(partition: string): Promise<void> {
  const connectionId = parseBrowserPartition(partition)?.loopbackConnectionId
  if (!connectionId) return Promise.resolve()
  let route = routes.get(partition)
  if (!route) {
    route = configure(partition, connectionId).catch((err) => {
      routes.delete(partition)
      throw err
    })
    routes.set(partition, route)
  }
  return route
}

/**
 * Whether a webview may attach to `partition` now. False for a node's
 * partition whose proxy is not in place yet; the renderer awaits
 * {@link ensureLoopbackRoute} before it mounts one.
 */
export function isLoopbackRouteReady(partition: string): boolean {
  return !parseBrowserPartition(partition)?.loopbackConnectionId || ready.has(partition)
}
