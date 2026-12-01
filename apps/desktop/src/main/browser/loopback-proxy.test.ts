import { createServer as createHttpServer } from 'node:http'
import { connect as connectH2, type IncomingHttpHeaders } from 'node:http2'
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { TunnelMux } from '@superone/shared/environment/loopback-tunnel'
import { createLoopbackTunnelServer } from '@superone/runtime/server/loopback-tunnel'
import { isOwnLoopbackPeer } from './loopback-peer-owner'
import { startLoopbackH2Proxy, startLoopbackProxy, type LoopbackProxy } from './loopback-proxy'

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

async function listen(onConnection: (socket: Socket) => void): Promise<number> {
  const server: Server = createServer({ allowHalfOpen: true }, onConnection)
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

/**
 * The whole path in one process: a proxy whose streams go through a controller
 * mux to a node tunnel server, standing in for the node connection.
 */
async function proxyToNode(opts: { verifyPeer?: (socket: Socket) => Promise<boolean>; online?: () => boolean } = {}): Promise<LoopbackProxy> {
  const node = createLoopbackTunnelServer({
    send: (frame) => setImmediate(() => controller.receive(frame)),
    allowed: () => true,
  })
  const controller: TunnelMux = new TunnelMux({ send: (frame) => setImmediate(() => node.receive(frame)) })
  const proxy = await startLoopbackProxy({
    openStream: (port, handlers) => (opts.online?.() === false ? null : controller.open({ port }, handlers)),
    verifyPeer: opts.verifyPeer,
  })
  closers.push(() => proxy.close())
  return proxy
}

/** Speak SOCKS5 to the proxy; resolves with the reply code and everything after the reply. */
function socksConnect(proxyPort: number, request: Buffer, payload?: Buffer): Promise<{ code: number | null; body: Buffer }> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port: proxyPort, allowHalfOpen: true })
    let received = Buffer.alloc(0)
    let greeted = false
    let sentPayload = false
    socket.on('connect', () => socket.write(Buffer.from([5, 1, 0])))
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk])
      if (!greeted && received.length >= 2) {
        greeted = true
        received = received.subarray(2)
        socket.write(request)
      }
      if (greeted && !sentPayload && received.length >= 10 && received[1] === 0 && payload) {
        sentPayload = true
        socket.end(payload)
      }
    })
    socket.on('end', () => socket.end())
    socket.on('error', () => {})
    socket.on('close', () => resolve({ code: received.length >= 2 ? received[1]! : null, body: received.subarray(10) }))
  })
}

const domainRequest = (host: string, port: number): Buffer =>
  Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), Buffer.from(host, 'latin1'), Buffer.from([port >> 8, port & 0xff])])
const ipv4Request = (octets: number[], port: number): Buffer =>
  Buffer.from([5, 1, 0, 1, ...octets, port >> 8, port & 0xff])

describe('startLoopbackProxy', () => {
  it('carries a localhost CONNECT to the node port and the reply back', async () => {
    const reply = Buffer.alloc(400 * 1024, 'n')
    const requests: Buffer[] = []
    const port = await listen((socket) => {
      socket.on('data', (chunk) => requests.push(chunk))
      socket.on('end', () => socket.end(reply))
    })
    const proxy = await proxyToNode()
    const result = await socksConnect(proxy.port, domainRequest('localhost', port), Buffer.from('GET / HTTP/1.1\r\n\r\n'))
    expect(result.code).toBe(0)
    expect(Buffer.concat(requests).toString()).toBe('GET / HTTP/1.1\r\n\r\n')
    expect(result.body.equals(reply)).toBe(true)
  })

  it('accepts 127.0.0.1 by address', async () => {
    const port = await listen((socket) => socket.resume().end('ok'))
    const proxy = await proxyToNode()
    const result = await socksConnect(proxy.port, ipv4Request([127, 0, 0, 1], port), Buffer.from('x'))
    expect(result.code).toBe(0)
    expect(result.body.toString()).toBe('ok')
  })

  it('refuses every host that is not loopback, without opening a stream', async () => {
    let opened = 0
    const proxy = await startLoopbackProxy({ openStream: () => { opened += 1; return null } })
    closers.push(() => proxy.close())
    for (const request of [domainRequest('example.com', 80), ipv4Request([10, 0, 0, 5], 80), ipv4Request([169, 254, 169, 254], 80), ipv4Request([0, 0, 0, 0], 80)]) {
      expect((await socksConnect(proxy.port, request)).code).toBe(2)
    }
    expect(opened).toBe(0)
  })

  it('reports a port nothing listens on as refused, and an unreachable node as a failure', async () => {
    const port = await listen(() => {})
    await closers.pop()!()
    expect((await socksConnect((await proxyToNode()).port, domainRequest('localhost', port))).code).toBe(5)
    expect((await socksConnect((await proxyToNode({ online: () => false })).port, domainRequest('localhost', port))).code).toBe(1)
  })

  it('drops a peer that fails verification before reading anything', async () => {
    const proxy = await proxyToNode({ verifyPeer: async () => false })
    expect((await socksConnect(proxy.port, domainRequest('localhost', 80))).code).toBeNull()
  })

  it('rejects commands other than CONNECT', async () => {
    const proxy = await proxyToNode()
    const bind = Buffer.from([5, 2, 0, 1, 127, 0, 0, 1, 0, 80])
    expect((await socksConnect(proxy.port, bind)).code).toBe(7)
  })
})

/** The HTTPS proxy, its stream going through a controller mux to a node tunnel server. */
async function h2ProxyToNode(opts: { verifyPeer?: (socket: Socket) => Promise<boolean>; online?: () => boolean } = {}): Promise<LoopbackProxy> {
  const node = createLoopbackTunnelServer({
    send: (frame) => setImmediate(() => controller.receive(frame)),
    allowed: () => true,
  })
  const controller: TunnelMux = new TunnelMux({ send: (frame) => setImmediate(() => node.receive(frame)) })
  const proxy = await startLoopbackH2Proxy({
    openStream: (handlers) => (opts.online?.() === false ? null : controller.open({ proxy: 'h2c' }, handlers)),
    verifyPeer: opts.verifyPeer,
  })
  closers.push(async () => {
    await proxy.close()
    controller.close()
    node.close()
  })
  return proxy
}

/** Ask the proxy for `http://localhost:<port><path>` the way Chromium does over HTTP/2. */
function viaH2Proxy(proxyPort: number, requests: Array<{ port: number; path: string }>): Promise<Array<{ status: number; body: string }>> {
  const session = connectH2(`https://127.0.0.1:${proxyPort}`, { rejectUnauthorized: false })
  session.on('error', () => {})
  closers.push(async () => { session.destroy() })
  return Promise.all(requests.map(({ port, path }) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = session.request({ ':method': 'GET', ':scheme': 'http', ':authority': `localhost:${port}`, ':path': path })
    let status = 0
    let body = ''
    req.on('response', (headers: IncomingHttpHeaders) => { status = Number(headers[':status']) })
    req.on('data', (chunk: Buffer) => { body += chunk.toString() })
    req.on('end', () => resolve({ status, body }))
    req.on('error', reject)
    req.end()
  })))
}

describe('startLoopbackH2Proxy', () => {
  it('serves loopback requests over one HTTP/2 session through the node proxy', async () => {
    const server = createHttpServer((req, res) => res.end(`node ${req.url}`))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const port = (server.address() as AddressInfo).port
    // A slow owner check: the TLS handshake must still find every byte.
    const proxy = await h2ProxyToNode({ verifyPeer: () => new Promise((resolve) => setTimeout(() => resolve(true), 20)) })
    const responses = await viaH2Proxy(proxy.port, Array.from({ length: 20 }, (_, i) => ({ port, path: `/m/${i}` })))
    expect(responses).toEqual(Array.from({ length: 20 }, (_, i) => ({ status: 200, body: `node /m/${i}` })))
  })

  it('drops the connection while the node is unreachable', async () => {
    const proxy = await h2ProxyToNode({ online: () => false })
    // No response at all: the session ends, or fails, before one could arrive.
    const status = await viaH2Proxy(proxy.port, [{ port: 80, path: '/' }]).then((responses) => responses[0]!.status, () => 0)
    expect(status).toBe(0)
  })
})

describe('isOwnLoopbackPeer', () => {
  it.runIf(process.platform === 'linux')('recognises a connection this process opened, from the kernel tables', async () => {
    let accepted!: (socket: Socket) => void
    const serverSide = new Promise<Socket>((resolve) => { accepted = resolve })
    const port = await listen((socket) => accepted(socket))
    const client = connect({ host: '127.0.0.1', port })
    const socket = await serverSide
    expect(await isOwnLoopbackPeer(socket)).toBe(true)
    // The same connection read as another user's is refused.
    expect(await isOwnLoopbackPeer(socket, {
      platform: 'linux',
      uid: (process.getuid?.() ?? 0) + 1,
      readTable: async (path) => (await import('node:fs/promises')).readFile(path, 'utf8').catch(() => ''),
      lsof: async () => '',
    })).toBe(false)
    client.destroy()
    socket.destroy()
  })

  it('reads the owner from lsof on macOS and refuses a socket lsof does not list', async () => {
    const socket = { remoteAddress: '127.0.0.1', remotePort: 54321, localAddress: '127.0.0.1', localPort: 8080 }
    const deps = (output: string) => ({ platform: 'darwin' as const, uid: 501, readTable: async () => '', lsof: async () => output })
    const own = 'p900\nu501\nf12\nn127.0.0.1:8080->127.0.0.1:54321\np901\nu501\nf7\nn127.0.0.1:54321->127.0.0.1:8080\n'
    expect(await isOwnLoopbackPeer(socket, deps(own))).toBe(true)
    // Without root, lsof shows only this user's end: the listener's own socket.
    expect(await isOwnLoopbackPeer(socket, deps('p900\nu501\nf12\nn127.0.0.1:8080->127.0.0.1:54321\n'))).toBe(false)
    expect(await isOwnLoopbackPeer(socket, deps(''))).toBe(false)
  })

  it('does not check platforms without an owner lookup', async () => {
    expect(await isOwnLoopbackPeer({}, { platform: 'win32', uid: undefined, readTable: async () => '', lsof: async () => '' })).toBe(true)
  })
})
