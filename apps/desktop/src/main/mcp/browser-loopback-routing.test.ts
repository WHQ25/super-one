import { beforeEach, describe, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({ connection: null as string | null, serves: true, servesH2: false }))

vi.mock('./artifact-registry', () => ({ currentHostActionConnection: () => host.connection }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    servesLoopbackTunnel: (connectionId: string) => host.serves && connectionId === 'node-1',
    servesLoopbackH2Proxy: (connectionId: string) => host.serves && host.servesH2 && connectionId === 'node-1',
  }),
}))

import { localhostOf, loopbackRouting, withLocalhost } from './browser-loopback-routing'

beforeEach(() => {
  host.connection = null
  host.serves = true
  host.servesH2 = false
})

describe('loopbackRouting', () => {
  it('leaves a desktop session alone whatever it asks for', async () => {
    expect(await loopbackRouting(undefined, 'http://localhost:3000/')).toEqual({})
    expect(await loopbackRouting('session', 'http://localhost:3000/')).toEqual({})
    expect(await loopbackRouting('desktop', 'https://example.com/')).toEqual({})
  })

  it('sends a remote session\'s loopback URL to its own machine by default', async () => {
    host.connection = 'node-1'
    for (const url of ['https://localhost:3000/', 'https://127.0.0.1:8080/x', 'https://[::1]:5173/', 'https://0.0.0.0:3000/', 'https://app.localhost/']) {
      expect(await loopbackRouting(undefined, url)).toEqual({ loopbackConnectionId: 'node-1' })
    }
  })

  it('suggests https for a plain-http loopback page on the node, which HTTP/2 loads far faster', async () => {
    host.connection = 'node-1'
    for (const url of ['http://localhost:3000/', 'http://127.0.0.1:8080/x', 'http://[::1]:5173/', 'http://0.0.0.0:3000/']) {
      const routing = await loopbackRouting(undefined, url)
      expect(routing.loopbackConnectionId).toBe('node-1')
      expect(routing.note).toMatch(/serve it over https/)
    }
    // Only where the tunnel carries the page: not for the desktop, nor for a non-loopback URL.
    expect((await loopbackRouting('desktop', 'http://localhost:3000/')).note).toBeUndefined()
    expect((await loopbackRouting('session', 'http://192.168.1.10:3000/')).note).toBeUndefined()
  })

  it('has no https advice for a node whose HTTP/2 proxy multiplexes plain http already', async () => {
    host.connection = 'node-1'
    host.servesH2 = true
    expect(await loopbackRouting(undefined, 'http://localhost:3000/')).toEqual({ loopbackConnectionId: 'node-1' })
  })

  it('keeps the tab where it is for any other URL, so the profile\'s sign-ins are not left behind', async () => {
    host.connection = 'node-1'
    expect(await loopbackRouting(undefined, 'https://github.com/')).toEqual({})
    expect(await loopbackRouting(undefined, 'http://192.168.1.10:3000/')).toEqual({})
    expect(await loopbackRouting(undefined, null)).toEqual({})
  })

  it('follows an explicit choice either way', async () => {
    host.connection = 'node-1'
    expect(await loopbackRouting('desktop', 'http://localhost:3000/')).toEqual({ loopbackConnectionId: null })
    expect(await loopbackRouting('session', 'https://github.com/')).toEqual({ loopbackConnectionId: 'node-1' })
    expect(await loopbackRouting('session', null)).toEqual({ loopbackConnectionId: 'node-1' })
  })

  it('says so when the node has no tunnel: a note by default, an error when asked for', async () => {
    host.connection = 'node-1'
    host.serves = false
    const byDefault = await loopbackRouting(undefined, 'http://localhost:3000/')
    expect(byDefault.loopbackConnectionId).toBeUndefined()
    expect(byDefault.note).toMatch(/user's desktop/)
    expect((await loopbackRouting('session', 'http://localhost:3000/')).error).toMatch(/does not offer the loopback tunnel/)
    // Nothing to report when the URL would not have gone to the node anyway.
    expect(await loopbackRouting(undefined, 'https://github.com/')).toEqual({})
  })
})

describe('localhostOf', () => {
  it('names the target from the calling session\'s side', () => {
    expect(localhostOf(null)).toEqual({})
    expect(localhostOf('node-1')).toEqual({ localhost: 'other-node' })
    host.connection = 'node-1'
    expect(localhostOf(null)).toEqual({ localhost: 'desktop' })
    expect(localhostOf('node-1')).toEqual({ localhost: 'session' })
    expect(localhostOf('node-2')).toEqual({ localhost: 'other-node' })
  })

  it('replaces the internal id in a result', () => {
    host.connection = 'node-1'
    expect(withLocalhost({ tab: 'browser-1', loopbackConnectionId: 'node-1' })).toEqual({ tab: 'browser-1', localhost: 'session' })
  })
})
