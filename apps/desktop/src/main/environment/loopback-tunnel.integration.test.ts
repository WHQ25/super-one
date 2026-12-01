import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { connect as connectH2 } from 'node:http2'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ store: new Map<string, string>() }))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => {
      const id = `b-${electron.store.size}`
      electron.store.set(id, s)
      return Buffer.from(id)
    },
    decryptString: (buf: Buffer) => {
      const v = electron.store.get(buf.toString())
      if (v === undefined) throw new Error('missing')
      return v
    },
  },
}))

import { verifyPayload } from '@superone/runtime/crypto/crypto-util'
import { openNodeDatabase } from '@superone/runtime/db/database'
import {
  AuthService,
  deriveIssuedChannelSecret,
  issueChannelCredential,
  loadOrCreateChannelRoot,
  loadOrCreateIdentity,
  startNodeServer,
  type NodeServerHandle,
} from '@superone/runtime/server'
import { tunnelStreamDuplex } from '@superone/runtime/server/loopback-h2-proxy'
import { TUNNEL_INITIAL_WINDOW, TUNNEL_PROXY_WINDOW, type TunnelResetReason, type TunnelStream } from '@superone/shared/environment/loopback-tunnel'
import { NodeConnectionManager } from './node-connection-manager'
import { NodeCredentialStore } from './node-credential-store'
import type { NodeRpcClient } from './node-rpc-client'

const dirs: string[] = []
const servers: NodeServerHandle[] = []
const targets: Server[] = []
const managers: NodeConnectionManager[] = []

afterEach(async () => {
  for (const manager of managers.splice(0)) manager.disconnectAll()
  while (servers.length) await servers.pop()?.close()
  await Promise.all(targets.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  electron.store.clear()
})

/** A node with the loopback tunnel, and a desktop client paired and connected to it. */
async function connectedNode(opts: { encrypted: boolean; tunnel?: boolean }): Promise<{ client: NodeRpcClient; nodePort: number }> {
  const nodeHome = mkdtempSync(join(tmpdir(), 'superone-tunnel-node-'))
  const desktopData = mkdtempSync(join(tmpdir(), 'superone-tunnel-desktop-'))
  dirs.push(nodeHome, desktopData)
  const identity = loadOrCreateIdentity(nodeHome, 'tunnel-node')
  const auth = new AuthService(openNodeDatabase(join(nodeHome, 'state.sqlite')), identity)
  const root = loadOrCreateChannelRoot(nodeHome)
  const server = await startNodeServer({
    identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    dispatchRpc: async (method) => {
      if (method === 'environment.descriptor') {
        return {
          result: {
            environmentId: identity.environmentId,
            nodePublicKeyFingerprint: identity.publicKeyFingerprint,
            label: identity.label,
            capabilities: {},
          },
        }
      }
      if (method === 'environment.health') return { result: { ok: true, environmentId: identity.environmentId, uptimeMs: 1 } }
      return { error: { code: 'not_found', message: method } }
    },
    createRpcContext: () => ({}) as never,
    onClientDisconnected: () => {},
    verifyDeviceProof: verifyPayload,
    ...(opts.encrypted ? { secureChannel: { resolveSecret: (keyId: string) => deriveIssuedChannelSecret(root, keyId) } } : {}),
    ...(opts.tunnel === false ? {} : { loopbackTunnel: { enabled: () => true } }),
  })
  servers.push(server)
  const pairing = auth.createPairingToken()
  const manager = new NodeConnectionManager({ credentialStore: new NodeCredentialStore(desktopData) })
  managers.push(manager)
  const { connectionId } = await manager.pairAndConnect({
    baseUrl: server.url,
    pairingToken: pairing.token,
    label: 'node',
    ...(opts.encrypted ? { channel: issueChannelCredential(root, pairing.tokenId) } : {}),
  })
  return { client: manager.getClient(connectionId)!, nodePort: Number(new URL(server.url).port) }
}

/** A loopback server on the "node" that answers each request with `reply` once the client finishes sending. */
async function target(reply: Buffer): Promise<{ port: number; requests: Buffer[] }> {
  const requests: Buffer[] = []
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const chunks: Buffer[] = []
    socket.on('data', (chunk) => chunks.push(chunk))
    socket.on('end', () => {
      requests.push(Buffer.concat(chunks))
      socket.end(reply)
    })
  })
  targets.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as AddressInfo).port, requests }
}

function exchange(client: NodeRpcClient, port: number, request: Buffer): Promise<{ body: Buffer; reason?: TunnelResetReason }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const stream: TunnelStream | null = client.openTunnelStream({ port }, {
      onOpened: () => {
        stream!.write(request)
        stream!.end()
      },
      onData: (chunk) => {
        chunks.push(Buffer.from(chunk))
        stream!.consumed(chunk.length)
      },
      onClose: (reason) => resolve({ body: Buffer.concat(chunks), reason }),
    })
    if (!stream) reject(new Error('no tunnel on this connection'))
  })
}

describe.each([
  ['the encrypted channel', true],
  ['a plain ticketed socket', false],
])('loopback tunnel over %s', (_name, encrypted) => {
  it('carries a stream to a loopback port of the node while RPC keeps answering', async () => {
    const { client } = await connectedNode({ encrypted })
    // Several windows and many wire frames, so flow control and the outbox lane both run.
    const reply = Buffer.alloc(3 * 1024 * 1024)
    for (let i = 0; i < reply.length; i++) reply[i] = (i * 31) & 0xff
    const { port, requests } = await target(reply)
    const request = Buffer.alloc(600 * 1024, 'q')

    const transfer = exchange(client, port, request)
    const health = await client.health()
    const result = await transfer

    expect(health).toMatchObject({ ok: true })
    expect(result.reason).toBeUndefined()
    expect(requests[0]!.equals(request)).toBe(true)
    expect(result.body.equals(reply)).toBe(true)
    // The connection is still usable for RPC after tunnel traffic.
    expect(await client.health()).toMatchObject({ ok: true })
  })

  it('runs streams side by side and never reaches the node\'s own port', async () => {
    const { client, nodePort } = await connectedNode({ encrypted })
    const a = await target(Buffer.from('alpha'))
    const b = await target(Buffer.from('beta'))
    const [ra, rb, own] = await Promise.all([
      exchange(client, a.port, Buffer.from('1')),
      exchange(client, b.port, Buffer.from('2')),
      exchange(client, nodePort, Buffer.from('3')),
    ])
    expect(ra.body.toString()).toBe('alpha')
    expect(rb.body.toString()).toBe('beta')
    expect(own.reason).toBe('forbidden')
  })

  it('answers HTTP/2 requests on the proxy stream and refuses the node\'s own port there too', async () => {
    const { client, nodePort } = await connectedNode({ encrypted })
    const large = Buffer.alloc(2 * 1024 * 1024, 'L')
    const server = createHttpServer((req, res) => res.end(req.url === '/large' ? large : `page ${req.url}`))
    targets.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port

    const stream = client.openTunnelStream({ proxy: 'h2c' }, {})!
    stream.grant(TUNNEL_PROXY_WINDOW - TUNNEL_INITIAL_WINDOW)
    const session = connectH2('http://proxy', { createConnection: () => tunnelStreamDuplex(stream) })
    session.on('error', () => {})
    const get = (authority: string, path: string) => new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
      const req = session.request({ ':method': 'GET', ':scheme': 'http', ':authority': authority, ':path': path })
      const chunks: Buffer[] = []
      let status = 0
      req.on('response', (headers) => { status = Number(headers[':status']) })
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => resolve({ status, body: Buffer.concat(chunks) }))
      req.on('error', reject)
      req.end()
    })
    try {
      const [big, ...pages] = await Promise.all([
        get(`localhost:${port}`, '/large'),
        ...Array.from({ length: 10 }, (_, i) => get(`localhost:${port}`, `/p${i}`)),
      ])
      expect(big!.body.equals(large)).toBe(true)
      expect(pages.map((page) => page.body.toString())).toEqual(Array.from({ length: 10 }, (_, i) => `page /p${i}`))
      expect((await get(`localhost:${nodePort}`, '/')).status).toBe(403)
      expect(await client.health()).toMatchObject({ ok: true })
    } finally {
      session.destroy()
    }
  })

  it('is refused by a host that does not offer the tunnel, and the connection survives', async () => {
    const { client } = await connectedNode({ encrypted, tunnel: false })
    const { port } = await target(Buffer.from('never'))
    expect((await exchange(client, port, Buffer.from('x'))).reason).toBe('forbidden')
    expect(await client.health()).toMatchObject({ ok: true })
  })

  it('ends open streams when the connection is closed', async () => {
    const { client } = await connectedNode({ encrypted })
    const held = createServer({ allowHalfOpen: true }, (socket) => {
      socket.resume()
      socket.on('end', () => socket.end())
      socket.on('error', () => {})
    })
    targets.push(held)
    await new Promise<void>((resolve) => held.listen(0, '127.0.0.1', resolve))
    const closed = new Promise<TunnelResetReason | undefined>((resolve) => {
      const stream = client.openTunnelStream({ port: (held.address() as AddressInfo).port }, {
        onOpened: () => client.close(),
        onClose: resolve,
      })
      expect(stream).not.toBeNull()
    })
    expect(await closed).toBe('transport_closed')
    expect(client.openTunnelStream({ port: 1 }, {})).toBeNull()
  })
})
