import { parseBrowserPartition } from '@superone/shared/agent-types'
import { isLoopbackHost } from '@superone/shared/environment/loopback-tunnel'
import { ensureBrowserPartition } from './browser-profiles'
import { isOwnLoopbackPeer } from './loopback-peer-owner'
import { startLoopbackProxy, type LoopbackProxy } from './loopback-proxy'

/**
 * Routes the loopback hosts of a browser partition to a remote node. A
 * partition built with a `loopbackConnectionId` (`browserPartitionForProfile`)
 * gets a fixed SOCKS proxy for loopback only, one listener per node
 * (`loopback-proxy.ts`); every other host keeps its direct connection.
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

const proxies = new Map<string, Promise<LoopbackProxy>>()
const routes = new Map<string, Promise<void>>()
const ready = new Set<string>()

function proxyFor(connectionId: string): Promise<LoopbackProxy> {
  let proxy = proxies.get(connectionId)
  if (!proxy) {
    proxy = import('../environment')
      .then(({ getEnvironmentHost }) =>
        startLoopbackProxy({
          openStream: (port, handlers) => getEnvironmentHost().openLoopbackStream(connectionId, port, handlers),
          verifyPeer: isOwnLoopbackPeer,
        }),
      )
      .catch((err) => {
        proxies.delete(connectionId)
        throw err
      })
    proxies.set(connectionId, proxy)
  }
  return proxy
}

async function configure(partition: string, connectionId: string): Promise<void> {
  const proxy = await proxyFor(connectionId)
  const ses = ensureBrowserPartition(partition)
  await ses.setProxy({
    mode: 'fixed_servers',
    proxyRules: `socks5://127.0.0.1:${proxy.port}`,
    proxyBypassRules: LOOPBACK_PROXY_BYPASS_RULES,
  })
  ses.setCertificateVerifyProc((request, callback) => callback(loopbackCertificateVerdict(request.hostname)))
  ses.webRequest.onBeforeRequest({ urls: UNSPECIFIED_ADDRESS_URLS }, (details, callback) => callback(redirectUnspecifiedAddress(details.url)))
  await ses.closeAllConnections()
  ready.add(partition)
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
