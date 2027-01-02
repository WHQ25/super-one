import { randomUUID } from 'node:crypto'
import type WebSocket from 'ws'
import { DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION, type ClientStreamMessage } from '@superone/shared/environment'
import { isTunnelFrame, TunnelMux, type TunnelStream, type TunnelStreamHandlers, type TunnelTarget } from '@superone/shared/environment/loopback-tunnel'
import { RpcConnection, rpcWaitsForUser } from '@superone/shared/environment/rpc-connection'
import { WireDecoder, WireEncoder } from '@superone/shared/environment/wire'
import { hexToBytes } from '@superone/shared/mesh/roster'
import type { MeshRecord } from '@superone/shared/mesh/roster'
import type { MeshChannelCredential } from '@superone/relay-client/mesh-channel'
import { loadOrCreateIdentity } from '../server/identity'
import type { NodeSocket } from '../server/node-socket'
import { isNodeMutatingCall } from '../server/rpc-mutating-methods'
import { establishSecureChannel } from '../server/secure-channel-client'
import { nodeWireCompression } from '../server/wire-compression'
import { rawPrivateKeyFromPem } from './sign'
import { meshStatus, readMeshDocument, syncMeshRecords } from './store'

const OPEN = 1
const CONNECT_TIMEOUT_MS = 15_000
const RPC_TIMEOUT_MS = 60_000
const PING_INTERVAL_MS = 25_000

/** Why a member's listener turned this device away for good: dialing again cannot help until the roster changes. */
export type MeshMemberRefusal = 'removed' | 'unknown_member' | 'suspended' | 'paused'

const failure = (code: string, message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { code, ...extra })

/**
 * This device's own connection to another member of its mesh: a mesh
 * channel opened with its member key, carrying RPC as that member. It is a
 * connection of its own and leaves any pairing with that member alone.
 */
export interface MeshMemberConnection {
  readonly memberKey: string
  readonly environmentId: string
  /** Relay legs of the transport this connection was opened over: 0 for a direct socket, 1 through a relay room. */
  readonly relayLegs: number
  /** Milliseconds the channel and generation handshakes took, a first measure of the route. */
  readonly connectMs: number
  /** `reported`: the members a call came through before this device, when it sends another member's call on. `meshId`: the mesh the call is made in. */
  rpc<T = unknown>(method: string, payload?: unknown, environmentId?: string, commandKey?: string, reported?: readonly string[], meshId?: string): Promise<T>
  /** Readers on this authenticated channel share the same stream and detail demultiplexer. */
  readonly streams?: Pick<RpcConnection, 'openStream' | 'closeStream' | 'hasStream' | 'watchDetail' | 'unwatchDetail'>
  onPush?(listener: (event: ClientStreamMessage['event']) => void): () => void
  /** A tunnel stream on this connection; null once it closed or at the stream limit. */
  openTunnel?(target: TunnelTarget, handlers: TunnelStreamHandlers): TunnelStream | null
  /** The member's offers to this device changed; exchange again. */
  onOffersChanged(listener: () => void): void
  /** Told once, with the close code (4003: this device's grant there was withdrawn or narrowed). */
  onClose(listener: (code: number) => void): void
  readonly closed: boolean
  close(): void
}

export interface ConnectMeshMemberOptions {
  nodeHome: string
  member: { key: string; publicKey: string; environmentId: string }
  /** Opens the transport: a socket to the member's listener, or a slot in its relay room. */
  open: () => NodeSocket
  /** Relay legs of that transport, as the caller opened it. */
  relayLegs: number
  connectTimeoutMs?: number
  rpcTimeoutMs?: number
}

function opened(ws: NodeSocket, timeoutMs: number): Promise<void> {
  if (ws.readyState === OPEN) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const done = (err?: Error) => {
      clearTimeout(timer)
      ws.off('open', onOpen)
      ws.off('error', onError)
      ws.off('close', onClose)
      if (err) reject(err)
      else resolve()
    }
    const onOpen = () => done()
    const onError = (err: Error) => done(failure('unavailable', err.message || 'socket error'))
    const onClose = () => done(failure('unavailable', 'socket closed before it opened'))
    const timer = setTimeout(() => done(failure('unavailable', 'timed out opening a socket to the member')), timeoutMs)
    ws.on('open', onOpen)
    ws.on('error', onError)
    ws.on('close', onClose)
  })
}

/** What opens a mesh channel to a member as this device. Built for each dial: it carries the roster as it is now. */
export function meshMemberCredential(nodeHome: string, member: { key: string; publicKey: string }): MeshChannelCredential {
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.meshId) throw failure('failed_precondition', 'this device is in no mesh')
  const serverPublicKey = hexToBytes(member.publicKey)
  if (!serverPublicKey) throw failure('invalid_argument', 'member has no readable public key')
  return {
    v: 2,
    meshId: status.meshId,
    to: member.key,
    serverPublicKey,
    clientPrivateKey: rawPrivateKeyFromPem(loadOrCreateIdentity(nodeHome).privateKeyPem),
    chain: [],
    ...(status.rosterHash ? { rosterHead: status.rosterHash } : {}),
    roster: readMeshDocument(nodeHome)?.records ?? [],
    onServerRoster: (roster) => { syncMeshRecords(nodeHome, roster as MeshRecord[]) },
  }
}

/**
 * Open a mesh channel to a member and negotiate generations on it. Rosters
 * are exchanged in the handshake when they differ, and the member's goes
 * through the usual merge. Rejects with `refused` set when the member's
 * listener does not take this device as a current member.
 */
export async function connectMeshMember(opts: ConnectMeshMemberOptions): Promise<MeshMemberConnection> {
  const credential = meshMemberCredential(opts.nodeHome, opts.member)
  const connectTimeoutMs = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
  const startedAt = Date.now()
  const ws = opts.open()
  const abandon = () => { try { ws.close() } catch { /* already closed */ } }
  // Held for the socket's whole life: an error between two steps of the handshake has no other listener.
  let onSocketError = () => {}
  ws.on('error', () => onSocketError())
  let channel: Awaited<ReturnType<typeof establishSecureChannel>>['channel']
  try {
    await opened(ws, connectTimeoutMs)
    const established = await establishSecureChannel(ws, credential, connectTimeoutMs)
    const refused = established.ready.status
    if (refused && refused !== 'ok') {
      throw failure('forbidden', `the member does not take this device: ${refused}`, { refused: refused as MeshMemberRefusal })
    }
    channel = established.channel
  } catch (err) {
    abandon()
    throw err
  }

  const encoder = new WireEncoder(nodeWireCompression)
  const decoder = new WireDecoder(nodeWireCompression)
  let framing = false
  let closed = false
  let lastHeard = Date.now()
  const closeListeners: Array<(code: number) => void> = []
  const pushes = new Set<(event: ClientStreamMessage['event']) => void>()
  const push = (event: ClientStreamMessage['event']) => { for (const listener of pushes) listener(event) }
  const offerListeners: Array<() => void> = []
  const send = (message: unknown) => {
    if (closed || ws.readyState !== OPEN) throw failure('unavailable', 'the connection to the member is closed', { transport: true })
    if (!framing) ws.send(channel.seal(message))
    else for (const frame of encoder.encode(message)) ws.send(channel.sealBytes(frame))
  }
  const connection = new RpcConnection(send, {
    protocolVersion: PROTOCOL_GENERATION.current,
    newId: randomUUID,
    responseError: (error) => failure(error.code, error.message, { rpcError: true, ...(error.details ? { details: error.details } : {}) }),
    timeoutError: (method) => failure('deadline_exceeded', `rpc timeout: ${method}`),
    onControlLost: push,
    onClientEvent: (event) => {
      push(event)
      if ((event as { type?: string }).type === 'mesh_offers_changed') for (const listener of [...offerListeners]) listener()
    },
  })
  const tunnel = new TunnelMux({
    send: (frame) => {
      // A dead socket ends every stream through `end`.
      if (closed || ws.readyState !== OPEN) return
      try { ws.send(channel.sealBytes(frame)) } catch { /* the close event follows */ }
    },
  })
  const end = (code: number) => {
    if (closed) return
    closed = true
    clearInterval(ping)
    connection.close(failure('unavailable', 'the connection to the member closed', { transport: true }))
    tunnel.close()
    abandon()
    for (const listener of closeListeners.splice(0)) listener(code)
  }
  ws.on('message', (data: WebSocket.RawData) => {
    let message: unknown
    try {
      const bytes = channel.openBytes(data as Buffer)
      if (isTunnelFrame(bytes)) {
        lastHeard = Date.now()
        tunnel.receive(bytes)
        return
      }
      message = decoder.decode(bytes)
    } catch {
      // A frame that fails the channel is the end of a trustworthy stream.
      end(1008)
      return
    }
    lastHeard = Date.now()
    if (message === undefined || (message as { type?: unknown } | null)?.type === 'pong') return
    connection.receive(message)
  })
  ws.on('close', (code: number) => end(code))
  onSocketError = () => end(1006)
  const ping = setInterval(() => {
    // Two missed answers: the transport no longer delivers.
    if (Date.now() - lastHeard > PING_INTERVAL_MS * 2.5) return end(1006)
    try { send({ type: 'ping', requestId: randomUUID() }) } catch { end(1006) }
  }, PING_INTERVAL_MS)
  ping.unref?.()

  try {
    const generations = await connection.handshake({ protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } }, connectTimeoutMs)
    if (generations.environmentId !== opts.member.environmentId) throw failure('identity_conflict', 'the member answered as another environment')
    framing = true
  } catch (err) {
    end(1000)
    throw err
  }

  const rpcTimeoutMs = opts.rpcTimeoutMs ?? RPC_TIMEOUT_MS
  return {
    memberKey: opts.member.key,
    environmentId: opts.member.environmentId,
    relayLegs: opts.relayLegs,
    connectMs: Date.now() - startedAt,
    rpc: (method, payload = {}, environmentId = opts.member.environmentId, commandKey, reported, meshId) => connection.request(method, payload, {
      environmentId,
      // One key for the logical call, so a mutation sent on is not applied twice.
      ...(isNodeMutatingCall(method, payload) ? { idempotencyKey: commandKey ?? randomUUID() } : {}),
      ...(reported?.length ? { reported } : {}),
      ...(meshId ? { meshId } : {}),
      ...(rpcWaitsForUser(method) ? {} : { timeoutMs: rpcTimeoutMs }),
    }),
    streams: connection,
    onPush: (listener) => {
      pushes.add(listener)
      return () => { pushes.delete(listener) }
    },
    openTunnel: (target, handlers) => closed ? null : tunnel.open(target, handlers),
    onOffersChanged: (listener) => { offerListeners.push(listener) },
    onClose: (listener) => { closeListeners.push(listener) },
    get closed() { return closed },
    close: () => end(1000),
  }
}
