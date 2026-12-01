import { createServer as createHttpServer, type IncomingHttpHeaders, type Server as HttpServer } from 'node:http'
import { connect as connectH2, type ClientHttp2Session, type OutgoingHttpHeaders } from 'node:http2'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { TUNNEL_INITIAL_WINDOW, TUNNEL_PROXY_WINDOW, TunnelMux } from '@superone/shared/environment/loopback-tunnel'
import { tunnelStreamDuplex } from './loopback-h2-proxy'
import { createLoopbackTunnelServer } from './loopback-tunnel'

const closers: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
})

async function listening(server: Server | HttpServer): Promise<number> {
  closers.push(() => new Promise<void>((resolve) => {
    if ('closeAllConnections' in server) server.closeAllConnections()
    server.close(() => resolve())
  }))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

/** An HTTP/2 client on the node's proxy, through a controller mux, as the desktop's TLS listener would be. */
function proxySession(policy: { allowed?: () => boolean; blockedPorts?: () => number[] } = {}): ClientHttp2Session {
  return proxyLink(policy).session
}

function proxyLink(policy: { allowed?: () => boolean; blockedPorts?: () => number[] } = {}) {
  const node = createLoopbackTunnelServer({
    send: (frame) => setImmediate(() => controller.receive(frame)),
    allowed: policy.allowed ?? (() => true),
    blockedPorts: policy.blockedPorts,
  })
  const controller: TunnelMux = new TunnelMux({ send: (frame) => setImmediate(() => node.receive(frame)) })
  const stream = controller.open({ proxy: 'h2c' }, {})!
  stream.grant(TUNNEL_PROXY_WINDOW - TUNNEL_INITIAL_WINDOW)
  const session = connectH2('http://proxy', { createConnection: () => tunnelStreamDuplex(stream) })
  session.on('error', () => {})
  const close = () => {
    session.destroy()
    controller.close()
    node.close()
  }
  closers.push(close)
  return { session, close }
}

function fetchVia(session: ClientHttp2Session, headers: OutgoingHttpHeaders, upload?: Buffer): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = session.request(headers)
    const chunks: Buffer[] = []
    let responseHeaders: IncomingHttpHeaders = {}
    req.on('response', (received) => { responseHeaders = received as IncomingHttpHeaders })
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve({ status: Number(responseHeaders[':status']), headers: responseHeaders, body: Buffer.concat(chunks) }))
    req.on('error', reject)
    req.end(upload)
  })
}

const get = (port: number, path = '/', extra: OutgoingHttpHeaders = {}, host = 'localhost'): OutgoingHttpHeaders =>
  ({ ':method': 'GET', ':scheme': 'http', ':authority': `${host}:${port}`, ':path': path, ...extra })

describe('loopback HTTP/2 proxy', () => {
  it('runs many requests at once over one session and keeps end-to-end headers', async () => {
    let inFlight = 0
    let peak = 0
    const seen: IncomingHttpHeaders[] = []
    const port = await listening(createHttpServer((req, res) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      seen.push(req.headers)
      setTimeout(() => {
        inFlight--
        res.writeHead(200, { 'set-cookie': ['a=1', 'b=2'], connection: 'keep-alive' })
        res.end(`body ${req.url}`)
      }, 50)
    }))
    const session = proxySession()
    const responses = await Promise.all(Array.from({ length: 40 }, (_, i) => fetchVia(session, get(port, `/m/${i}`, { cookie: 'sid=abc' }))))
    expect(responses.map((r) => r.body.toString())).toEqual(Array.from({ length: 40 }, (_, i) => `body /m/${i}`))
    expect(responses[0]!.headers['set-cookie']).toEqual(['a=1', 'b=2'])
    expect(responses[0]!.headers.connection).toBeUndefined()
    expect(peak).toBeGreaterThan(6)
    expect(seen[0]!.host).toBe(`localhost:${port}`)
    expect(seen[0]!.cookie).toBe('sid=abc')
  })

  it('carries a response larger than the initial window', async () => {
    const payload = Buffer.alloc(3 * 1024 * 1024, 7)
    const port = await listening(createHttpServer((_req, res) => res.end(payload)))
    const { status, body } = await fetchVia(proxySession(), get(port))
    expect(status).toBe(200)
    expect(body.equals(payload)).toBe(true)
  })

  it('tunnels CONNECT to the port as raw bytes', async () => {
    const port = await listening(createServer((socket) => socket.pipe(socket)))
    const session = proxySession()
    const echoed = await new Promise<string>((resolve, reject) => {
      const req = session.request({ ':method': 'CONNECT', ':authority': `localhost:${port}` }, { endStream: false })
      let received = ''
      req.on('response', (headers) => {
        expect(headers[':status']).toBe(200)
        req.write('ping')
      })
      req.on('data', (chunk: Buffer) => {
        received += chunk.toString()
        if (received === 'ping') resolve(received)
      })
      req.on('error', reject)
    })
    expect(echoed).toBe('ping')
  })

  it('refuses hosts other than loopback, blocked ports and a revoked client', async () => {
    const port = await listening(createHttpServer((_req, res) => res.end('ok')))
    let allowed = true
    const session = proxySession({ allowed: () => allowed, blockedPorts: () => [port + 1] })
    expect((await fetchVia(session, get(port, '/', {}, 'example.com'))).status).toBe(403)
    expect((await fetchVia(session, get(port + 1))).status).toBe(403)
    expect((await fetchVia(session, get(port))).status).toBe(200)
    allowed = false
    expect((await fetchVia(session, get(port))).status).toBe(403)
  })

  it('carries a request body larger than HTTP/2\'s default window', async () => {
    const upload = Buffer.alloc(2 * 1024 * 1024, 3)
    const port = await listening(createHttpServer((req, res) => {
      let size = 0
      req.on('data', (chunk: Buffer) => { size += chunk.length })
      req.on('end', () => res.end(String(size)))
    }))
    const { body } = await fetchVia(proxySession(), { ...get(port), ':method': 'POST' }, upload)
    expect(body.toString()).toBe(String(upload.length))
  })

  it('rejects a malformed request without an uncaught error', async () => {
    const port = await listening(createHttpServer((_req, res) => res.end('ok')))
    await expect(fetchVia(proxySession(), get(port, '/a b'))).rejects.toThrow()
    expect((await fetchVia(proxySession(), get(port))).body.toString()).toBe('ok')
  })

  it('drops the dev server request when the tunnel closes mid-request', async () => {
    let upstreamClosed!: () => void
    const closed = new Promise<void>((resolve) => { upstreamClosed = resolve })
    let arrived!: () => void
    const received = new Promise<void>((resolve) => { arrived = resolve })
    const port = await listening(createHttpServer((req) => {
      req.socket.on('close', upstreamClosed)
      arrived()
    }))
    const { session, close } = proxyLink()
    const pending = fetchVia(session, get(port)).then((response) => response.status || 0, () => 0)
    await received
    close()
    await closed
    expect(await pending).toBe(0)
  })

  it('resets the request when nothing listens on the port, a network error to the browser', async () => {
    const closed = createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const { port } = closed.address() as AddressInfo
    await new Promise<void>((resolve) => closed.close(() => resolve()))
    await expect(fetchVia(proxySession(), get(port))).rejects.toThrow(/NGHTTP2_CONNECT_ERROR/)
  })
})
