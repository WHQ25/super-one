import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { WebSocketServer } from 'ws'
import type {
  AccessTokenResult,
  AuthService,
  AuthenticatedClient,
  PairExchangeResult,
  WsTicketResult,
} from './auth-service'
import {
  acceptClientHello,
  SecureChannelError,
  type SecureChannel,
} from '@superone/relay-client/secure-channel'
import { ALL_AUTH_SCOPES } from '@superone/shared/environment'
import { acceptMeshClientHello, type MeshClientDecision, type MeshReadyStatus } from '@superone/relay-client/mesh-channel'
import type { MeshChannelAccept } from '../mesh/channel-accept'
import type { NodeIdentity } from './identity'
import { MAX_NODE_FRAME_BYTES, type NodeSocket } from './node-socket'
import type { RpcContext } from './rpc-context'
import { createConnectionWire, type ConnectionWire } from './connection-wire'
import { createConnectionRpc, type ConnectionRpc, type LoopbackTunnelPolicy, type NodeRpcDispatch, type NodeRpcRequestContext } from './connection-rpc'
import { hasAllScopes, OPERATION_SCOPES } from '@superone/shared/environment/auth'
import { type ClientSurface, type ConnectionRoute } from '../stream/delivery-policy'

export type { NodeRpcDispatch, NodeRpcRequestContext } from './connection-rpc'

const MAX_JSON_BYTES = {
  pair: 16 * 1024,
  token: 16 * 1024,
  ticket: 8 * 1024,
  default: 64 * 1024,
} as const

const MAX_WS_PAYLOAD = MAX_NODE_FRAME_BYTES

interface JsonBody {
  [key: string]: unknown
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<JsonBody> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      req.destroy()
      throw Object.assign(new Error(`request body exceeds ${maxBytes} bytes`), {
        code: 'invalid_argument',
      })
    }
    chunks.push(buf)
  }
  if (chunks.length === 0) return {}
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw.trim()) return {}
  return JSON.parse(raw) as JsonBody
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
  })
  res.end(data)
}

function getBearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization
  if (!h) return null
  const m = /^Bearer\s+(.+)$/i.exec(h)
  return m?.[1] ?? null
}

/** Auth surface the transport needs. AuthService satisfies this. */
export interface NodeAuthPort {
  onRevoke: ((clientSessionId: string) => void) | null
  isRevoked(clientSessionId: string): boolean
  peekWsTicket(ticket: string): AuthenticatedClient & { ticketId: string }
  consumeWsTicket(ticket: string): AuthenticatedClient
  resolveMeshAuthenticatedClient?(
    fingerprint: string,
    fallback?: { publicKeyPem?: string; kind?: string },
  ): AuthenticatedClient | null
  exchangePairingToken(input: {
    pairingToken: string
    devicePublicKeyPem: string
    label?: string
    platform?: string
  }): PairExchangeResult
  refreshAccess(input: {
    refreshToken: string
    proofPayload: string
    proofSignature: string
    verifyDeviceProof: (publicKeyPem: string, payload: string, signature: string) => boolean
  }): AccessTokenResult & { refreshToken: string }
  createWsTicket(accessToken: string): WsTicketResult
}

export interface NodeServerOptions<C extends NodeRpcRequestContext = RpcContext> {
  control?: import('./connection-rpc').ConnectionRpcOptions<C>['control']
  identity: NodeIdentity
  auth: NodeAuthPort | AuthService
  bindHost: string
  bindPort: number
  startedAt?: number
  dispatchRpc: NodeRpcDispatch<C>
  createRpcContext: (client: AuthenticatedClient) => Omit<C, keyof NodeRpcRequestContext>
  onClientDisconnected: (clientSessionId: string) => void
  /** An authenticated socket opened for this client. */
  onClientConnected?: (clientSessionId: string) => void
  verifyDeviceProof: (publicKeyPem: string, payload: string, signature: string) => boolean
  /**
   * Require the pairing-secret encrypted channel for every request except
   * `/health`. Pairing, token refresh, WS tickets and RPC then run as sealed
   * frames on `/ws`; plain HTTP auth endpoints and ticketed upgrades are refused.
   */
  secureChannel?: NodeSecureChannelOptions
  meshChannel?: MeshChannelAccept
  allowRemoteAddress?: (address: string | undefined) => boolean
  /**
   * Whether clients may tunnel to this host's loopback ports. Still requires
   * `terminal:operate`, and never reaches this server's own port.
   */
  loopbackTunnel?: { enabled(): boolean }
  /**
   * Routes a client's envelopes for another environment over a link this
   * host holds to it (`mesh/member-router.ts`). Without it, such an envelope
   * is answered as not this node.
   */
  openRoute?: (client: AuthenticatedClient) => {
    dispatch: NonNullable<import('./connection-rpc').ConnectionRpcOptions<C>['routeRpc']>
    close(): void
  } | undefined
  /** How a client's tunnel streams reach another mesh member this host passes on; undefined when that client may not. */
  memberTunnel?: (client: AuthenticatedClient) => import('./connection-rpc').ConnectionRpcOptions<C>['memberTunnel']
}

export interface NodeSecureChannelOptions {
  /** Pairing secret (hex) for a channel key id, or null when unknown. */
  resolveSecret(keyId: string): string | null
  /** Version-2 mesh handshake. Absent, or `enabled()` false, refuses a mesh hello. */
  mesh?: MeshChannelAccept
}

/** Phone entries are the phone surface. Every other kind stays on the desktop surface. */
export function rpcSurface(client: AuthenticatedClient, kindOf?: (clientSessionId: string) => string | null): ClientSurface {
  return surfaceForEntryKind(client.meshKind ?? kindOf?.(client.clientSessionId))
}

function surfaceForEntryKind(kind: string | null | undefined): ClientSurface {
  return kind === 'phone' ? 'phone' : 'desktop'
}

/** A member's roster frame. With the mesh setting off it is not one, and reaches the frame handler as before. */
function takeClientRoster(payload: unknown, channelOpts: NodeSecureChannelOptions): boolean {
  if (channelOpts.mesh?.enabled() !== true) return false
  if (!payload || typeof payload !== 'object') return false
  const frame = payload as { type?: unknown; roster?: unknown }
  if (frame.type !== 'mesh_roster' || !Array.isArray(frame.roster)) return false
  channelOpts.mesh?.onClientRoster?.(frame.roster)
  return true
}

function isMeshHello(msg: unknown): boolean {
  if (!msg || typeof msg !== 'object') return false
  const hello = msg as { v?: unknown; meshId?: unknown; type?: unknown }
  return hello.v === 2 && typeof hello.meshId === 'string' && hello.type === undefined
}

type PendingHandshake =
  | { v: 1; finish(proof: unknown): SecureChannel }
  | { v: 2; finish(proof: unknown): { channel: SecureChannel; readyFrame: Uint8Array; decision: MeshClientDecision } }

/** Handshake plus attach must finish within this window. */
const CHANNEL_SETUP_TIMEOUT_MS = 30_000
/** Handshake messages are small JSON text frames. */
const MAX_CHANNEL_HANDSHAKE_BYTES = 4 * 1024
const AUTH_PATHS = new Set(['/v1/pair', '/v1/token', '/v1/ws-ticket'])

export interface NodeServerHandle {
  httpServer: Server
  wss: WebSocketServer
  url: string
  /** Close all sockets for a revoked client session. */
  closeSocketsForClient(clientSessionId: string): void
  /**
   * Authenticated clients connected now, one entry per socket: the peer
   * address of a direct socket, or null for one that came through a relay slot.
   */
  connectedClients(): Array<{ clientSessionId: string; remoteAddress: string | null }>
  /**
   * Serve the encrypted channel on a socket that did not arrive through this
   * HTTP server (a relay slot). Only with `secureChannel`.
   */
  acceptChannelSocket(socket: NodeSocket): void
  close(): Promise<void>
}

/**
 * Authenticated HTTP + WebSocket node server.
 * Default bind is loopback for SSH-forward deployments.
 *
 * RPC dispatch and watch-buffer cleanup are injected so both the CLI host and
 * a future desktop embed can share this transport.
 */
export async function startNodeServer<C extends NodeRpcRequestContext = RpcContext>(
  opts: NodeServerOptions<C>,
): Promise<NodeServerHandle> {
  const activeSockets = new Map<NodeSocket, AuthenticatedClient>()
  /** Peer address per socket; null for a relay slot (`acceptChannelSocket`). */
  const socketPeers = new WeakMap<NodeSocket, string | null>()

  const closeSocketsForClient = (clientSessionId: string) => {
    for (const [ws, client] of activeSockets) {
      if (client.clientSessionId === clientSessionId) {
        try {
          ws.close(4001, 'session_revoked')
        } catch {
          /* ignore */
        }
        activeSockets.delete(ws)
      }
    }
    opts.onClientDisconnected(clientSessionId)
  }

  opts.auth.onRevoke = (clientSessionId) => {
    closeSocketsForClient(clientSessionId)
  }

  const httpServer = createServer(async (req, res) => {
    try {
      await handleHttp(req, res, opts)
    } catch (err) {
      const e = err as { code?: string; message?: string }
      const status =
        e.code === 'unauthorized' || e.code === 'revoked'
          ? 401
          : e.code === 'forbidden'
            ? 403
            : e.code === 'invalid_argument'
              ? 400
              : 500
      sendJson(res, status, {
        error: { code: e.code ?? 'internal', message: e.message ?? 'internal error' },
      })
    }
  })

  if (opts.allowRemoteAddress) {
    const allow = opts.allowRemoteAddress
    // Ahead of the HTTP parser's own listener, so a refused peer is never parsed.
    httpServer.prependListener('connection', (socket) => {
      if (!allow(socket.remoteAddress)) socket.destroy()
    })
  }

  // A plain socket carries JSON text, which deflates to a fraction of its size:
  // on a slow route that is most of the wait for a session to open. `ws`
  // clients offer the extension already, so a controller older than this gets
  // it too. Sealed channel frames are ciphertext, compressed before sealing.
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD, perMessageDeflate: !opts.secureChannel })

  /** Peek, prove and consume a WS ticket; throws `unauthorized` on any failure. */
  const authorizeWsTicket = (
    ticket: string,
    proofPayload: string | null | undefined,
    proofSignature: string | null | undefined,
  ): AuthenticatedClient => {
    const peeked = opts.auth.peekWsTicket(ticket)
    if (!proofPayload || !proofSignature) {
      throw Object.assign(new Error('ws proof required'), { code: 'unauthorized' })
    }
    if (proofPayload !== ticket.split('.')[0] && proofPayload !== ticket) {
      throw Object.assign(new Error('proof payload must bind ticket'), { code: 'unauthorized' })
    }
    if (!opts.verifyDeviceProof(peeked.devicePublicKeyPem, proofPayload, proofSignature)) {
      throw Object.assign(new Error('device proof failed for ws ticket'), { code: 'unauthorized' })
    }
    return opts.auth.consumeWsTicket(ticket)
  }

  httpServer.on('upgrade', (req, socket, head) => {
    if (opts.identity.identityConflict) {
      socket.write('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    if (url.pathname !== '/ws') {
      socket.destroy()
      return
    }

    const headerTicket =
      (req.headers['x-superone-ws-ticket'] as string | undefined) ||
      (Array.isArray(req.headers['sec-websocket-protocol'])
        ? req.headers['sec-websocket-protocol'][0]
        : req.headers['sec-websocket-protocol']?.split(',')[0]?.trim())
    const ticket = headerTicket || url.searchParams.get('ticket')

    if (opts.secureChannel) {
      // A ticket outside the channel would travel in clear; authentication
      // happens inside the channel instead (`attach`).
      if (ticket) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        socketPeers.set(ws, req.socket.remoteAddress ?? null)
        serveSecureChannel(ws, opts.secureChannel!, 'lan')
      })
      return
    }

    const proofPayload =
      (req.headers['x-superone-ws-proof'] as string | undefined) || url.searchParams.get('proof')
    const proofSignature =
      (req.headers['x-superone-ws-sig'] as string | undefined) || url.searchParams.get('sig')

    if (!ticket) {
      if (opts.meshChannel?.enabled()) {
        wss.handleUpgrade(req, socket, head, (ws) => {
          socketPeers.set(ws, req.socket.remoteAddress ?? null)
          serveSecureChannel(ws, { resolveSecret: () => null, mesh: opts.meshChannel }, 'lan')
        })
        return
      }
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    try {
      const client = authorizeWsTicket(ticket, proofPayload, proofSignature)
      wss.handleUpgrade(req, socket, head, (ws) => {
        socketPeers.set(ws, req.socket.remoteAddress ?? null)
        activeSockets.set(ws, client)
        opts.onClientConnected?.(client.clientSessionId)
        const wire = createConnectionWire(ws, null)
        const handle = createRpcHandler(wire, (code, reason) => ws.close(code, reason), client, 'lan')
        ws.on('message', (data, isBinary) => void handle(() => wire.read(data as Buffer, isBinary)))
        trackClose(ws, () => {
          handle.dispose()
          wire.close()
        })
      })
    } catch (err) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      void err
    }
  })

  /**
   * Channel lifecycle on one socket: text handshake (hello → challenge →
   * proof), then sealed binary frames. Before `attach` only auth exchanges are
   * served; after it, the same RPC handler as a ticketed plain socket.
   */
  const serveSecureChannel = (ws: NodeSocket, channelOpts: NodeSecureChannelOptions, route: ConnectionRoute): void => {
    let accept: PendingHandshake | null = null
    let wire: ConnectionWire | null = null
    let rpc: ConnectionRpc | null = null
    let meshUnadmitted: MeshReadyStatus | null = null
    let rosterTaken = false
    const send = (msg: unknown) => wire?.reply(msg)
    const setupTimer = setTimeout(() => ws.close(4408, 'channel_setup_timeout'), CHANNEL_SETUP_TIMEOUT_MS)
    setupTimer.unref?.()
    trackClose(ws, () => {
      clearTimeout(setupTimer)
      rpc?.dispose()
      wire?.close()
    })

    ws.on('message', (data, isBinary) => {
      const bytes = data as Buffer
      try {
        if (!wire) {
          if (isBinary || bytes.length > MAX_CHANNEL_HANDSHAKE_BYTES) {
            throw new SecureChannelError('channel_protocol', 'expected a handshake text frame')
          }
          const msg = JSON.parse(bytes.toString('utf8')) as unknown
          if (!accept) {
            if (isMeshHello(msg)) {
              if (!channelOpts.mesh?.enabled()) {
                throw new SecureChannelError('channel_protocol', 'mesh channel is off')
              }
              const expectedTo = channelOpts.mesh.expectedTo?.()
              const expectedMeshId = channelOpts.mesh.expectedMeshId?.((msg as { meshId: string }).meshId)
              const mesh = acceptMeshClientHello({
                hello: msg,
                serverPrivateKey: channelOpts.mesh.serverPrivateKey(),
                ...(expectedTo ? { expectedTo } : {}),
                ...(expectedMeshId ? { expectedMeshId } : {}),
                seenNonce: (nonce) => channelOpts.mesh?.seenNonce(nonce) === true,
                decide: (proof) => channelOpts.mesh!.decide(proof),
              })
              accept = { v: 2, finish: mesh.finish }
              ws.send(JSON.stringify(mesh.challenge))
              return
            }
            const pairing = acceptClientHello(msg, (keyIdOf) => channelOpts.resolveSecret(keyIdOf))
            accept = { v: 1, finish: pairing.finish }
            ws.send(JSON.stringify(pairing.challenge))
            return
          }
          if (accept.v === 2) {
            const result = accept.finish(msg)
            wire = createConnectionWire(ws, result.channel)
            if (result.decision.status === 'ok' && result.decision.fingerprint) {
              channelOpts.mesh?.onAccepted?.(result.decision)
              const resolved = opts.auth.resolveMeshAuthenticatedClient?.(result.decision.fingerprint)
              const client: AuthenticatedClient = resolved ?? {
                clientSessionId: `mesh:${result.decision.fingerprint}`,
                scopes: [...ALL_AUTH_SCOPES],
                devicePublicKeyFingerprint: result.decision.fingerprint,
                devicePublicKeyPem: '',
                mesh: true,
                meshFingerprint: result.decision.fingerprint,
              }
              clearTimeout(setupTimer)
              activeSockets.set(ws, client)
              opts.onClientConnected?.(client.clientSessionId)
              if (result.decision.meshId) client.meshId = result.decision.meshId
              rpc = createRpcHandler(wire, (code, reason) => ws.close(code, reason), client, route)
            } else {
              meshUnadmitted = result.decision.status
            }
            ws.send(result.readyFrame)
            return
          }
          wire = createConnectionWire(ws, accept.finish(msg))
          send({ type: 'channel_ready', inlineAuth: true })
          return
        }
        if (!isBinary) throw new SecureChannelError('channel_protocol', 'expected a sealed binary frame')
        const payload = wire.read(bytes, isBinary)
        if (payload === undefined) return
        if (meshUnadmitted !== null) {
          if (!rosterTaken && (meshUnadmitted === 'unknown_member' || meshUnadmitted === 'suspended' || meshUnadmitted === 'paused') && takeClientRoster(payload, channelOpts)) {
            rosterTaken = true
            return
          }
          ws.close(4401, 'unauthorized')
          return
        }
        if (!rosterTaken && takeClientRoster(payload, channelOpts)) {
          rosterTaken = true
          return
        }
        if (rpc) {
          void rpc(() => payload)
          return
        }
        handlePreAttach(payload)
      } catch (err) {
        const code = err instanceof SecureChannelError ? err.code : 'channel_protocol'
        ws.close(4401, code)
      }
    })

    const handlePreAttach = (payload: unknown): void => {
      const msg = (payload ?? {}) as {
        type?: string
        requestId?: string
        path?: string
        body?: JsonBody
        accessToken?: string
        ticket?: string
        proof?: string
        sig?: string
      }
      const requestId = msg.requestId || 'unknown'
      if (msg.type === 'auth' && typeof msg.path === 'string' && AUTH_PATHS.has(msg.path)) {
        const result = handleAuthRequest(msg.path, msg.body ?? {}, msg.accessToken ?? null, opts)
        send({ type: 'auth_result', requestId, status: result.status, body: result.body })
        return
      }
      if (msg.type === 'attach' && typeof msg.ticket === 'string') {
        let client: AuthenticatedClient
        try {
          client = authorizeWsTicket(msg.ticket, msg.proof, msg.sig)
        } catch (err) {
          const e = err as { code?: string; message?: string }
          send({ type: 'rpc_error', requestId, error: { code: e.code ?? 'unauthorized', message: e.message ?? 'attach failed' } })
          ws.close(4401, 'unauthorized')
          return
        }
        clearTimeout(setupTimer)
        activeSockets.set(ws, client)
        opts.onClientConnected?.(client.clientSessionId)
        rpc = createRpcHandler(wire!, (code, reason) => ws.close(code, reason), client, route)
        send({ type: 'attach_ok', requestId })
        return
      }
      send({
        type: 'rpc_error',
        requestId,
        error: { code: 'unauthorized', message: 'attach with a WebSocket ticket before RPC' },
      })
    }
  }

  const trackClose = (ws: NodeSocket, onClose?: () => void): void => {
    ws.on('close', () => {
      onClose?.()
      const client = activeSockets.get(ws)
      activeSockets.delete(ws)
      if (!client) return
      let stillConnected = false
      for (const c of activeSockets.values()) {
        if (c.clientSessionId === client.clientSessionId) {
          stillConnected = true
          break
        }
      }
      if (!stillConnected) {
        opts.onClientDisconnected(client.clientSessionId)
      }
    })
  }

  /** RPC message handling shared by plain ticketed sockets and attached channels. */
  const createRpcHandler = (
    wire: ConnectionWire,
    closeSocket: (code: number, reason: string) => void,
    client: AuthenticatedClient,
    /** Relay slots are `relay`; sockets this server accepted, loopback forwards included, are `lan`. */
    route: ConnectionRoute,
  ): ConnectionRpc => {
    const routed = opts.openRoute?.(client)
    const rpc = createConnectionRpc<C>({
      identity: opts.identity,
      client,
      wire,
      route,
      surface: rpcSurface(client, (clientSessionId) => {
        const auth = opts.auth as { meshKind?: (id: string) => string | null }
        return auth.meshKind?.(clientSessionId) ?? null
      }),
      context: opts.createRpcContext(client),
      dispatch: opts.dispatchRpc,
      control: opts.control,
      isRevoked: (clientSessionId) => opts.auth.isRevoked(clientSessionId),
      close: closeSocket,
      ...(routed ? { routeRpc: routed.dispatch } : {}),
      ...(opts.loopbackTunnel ? { loopbackTunnel: tunnelPolicy(opts.loopbackTunnel) } : {}),
      memberTunnel: opts.memberTunnel?.(client),
    })
    if (!routed) return rpc
    const dispose = rpc.dispose
    return Object.assign(rpc, { dispose: () => { dispose(); routed.close() } })
  }

  /**
   * A client that may run terminals here can already reach every local port
   * through one, so the tunnel asks for the same scope and no new one.
   */
  const tunnelPolicy = (host: { enabled(): boolean }): LoopbackTunnelPolicy => ({
    allowed: (client) => host.enabled() && hasAllScopes(client.scopes, OPERATION_SCOPES.operateTerminal),
    blockedPorts: () => {
      const address = httpServer.address()
      return typeof address === 'object' && address ? [address.port] : []
    },
  })

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(opts.bindPort, opts.bindHost, () => resolve())
  })

  const address = httpServer.address()
  const port = typeof address === 'object' && address ? address.port : opts.bindPort
  const url = `http://${opts.bindHost}:${port}`

  return {
    httpServer,
    wss,
    url,
    closeSocketsForClient,
    connectedClients() {
      return [...activeSockets].map(([ws, client]) => ({
        clientSessionId: client.clientSessionId,
        remoteAddress: socketPeers.get(ws) ?? null,
      }))
    },
    acceptChannelSocket(socket) {
      const channel = opts.secureChannel ?? (opts.meshChannel ? { resolveSecret: () => null, mesh: opts.meshChannel } : null)
      if (!channel) throw new Error('acceptChannelSocket requires secureChannel')
      socketPeers.set(socket, null)
      serveSecureChannel(socket, channel, 'relay')
    },
    async close() {
      for (const ws of activeSockets.keys()) ws.close()
      activeSockets.clear()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()))
      })
    },
  }
}

async function handleHttp(
  req: IncomingMessage,
  res: ServerResponse,
  opts: Pick<NodeServerOptions<NodeRpcRequestContext>, 'identity' | 'auth' | 'verifyDeviceProof' | 'secureChannel'>,
): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const path = url.pathname
  const method = req.method || 'GET'

  if (method === 'GET' && path === '/health') {
    sendJson(res, 200, {
      ok: !opts.identity.identityConflict,
      environmentId: opts.identity.environmentId,
      nodePublicKeyFingerprint: opts.identity.publicKeyFingerprint,
      identityConflict: opts.identity.identityConflict === true,
      // Same capability as channel_ready. Absent on nodes that only speak the
      // separate-socket auth exchanges.
      ...(opts.secureChannel ? { inlineAuth: true } : {}),
    })
    return
  }

  if (opts.identity.identityConflict) {
    sendJson(res, 409, {
      error: {
        code: 'identity_conflict',
        message:
          'node binding mismatch (possible clone/restore). Run `superone identity regenerate` locally before network auth.',
      },
    })
    return
  }

  if (method === 'GET' && path === '/v1/descriptor') {
    sendJson(res, 401, {
      error: { code: 'unauthorized', message: 'use authenticated RPC environment.descriptor' },
    })
    return
  }

  if (opts.secureChannel) {
    sendJson(res, 403, {
      error: { code: 'channel_required', message: 'this node accepts requests only inside its encrypted channel' },
    })
    return
  }

  if (method === 'POST' && AUTH_PATHS.has(path)) {
    const body = await readJson(req, path === '/v1/ws-ticket' ? MAX_JSON_BYTES.ticket : MAX_JSON_BYTES.pair)
    const result = handleAuthRequest(path, body, getBearer(req), opts)
    sendJson(res, result.status, result.body)
    return
  }

  sendJson(res, 404, { error: { code: 'not_found', message: 'not found' } })
}

/**
 * Pairing, token refresh and WS ticket exchanges. Served over plain HTTP, or
 * as sealed `auth` frames when the node requires its encrypted channel.
 */
function handleAuthRequest(
  path: string,
  body: JsonBody,
  bearer: string | null,
  opts: Pick<NodeServerOptions<NodeRpcRequestContext>, 'auth' | 'verifyDeviceProof'>,
): { status: number; body: unknown } {
  const failure = (err: unknown, fallback: string) => {
    const e = err as { code?: string; message?: string }
    return {
      status: e.code === 'unauthorized' || e.code === 'revoked' ? 401 : 500,
      body: { error: { code: e.code ?? 'internal', message: e.message ?? fallback } },
    }
  }

  if (path === '/v1/pair') {
    const pairingToken = String(body.pairingToken ?? '')
    const devicePublicKeyPem = String(body.devicePublicKeyPem ?? '')
    const label = typeof body.label === 'string' ? body.label : undefined
    const platform = typeof body.platform === 'string' ? body.platform.slice(0, 32) : undefined
    if (!pairingToken || !devicePublicKeyPem) {
      return {
        status: 400,
        body: { error: { code: 'invalid_argument', message: 'pairingToken and devicePublicKeyPem required' } },
      }
    }
    try {
      return { status: 200, body: opts.auth.exchangePairingToken({ pairingToken, devicePublicKeyPem, label, platform }) }
    } catch (err) {
      return failure(err, 'pair failed')
    }
  }

  if (path === '/v1/token') {
    const refreshToken = String(body.refreshToken ?? '')
    const proofPayload = String(body.proofPayload ?? '')
    const proofSignature = String(body.proofSignature ?? '')
    if (!refreshToken || !proofPayload || !proofSignature) {
      return {
        status: 400,
        body: {
          error: { code: 'invalid_argument', message: 'refreshToken, proofPayload, proofSignature required' },
        },
      }
    }
    try {
      const result = opts.auth.refreshAccess({
        refreshToken,
        proofPayload,
        proofSignature,
        verifyDeviceProof: opts.verifyDeviceProof,
      })
      // One round trip for a client that will attach this same socket. Older
      // servers ignore the flag; the ticket expiry is separate from the access
      // token's so it cannot overwrite `expiresAt`.
      if (body.issueTicket !== true) return { status: 200, body: result }
      const ticket = opts.auth.createWsTicket(result.accessToken)
      return { status: 200, body: { ...result, ticket: ticket.ticket, ticketExpiresAt: ticket.expiresAt } }
    } catch (err) {
      return failure(err, 'token refresh failed')
    }
  }

  const accessToken = bearer || String(body.accessToken ?? '')
  if (!accessToken) {
    return { status: 401, body: { error: { code: 'unauthorized', message: 'access token required' } } }
  }
  try {
    return { status: 200, body: opts.auth.createWsTicket(accessToken) }
  } catch (err) {
    return failure(err, 'ticket failed')
  }
}
