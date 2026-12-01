import { beforeEach, describe, expect, it, vi } from 'vitest'
import { browserPartitionForProfile, parseBrowserPartition } from '@superone/shared/agent-types'

const state = vi.hoisted(() => ({
  served: new Map<string, 'none' | 'tunnel' | 'h2'>(),
  statusListeners: [] as Array<(snapshot: { connectionId: string; state: string }) => void>,
  proxyRules: [] as string[],
  closed: 0,
  /** Runs once inside the next `setProxy`, while the route is being set. */
  duringSetProxy: null as (() => void) | null,
}))

vi.mock('./browser-profiles', () => ({
  ensureBrowserPartition: () => ({
    setProxy: async (config: { proxyRules: string }) => {
      state.proxyRules.push(config.proxyRules)
      const during = state.duringSetProxy
      state.duringSetProxy = null
      during?.()
    },
    closeAllConnections: async () => { state.closed += 1 },
    setCertificateVerifyProc: () => {},
    webRequest: { onBeforeRequest: () => {} },
  }),
}))

vi.mock('./loopback-proxy', () => ({
  startLoopbackProxy: async () => ({ port: 1080, close: async () => {} }),
  startLoopbackH2Proxy: async () => ({ port: 1443, close: async () => {} }),
}))

vi.mock('../environment', () => ({
  getEnvironmentHost: () => ({
    loopbackOffer: async (id: string) => {
      const served = state.served.get(id) ?? 'none'
      return served === 'none' ? null : served
    },
    onStatusChange: (listener: (snapshot: { connectionId: string; state: string }) => void) => {
      state.statusListeners.push(listener)
      return () => {}
    },
    openLoopbackStream: () => null,
  }),
}))

const { ensureLoopbackRoute, isLoopbackRouteReady, loopbackCertificateVerdict } = await import('./loopback-browser-route')

/** The node of `partition` reached `status`; resolves once the route settled. */
async function statusChanged(partition: string, status = 'connected'): Promise<void> {
  const connectionId = partition.split('@')[1]!
  for (const listener of state.statusListeners) listener({ connectionId, state: status })
  await ensureLoopbackRoute(partition)
}

beforeEach(() => {
  state.proxyRules.length = 0
  state.closed = 0
})

describe('browser partitions with a loopback target', () => {
  it('keeps the profile partitions unchanged and adds the node to a targeted one', () => {
    expect(browserPartitionForProfile()).toBe('persist:browser')
    expect(browserPartitionForProfile('work')).toBe('persist:browser-work')
    expect(browserPartitionForProfile('default', 'c0ffee-1')).toBe('persist:browser@c0ffee-1')
    expect(browserPartitionForProfile('work', 'c0ffee-1')).toBe('persist:browser-work@c0ffee-1')
  })

  it('parses back what it built and rejects everything else', () => {
    expect(parseBrowserPartition('persist:browser')).toEqual({ profileId: 'default', loopbackConnectionId: null })
    expect(parseBrowserPartition('persist:browser-work@c0ffee-1')).toEqual({ profileId: 'work', loopbackConnectionId: 'c0ffee-1' })
    expect(parseBrowserPartition('persist:browser@c0ffee-1')).toEqual({ profileId: 'default', loopbackConnectionId: 'c0ffee-1' })
    for (const bad of ['persist:miniapp', 'persist:browser-', 'persist:browser@', 'persist:browser-a@b@c', 'persist:browser-a/../b', 'browser']) {
      expect(parseBrowserPartition(bad)).toBeNull()
    }
  })
})

describe('certificates in a node partition', () => {
  it('trusts any certificate for a loopback host, which only the node connection reaches', () => {
    for (const host of ['localhost', 'app.localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]']) {
      expect(loopbackCertificateVerdict(host)).toBe(0)
    }
  })

  it('leaves every other host to Chromium', () => {
    for (const host of ['example.com', 'localhost.example.com', '10.0.0.1', '0.0.0.0', '169.254.1.1']) {
      expect(loopbackCertificateVerdict(host)).toBe(-3)
    }
  })
})

describe('the proxy of a node partition', () => {
  it('is the HTTPS proxy for a node that serves the HTTP/2 proxy', async () => {
    state.served.set('nodeh2', 'h2')
    const partition = 'persist:browser@nodeh2'
    await ensureLoopbackRoute(partition)
    expect(state.proxyRules).toEqual(['https://127.0.0.1:1443'])
    expect(isLoopbackRouteReady(partition)).toBe(true)
  })

  it('starts on SOCKS while the node is offline and switches once it connects with the HTTP/2 proxy', async () => {
    state.served.set('later', 'none')
    const partition = 'persist:browser@later'
    await ensureLoopbackRoute(partition)
    expect(state.proxyRules).toEqual(['socks5://127.0.0.1:1080'])

    await statusChanged(partition, 'backoff')
    expect(state.proxyRules).toEqual(['socks5://127.0.0.1:1080'])

    state.served.set('later', 'h2')
    await statusChanged(partition)
    expect(state.proxyRules).toEqual(['socks5://127.0.0.1:1080', 'https://127.0.0.1:1443'])
    expect(state.closed).toBe(2)

    // Going offline keeps the HTTP/2 proxy; a node back without it returns to SOCKS.
    state.served.set('later', 'none')
    await statusChanged(partition, 'disconnected')
    await statusChanged(partition)
    expect(state.proxyRules).toHaveLength(2)
    state.served.set('later', 'tunnel')
    await statusChanged(partition)
    expect(state.proxyRules.at(-1)).toBe('socks5://127.0.0.1:1080')
  })

  it('catches a node that connects while the first proxy is being set', async () => {
    state.served.set('racing', 'none')
    const partition = 'persist:browser@racing'
    state.duringSetProxy = () => state.served.set('racing', 'h2')
    await ensureLoopbackRoute(partition)
    await ensureLoopbackRoute(partition)
    expect(state.proxyRules).toEqual(['socks5://127.0.0.1:1080', 'https://127.0.0.1:1443'])
  })

  it('is not set for a partition that targets this machine', async () => {
    await ensureLoopbackRoute('persist:browser')
    expect(state.proxyRules).toEqual([])
    expect(isLoopbackRouteReady('persist:browser')).toBe(true)
  })
})
