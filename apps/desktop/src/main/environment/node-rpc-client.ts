import { EnvironmentRpcClient, type TopicStream } from './environment-rpc-client'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import type { ExecutionEnvironmentDescriptor, TopicSubscribeInput } from '@superone/shared/environment'
import { DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION } from '@superone/shared/environment'
import { isNodeMutatingCall } from '@superone/runtime/server/rpc-mutating-methods'
import { dialWebSocket } from '@superone/runtime/server/node-socket'
import {
  establishSecureChannel,
  exchangeOnSecureChannel,
  type ChannelCredential,
  type NodeSocket,
  type NodeSocketDialer,
  type SecureChannel,
} from '@superone/runtime/server/secure-channel-client'
import type { MeshChannelCredential } from '@superone/relay-client/mesh-channel'
import { nodeWireCompression } from '@superone/runtime/server/wire-compression'
import { RpcConnection, rpcWaitsForUser, type RpcStreamHandlers } from '@superone/shared/environment/rpc-connection'
import { WireDecoder, WireEncoder } from '@superone/shared/environment/wire'
import { isTunnelFrame, TunnelMux, type TunnelStream, type TunnelStreamHandlers, type TunnelTarget } from '@superone/shared/environment/loopback-tunnel'
import type { DetailUpdate } from '@superone/shared/environment/detail'
import { signWithDeviceKey } from './node-auth-client'
import { ROUTED_TERMINAL_DEADLINE_MS } from '@superone/runtime/terminal/routed'

/** A loopback tunnel frame as `decodeFrame` returns it: bytes, never a JSON message. */
class ReceivedTunnelFrame {
  constructor(readonly bytes: Uint8Array) {}
}

/** A socket's encrypted channel; wire framing starts once the generation handshake succeeds. */
type ChannelState = {
  channel: SecureChannel
  encoder: WireEncoder
  decoder: WireDecoder
  framing: boolean
}

export interface NodeRpcClientOptions {
  /** http(s) base URL, e.g. http://127.0.0.1:7788 */
  baseUrl: string
  /** Obtain a fresh single-use WS ticket. Every client but a `mesh` one has it. */
  getWsTicket?: () => Promise<string>
  /** Device private key PEM for WS proof-of-possession. */
  devicePrivateKeyPem?: string
  /**
   * Connects as a member of the node's mesh instead of as a paired device:
   * the channel handshake proves the member key, and no ticket follows.
   * Read for each dial, since it carries the roster as it is then.
   */
  mesh?: () => MeshChannelCredential
  /** What the link is called where the dialer cannot tell: a connection another member carries. */
  tier?: () => 'relay' | 'lan'
  expectedEnvironmentId?: string
  expectedNodePublicKeyFingerprint?: string
  /**
   * When true, transport recovery is owned by ConnectionSupervisor: rpc() will
   * not self-dial or resend after socket loss. Unexpected close of the current
   * promoted socket invokes onUnexpectedDisconnect once.
   */
  supervised?: boolean
  /**
   * Fired after the current promoted socket is lost — either an unexpected
   * close, an unanswered heartbeat, or an rpc that timed out on it.
   */
  onUnexpectedDisconnect?: (error: string) => void
  /** Application-level keepalive period. Default 15s; 0 disables. */
  heartbeatIntervalMs?: number
  /**
   * The node's encrypted-channel credential. When set, the socket opens the
   * channel first and attaches with the ticket inside it instead of headers.
   */
  channel?: ChannelCredential
  /**
   * Opens channel sockets (a relay slot instead of a direct WebSocket).
   * Only with `channel`: the relay carries nothing but channel frames.
   */
  dial?: NodeSocketDialer
  /**
   * When the node advertises `channel_ready.inlineAuth`, refresh or mint the
   * ticket on this socket and return it. Absent, or a node without the
   * capability: `getWsTicket` runs on its own channel, then this socket attaches.
   * A throw fails the dial — the refresh token may already have rotated.
   */
  authorizeInline?: (exchange: (input: {
    path: '/v1/token' | '/v1/ws-ticket'
    body: Record<string, unknown>
    accessToken?: string
  }) => Promise<{ status: number; body: unknown }>) => Promise<string>
}

/** Where the client dials: an http(s) base URL, and for the relay the slot dialer. */
export interface NodeRoute {
  baseUrl: string
  dial?: NodeSocketDialer
}

export type { TopicStream } from './environment-rpc-client'

/** Pure reads the sidebar, status bar and pickers issue alike; identical ones in flight share a request. */
const COALESCED_READS: ReadonlySet<string> = new Set([
  'environment.descriptor', 'environment.health', 'environment.status', 'environment.usage',
  'project.list', 'session.list', 'session.snapshot', 'git.status', 'git.branches',
])

const RPC_TIMEOUT_MS = 15_000
/** `session.snapshot` with `omitSessions` still shells out on a busy node; the body itself is small. */
const SNAPSHOT_HEAD_TIMEOUT_MS = 45_000
/** Read-only git that still shells out on the node (status/branches/diff). */
const GIT_READ_RPC_TIMEOUT_MS = 30_000
/** Long-running mutating git / large file RPCs (worktree, clone, handoff, bulk fs). */
const LONG_RPC_TIMEOUT_MS = 300_000
const HANDSHAKE_TIMEOUT_MS = 10_000
/** Channel handshake plus an inline refresh and ticket, one socket. */
const CHANNEL_CONNECT_TIMEOUT_MS = 15_000
/** One reconnect+resend after transport loss within a single rpc() call. */
const TRANSPORT_RETRY_ATTEMPTS = 2
/**
 * Application-level keepalive. A tunneled socket can stay readyState=OPEN long
 * after the tunnel died, so `close` alone is not a reliable liveness signal.
 */
const HEARTBEAT_INTERVAL_MS = 15_000
/**
 * Consecutive unanswered pings before the socket is declared dead. A tick on
 * which the socket read bytes is not a miss: on a slow link a pong can sit
 * behind one large frame for longer than two intervals while the link is live.
 */
const HEARTBEAT_MAX_MISSED = 2
/**
 * After one RPC deadline, ask the socket if it is still there. A slow node
 * answers; a half-open tunnel does not. This stays shorter than the heartbeat
 * so a dead link is not left to the next keepalive.
 */
const LIVENESS_PROBE_MS = 5_000

function rpcTimeoutMs(method: string, payload?: unknown): number | undefined {
  // Native provider deadlines still bound server work; user input has no deadline.
  // Heartbeats/close reject a lost transport without resending an App operation.
  if (
    method === 'mcpApps.provider' || method === 'codex.completeMcpOauth' || method === 'session.cleanup'
    || method === 'session.requestAgentsConfirm' || rpcWaitsForUser(method)
  ) return undefined
  // Only truly long mutators get 5 minutes — status/branches must not sit on 300s.
  // `git.fetch` is the remote-collab caller and already a mutating git, not a status read.
  if (
    method === 'git.clone' ||
    method === 'git.fetch' ||
    method === 'git.worktreeActivate' ||
    method === 'git.worktreeRollback' ||
    method === 'git.worktreeAssignBranch' ||
    method === 'git.worktreeHandoff' ||
    method === 'git.switchBranch' ||
    method === 'git.createBranch' ||
    method === 'session.fork' ||
    method === 'session.launchSuggestedTask' ||
    method === 'project.clone' ||
    method === 'workspace.writeFile' ||
    method === 'workspace.readFile'
  ) {
    return LONG_RPC_TIMEOUT_MS
  }
  // Event-head reads ask the node to skip session bodies. Old nodes ignore the
  // field and still return the full snapshot, so this budget covers that too.
  if (method === 'session.snapshot' && (payload as { omitSessions?: unknown } | null)?.omitSessions === true) {
    return SNAPSHOT_HEAD_TIMEOUT_MS
  }
  // A routed `terminal_wait_for` holds the call up to 120 s.
  if (method === 'terminal.tool') {
    return ROUTED_TERMINAL_DEADLINE_MS
  }
  // Controller long-poll — waitMs up to 30s + network headroom.
  if (method === 'session.hostActionsPoll') {
    return 45_000
  }
  // Node spawns the harness to read its real model catalog; that probe alone
  // budgets 20s (@superone/claude fetchClaudeModels). A 15s ceiling here would
  // abort the cold call and silently fall back to the stale built-in slug table.
  if (method === 'harness.resources' || method === 'harness.connect' || method === 'harness.systemInfo') {
    return 40_000
  }
  if (method.startsWith('git.')) {
    return GIT_READ_RPC_TIMEOUT_MS
  }
  return RPC_TIMEOUT_MS
}

/**
 * Authenticated WebSocket RPC client for superone.
 * Lives in Electron Main only — renderer never holds the socket.
 */
export class NodeRpcClient extends EnvironmentRpcClient {
  private readonly controlListeners = new Set<(event: import('@superone/shared/environment').ControlLostEvent) => void>()
  onControlLost(listener: (event: import('@superone/shared/environment').ControlLostEvent) => void): () => void {
    this.controlListeners.add(listener)
    return () => { this.controlListeners.delete(listener) }
  }
  private readonly clientEventListeners = new Set<(event: Exclude<import('@superone/shared/environment').ClientStreamMessage['event'], import('@superone/shared/environment').ControlLostEvent>) => void>()
  /** Directed pushes other than `control_lost`, including a voice SDP answer. */
  onClientEvent(listener: (event: Exclude<import('@superone/shared/environment').ClientStreamMessage['event'], import('@superone/shared/environment').ControlLostEvent>) => void): () => void {
    this.clientEventListeners.add(listener)
    return () => { this.clientEventListeners.delete(listener) }
  }
  private baseUrl: string
  private ws: NodeSocket | null = null
  private wsSocketId = 0
  private nextSocketId = 1
  /** Socket mid-handshake; not yet promoted to `ws`. Closed by `close()`. */
  private connectingWs: NodeSocket | null = null
  /** The promoted socket's protocol connection: its requests, streams and detail. */
  private conn: RpcConnection | null = null
  /** Loopback tunnel streams of the promoted socket; they end with it. */
  private tunnel: TunnelMux | null = null
  private closed = false
  private connectPromise: Promise<void> | null = null
  private connectGeneration = 0
  /** Reject the in-flight connect immediately from `close()`. */
  private connectFail: ((err: Error) => void) | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  /** requestId of a ping still awaiting its pong, per heartbeat tick. */
  private pendingPingId: string | null = null
  private missedPongs = 0
  /** One short ping after an RPC deadline. A second timeout does not start another. */
  private livenessProbe: { requestId: string; timer: ReturnType<typeof setTimeout> } | null = null
  /** Bytes the socket had read at the last heartbeat tick; null when it cannot say. */
  private lastBytesRead: number | null = null
  private readonly heartbeatIntervalMs: number
  /** Established encrypted channel per socket; absent on plain sockets. */
  private readonly channels = new WeakMap<NodeSocket, ChannelState>()
  private dial: NodeSocketDialer | undefined

  constructor(private readonly opts: NodeRpcClientOptions) {
    super()
    this.baseUrl = opts.baseUrl.replace(/\/$/, '')
    this.dial = opts.dial
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  /**
   * Update the HTTP/WS base URL while idle. Used after SSH tunnel rebuild so
   * retries target the fresh loopback port.
   */
  setBaseUrl(baseUrl: string): void {
    if (this.ws || this.connectingWs || this.connectPromise) {
      throw new Error('cannot setBaseUrl while connected or connecting')
    }
    this.baseUrl = baseUrl.replace(/\/$/, '')
  }

  getBaseUrl(): string {
    return this.baseUrl
  }

  /** Switch route (LAN, Tailscale, relay) while idle; same rule as `setBaseUrl`. */
  setRoute(route: NodeRoute): void {
    this.setBaseUrl(route.baseUrl)
    this.dial = route.dial
  }

  /**
   * Bytes read so far by the current socket, tagged with its id, so a caller can
   * tell a slow link that is still delivering from a dead one. Null without a
   * TCP socket (relay slot, not connected).
   */
  readProgress(): { socketId: number; bytes: number } | null {
    const bytes = this.ws ? socketBytesRead(this.ws) : null
    return bytes === null ? null : { socketId: this.wsSocketId, bytes }
  }

  /**
   * Drop a half-open promoted socket without permanently closing the client.
   * Used when a health probe fails while readyState is still OPEN so the next
   * supervisor dial is not stuck on a dead transport.
   * Does not fire onUnexpectedDisconnect (listeners removed first).
   */
  invalidateTransport(_reason?: string): void {
    if (this.closed) return
    this.dropCurrentSocket()
    // Also cancel an in-flight handshake so setBaseUrl/reconnect can proceed.
    const cancelConnect = this.connectFail
    this.connectFail = null
    this.connectGeneration += 1
    this.connectPromise = null
    if (cancelConnect) {
      cancelConnect(transportError('transport invalidated'))
    }
    const connecting = this.connectingWs
    this.connectingWs = null
    if (connecting) {
      try {
        connecting.removeAllListeners()
        connecting.close()
      } catch {
        /* ignore */
      }
    }
  }

  async connect(): Promise<void> {
    if (this.closed) throw transportError('client closed')
    if (this.connected) return
    if (this.connectPromise) return this.connectPromise

    const generation = this.connectGeneration
    this.connectPromise = this.doConnect(generation).finally(() => {
      this.connectPromise = null
    })
    return this.connectPromise
  }

  private async doConnect(generation: number): Promise<void> {
    if (this.closed || generation !== this.connectGeneration) {
      throw transportError('client closed')
    }
    const channelCredential = this.opts.mesh?.() ?? this.opts.channel
    // Header tickets are fetched before the socket. A channel node authenticates
    // on the socket itself once `channel_ready` says it can.
    let headerTicket: { ticket: string; ticketId: string; sig: string } | null = null
    if (!channelCredential) {
      const ticket = await this.wsTicket()
      if (this.closed || generation !== this.connectGeneration) {
        throw transportError('client closed')
      }
      const ticketId = ticket.split('.')[0] || ticket
      headerTicket = { ticket, ticketId, sig: this.ticketProof(ticketId) }
    } else if (this.closed || generation !== this.connectGeneration) {
      throw transportError('client closed')
    }
    const wsBase = this.baseUrl.replace(/^http/, 'ws')
    const url = `${wsBase}/ws`

    await new Promise<void>((resolve, reject) => {
      if (this.closed || generation !== this.connectGeneration) {
        reject(transportError('client closed'))
        return
      }
      let settled = false
      const channel = channelCredential
      if (this.dial && !channel) {
        reject(rpcResponseError('invalid_config', 'a relayed route needs the encrypted channel'))
        return
      }
      const ws: NodeSocket = channel
        ? (this.dial ?? dialWebSocket)(url)
        : new WebSocket(url, {
            headers: {
              'x-superone-ws-ticket': headerTicket!.ticket,
              'x-superone-ws-proof': headerTicket!.ticketId,
              'x-superone-ws-sig': headerTicket!.sig,
            },
          })
      this.connectingWs = ws

      let timer: ReturnType<typeof setTimeout> | null = null
      // Rejects an auth frame still waiting on this socket. removeAllListeners
      // would otherwise drop the exchange's handlers and leave it on its own timer.
      const authAbort = new AbortController()
      const handshakeLimit = channel ? CHANNEL_CONNECT_TIMEOUT_MS : HANDSHAKE_TIMEOUT_MS
      // Ticket fetch on an old node is outside the handshake slice, but the
      // whole connect still ends at this deadline.
      const connectDeadline = Date.now() + handshakeLimit + CHANNEL_CONNECT_TIMEOUT_MS
      const armHandshakeTimer = (ms: number): void => {
        if (settled) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => fail(transportError('handshake timeout')), Math.max(0, ms))
      }
      const pauseHandshakeTimer = (): void => {
        armHandshakeTimer(connectDeadline - Date.now())
      }
      const restartHandshakeTimer = (): void => {
        armHandshakeTimer(Math.min(handshakeLimit, connectDeadline - Date.now()))
      }
      const fail = (err: Error) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        timer = null
        authAbort.abort(err)
        if (this.connectFail === fail) this.connectFail = null
        if (this.connectingWs === ws) this.connectingWs = null
        try {
          ws.removeAllListeners()
          ws.close()
        } catch {
          /* ignore */
        }
        if (this.ws === ws) {
          this.ws = null
          this.wsSocketId = 0
        }
        reject(err)
      }

      this.connectFail = fail
      armHandshakeTimer(handshakeLimit)

      ws.on('error', (err) =>
        fail(transportError(err instanceof Error ? err.message : String(err))),
      )
      ws.on('close', () => {
        if (!settled) fail(transportError('websocket closed during handshake'))
      })

      const startProtocolHandshake = () => {
        const requestId = randomUUID()
        const onHs = (raw: WebSocket.RawData) => {
          try {
            const msg = this.decodeFrame(ws, raw) as {
              requestId?: string
              type?: string
              error?: { code?: string; message?: string }
            } | undefined
            if (msg?.requestId !== requestId) return
            if (timer) clearTimeout(timer)
            timer = null
            ws.off('message', onHs)
            if (msg.type === 'rpc_error' || msg.type !== 'handshake_ok') {
              // Preserve server code so supervisor can block (e.g. protocol_incompatible).
              fail(
                rpcResponseError(
                  msg.error?.code || 'protocol_incompatible',
                  msg.error?.message || 'handshake failed',
                ),
              )
              return
            }
            // Only promote socket after successful negotiation and if still current.
            if (this.closed || generation !== this.connectGeneration) {
              fail(transportError('client closed'))
              return
            }
            this.connectingWs = null
            if (this.connectFail === fail) this.connectFail = null
            const state = this.channels.get(ws)
            if (state) state.framing = true
            const socketId = this.nextSocketId++
            this.ws = ws
            this.wsSocketId = socketId
            const conn = new RpcConnection((message) => {
              try {
                this.sendFrame(ws, message)
              } catch (err) {
                throw transportError(err instanceof Error ? err.message : String(err))
              }
            }, {
              protocolVersion: PROTOCOL_GENERATION.current,
              newId: randomUUID,
              responseError: (error) => rpcResponseError(error.code, error.message, error.details),
              timeoutError: (method) => deadlineError(`rpc timeout: ${method}`),
              coalesces: (method) => COALESCED_READS.has(method),
              onControlLost: event => { for (const listener of this.controlListeners) listener(event) },
              onClientEvent: event => { for (const listener of this.clientEventListeners) listener(event) },
            })
            this.conn = conn
            const tunnel = new TunnelMux({
              send: (frame) => {
                // A dead socket ends every stream through `close` below.
                try {
                  const state = this.channels.get(ws)
                  ws.send(state ? state.channel.sealBytes(frame) : frame)
                } catch { /* ignore */ }
              },
            })
            this.tunnel = tunnel
            ws.on('message', (data, isBinary) => {
              let msg: unknown
              try {
                msg = this.decodeFrame(ws, data, isBinary)
              } catch (err) {
                // A frame that fails channel authentication means the stream is
                // no longer trustworthy; a malformed plain frame is ignored.
                if (this.channels.has(ws)) {
                  this.reportTransportDead(err instanceof Error ? err.message : String(err), socketId)
                }
                return
              }
              if (msg instanceof ReceivedTunnelFrame) {
                this.noteDelivery()
                tunnel.receive(msg.bytes)
              } else if (msg !== undefined) this.onMessage(conn, msg)
            })
            ws.on('close', () => {
              // Intentional drop/close remove listeners first — only unexpected
              // close of the current promoted socket reaches here.
              const wasCurrent = this.ws === ws
              if (wasCurrent) {
                this.ws = null
                this.wsSocketId = 0
                this.conn = null
                this.stopHeartbeat()
              }
              tunnel.close()
              if (this.tunnel === tunnel) this.tunnel = null
              // Only this socket's requests — never a replacement socket's.
              conn.close(transportError('websocket closed'))
              if (wasCurrent && !this.closed) {
                this.opts.onUnexpectedDisconnect?.('websocket closed')
              }
            })
            this.startHeartbeat()
            settled = true
            resolve()
          } catch (err) {
            fail(transportError(err instanceof Error ? err.message : String(err)))
          }
        }
        ws.on('message', onHs)
        this.sendFrame(ws, {
          type: 'handshake',
          requestId,
          payload: {
            protocol: { ...PROTOCOL_GENERATION },
            databaseSchema: { ...DATABASE_SCHEMA_GENERATION },
          },
        })
      }

      ws.on('open', () => {
        if (this.closed || generation !== this.connectGeneration) {
          fail(transportError('client closed'))
          return
        }
        if (!channel) {
          startProtocolHandshake()
          return
        }
        void this.attachThroughChannel(ws, channel, {
          pauseHandshakeTimer,
          restartHandshakeTimer,
          authSignal: authAbort.signal,
        }).then(
          () => {
            if (settled) return
            if (this.closed || generation !== this.connectGeneration) {
              fail(transportError('client closed'))
              return
            }
            startProtocolHandshake()
          },
          (err: Error) => fail(err),
        )
      })
    })
  }

  /**
   * @param commandKey Stable idempotency key for the logical mutation.
   *        When omitted for mutating methods, a key is minted once for this call
   *        and retained across internal transport reconnect/resend attempts.
   * @param reported Members the call came through before this desktop, when it
   *        sends another member's call on.
   * @param meshId The mesh the call is made in.
   */
  async rpc<T = unknown>(
    method: string,
    payload: unknown = {},
    environmentId?: string,
    commandKey?: string,
    reported?: readonly string[],
    meshId?: string,
  ): Promise<T> {
    if (this.closed) {
      throw transportError('client closed')
    }
    const envId = environmentId ?? this.opts.expectedEnvironmentId
    if (!envId) {
      throw rpcResponseError('invalid_argument', 'environmentId required')
    }
    const isMutating = isNodeMutatingCall(method, payload)
    // One key for the whole logical invocation, including transport retries.
    const idempotencyKey = isMutating ? commandKey || randomUUID() : undefined

    // Supervised clients let ConnectionSupervisor own dial/backoff — never self-reconnect.
    if (this.opts.supervised) {
      if (this.closed) {
        throw transportError('client closed')
      }
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        throw transportError('not connected')
      }
      return this.sendOnce<T>(method, payload, envId, idempotencyKey, reported, meshId)
    }

    let lastError: Error | null = null
    for (let attempt = 0; attempt < TRANSPORT_RETRY_ATTEMPTS; attempt++) {
      try {
        if (this.closed) {
          throw transportError('client closed')
        }
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          await this.connect()
        }
        return await this.sendOnce<T>(method, payload, envId, idempotencyKey, reported, meshId)
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
        // A dispatched App tool may have run even when its reply was lost.
        // Resending without a confirmed outcome could execute it twice.
        if (this.closed || attempt + 1 >= TRANSPORT_RETRY_ATTEMPTS || method === 'mcpApps.provider' || !isTransportError(lastError)) {
          throw lastError
        }
        // Drop dead socket so the next attempt reconnects; keep idempotencyKey.
        // Pending on the old socket are rejected by its close handler (socket-scoped).
        this.dropCurrentSocket()
      }
    }
    throw lastError ?? transportError(`rpc failed: ${method}`)
  }

  /**
   * Open a tunnel stream on the current socket: TCP to the node's own loopback
   * port, or its HTTP/2 proxy. `null` while disconnected or at the stream
   * limit. The stream ends with the socket: a reconnect never resumes it.
   */
  openTunnelStream(target: TunnelTarget, handlers: TunnelStreamHandlers): TunnelStream | null {
    return this.tunnel?.open(target, handlers) ?? null
  }

  private closeTunnel(): void {
    const tunnel = this.tunnel
    this.tunnel = null
    tunnel?.close()
  }

  private dropCurrentSocket(): void {
    const old = this.ws
    const oldConn = this.conn
    this.ws = null
    this.wsSocketId = 0
    this.conn = null
    this.stopHeartbeat()
    this.closeTunnel()
    oldConn?.close(transportError('websocket closed'))
    if (old) {
      try {
        old.removeAllListeners()
        old.close()
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Tear down a socket that is provably dead even though it never emitted
   * `close` (half-open tunnel), and hand recovery to the supervisor.
   * No-op when `socketId` is no longer the promoted socket.
   */
  private reportTransportDead(reason: string, socketId: number): void {
    if (this.closed) return
    if (!socketId || socketId !== this.wsSocketId) return
    this.dropCurrentSocket()
    this.opts.onUnexpectedDisconnect?.(reason)
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    if (this.heartbeatIntervalMs <= 0) return
    this.pendingPingId = null
    this.missedPongs = 0
    this.lastBytesRead = this.ws ? socketBytesRead(this.ws) : null
    this.heartbeatTimer = setInterval(() => this.heartbeatTick(), this.heartbeatIntervalMs)
    // Never hold the event loop open for a keepalive.
    this.heartbeatTimer.unref?.()
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    this.pendingPingId = null
    this.missedPongs = 0
    this.clearLivenessProbe()
  }

  private clearLivenessProbe(): void {
    if (!this.livenessProbe) return
    clearTimeout(this.livenessProbe.timer)
    this.livenessProbe = null
  }

  /**
   * An RPC deadline rejects that call only. The socket stays up unless this
   * probe also goes unanswered — a slow `session.snapshot` must not tear down
   * every other in-flight call.
   */
  private probeLivenessOnTimeout(socketId: number): void {
    if (this.closed || !socketId || socketId !== this.wsSocketId || this.livenessProbe) return
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      this.reportTransportDead('rpc timeout on a closed socket', socketId)
      return
    }
    const requestId = randomUUID()
    const readAtProbe = socketBytesRead(ws)
    const timer = setTimeout(() => {
      if (this.livenessProbe?.requestId !== requestId) return
      this.livenessProbe = null
      // Still reading: a slow link mid-frame, not a dead one. The heartbeat keeps watching.
      const read = socketBytesRead(ws)
      if (read !== null && readAtProbe !== null && read > readAtProbe) return
      this.reportTransportDead('liveness probe timed out after an rpc timeout', socketId)
    }, LIVENESS_PROBE_MS)
    timer.unref?.()
    this.livenessProbe = { requestId, timer }
    try {
      this.sendFrame(ws, { type: 'ping', requestId })
    } catch (err) {
      this.clearLivenessProbe()
      this.reportTransportDead(
        `liveness probe send failed: ${err instanceof Error ? err.message : String(err)}`,
        socketId,
      )
    }
  }

  private heartbeatTick(): void {
    const ws = this.ws
    const socketId = this.wsSocketId
    if (!ws || ws.readyState !== WebSocket.OPEN) return

    const read = socketBytesRead(ws)
    const reading = read !== null && this.lastBytesRead !== null && read > this.lastBytesRead
    this.lastBytesRead = read
    if (reading) {
      this.missedPongs = 0
    } else if (this.pendingPingId) {
      this.missedPongs += 1
      if (this.missedPongs >= HEARTBEAT_MAX_MISSED) {
        this.reportTransportDead(
          `heartbeat timeout after ${this.missedPongs} missed pongs`,
          socketId,
        )
        return
      }
    }

    const requestId = randomUUID()
    this.pendingPingId = requestId
    try {
      this.sendFrame(ws, { type: 'ping', requestId })
    } catch (err) {
      this.reportTransportDead(
        `heartbeat send failed: ${err instanceof Error ? err.message : String(err)}`,
        socketId,
      )
    }
  }

  private sendOnce<T>(
    method: string,
    payload: unknown,
    envId: string,
    idempotencyKey: string | undefined,
    reported?: readonly string[],
    meshId?: string,
  ): Promise<T> {
    const conn = this.conn
    if (!conn || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw transportError('not connected')
    }
    const socketId = this.wsSocketId
    return conn.request<T>(method, payload, {
      environmentId: envId,
      idempotencyKey,
      reported,
      meshId,
      timeoutMs: rpcTimeoutMs(method, payload),
      // Reject this call. A probe, not the deadline itself, decides whether the
      // tunnel is dead. Unsupervised retries must not treat the deadline as a
      // dropped socket either (`deadlineError` is not a transport error).
      onTimeout: () => this.probeLivenessOnTimeout(socketId),
    })
  }

  /**
   * Push the node's topic events after `afterSequence` (`topic.subscribe`). The
   * stream is bound to the current socket and ends with it; the caller
   * resubscribes from the last frame's `sequence`. Returns the unsubscribe.
   */
  async subscribeEvents(
    input: Omit<TopicSubscribeInput, 'subscriptionId'>,
    handlers: RpcStreamHandlers,
  ): Promise<TopicStream> {
    if (this.closed) throw transportError('client closed')
    const envId = this.opts.expectedEnvironmentId
    if (!envId) throw rpcResponseError('invalid_argument', 'environmentId required')
    const conn = this.conn
    if (!conn || !this.ws || this.ws.readyState !== WebSocket.OPEN) throw transportError('not connected')
    const subscriptionId = randomUUID()
    conn.openStream(subscriptionId, handlers)
    try {
      await this.sendOnce('topic.subscribe', { ...input, subscriptionId }, envId, undefined)
    } catch (err) {
      conn.closeStream(subscriptionId)
      throw err
    }
    return {
      close: () => {
        if (!conn.closeStream(subscriptionId)) return
        void this.rpc('topic.unsubscribe', { subscriptionId }).catch(() => {})
      },
      update: async (topics) => {
        // A stream whose socket is gone resubscribes with the current topics.
        if (this.conn !== conn || !conn.hasStream(subscriptionId)) return
        await this.sendOnce('topic.update', { subscriptionId, topics }, envId, undefined)
      },
    }
  }

  /** The link this client dials: a relay slot, or a socket of its own. */
  get tier(): 'relay' | 'lan' {
    return this.opts.tier?.() ?? (this.dial ? 'relay' : 'lan')
  }

  /**
   * Expand a summarized row of a session this connection loaded: the
   * revision-0 detail now, later packets to `onUpdate` while the socket lives.
   */
  async subscribeDetail(
    input: { sessionId: string; detailRef: string; subscriptionId: string; chunkedSnapshot?: boolean },
    onUpdate: (update: DetailUpdate) => void,
  ): Promise<DetailUpdate> {
    const conn = this.conn
    if (!conn || !this.ws || this.ws.readyState !== WebSocket.OPEN) throw transportError('not connected')
    const envId = this.opts.expectedEnvironmentId
    if (!envId) throw rpcResponseError('invalid_argument', 'environmentId required')
    conn.watchDetail(input.subscriptionId, onUpdate)
    try {
      return await this.sendOnce<DetailUpdate>('session.subscribeDetail', input, envId, undefined)
    } catch (err) {
      conn.unwatchDetail(input.subscriptionId)
      throw err
    }
  }

  async unsubscribeDetail(input: { sessionId: string; subscriptionId: string }): Promise<void> {
    if (!this.conn?.unwatchDetail(input.subscriptionId)) return
    await this.rpc('session.unsubscribeDetail', input).catch(() => {})
  }

  async getDescriptor(meshId?: string): Promise<ExecutionEnvironmentDescriptor> {
    const descriptor = await this.rpc<ExecutionEnvironmentDescriptor>('environment.descriptor', {}, undefined, undefined, undefined, meshId)
    if (
      this.opts.expectedEnvironmentId &&
      descriptor.environmentId !== this.opts.expectedEnvironmentId
    ) {
      throw Object.assign(new Error('environment identity mismatch'), { code: 'identity_conflict' })
    }
    if (
      this.opts.expectedNodePublicKeyFingerprint &&
      descriptor.nodePublicKeyFingerprint &&
      descriptor.nodePublicKeyFingerprint !== this.opts.expectedNodePublicKeyFingerprint
    ) {
      throw Object.assign(new Error('node public key fingerprint mismatch'), {
        code: 'identity_conflict',
      })
    }
    return descriptor
  }


  close(): void {
    this.closed = true
    this.connectGeneration += 1
    this.stopHeartbeat()
    // Synchronously reject in-flight connect (clears handshake timer via fail()).
    const cancelConnect = this.connectFail
    this.connectFail = null
    if (cancelConnect) {
      cancelConnect(transportError('client closed'))
    }
    this.conn?.close(transportError('client closed'))
    this.conn = null
    this.closeTunnel()
    const connecting = this.connectingWs
    this.connectingWs = null
    if (connecting) {
      try {
        connecting.removeAllListeners()
        connecting.close()
      } catch {
        /* ignore */
      }
    }
    const open = this.ws
    this.ws = null
    this.wsSocketId = 0
    if (open) {
      try {
        open.removeAllListeners()
        open.close()
      } catch {
        /* ignore */
      }
    }
  }

  private wsTicket(): Promise<string> {
    if (!this.opts.getWsTicket) throw rpcResponseError('invalid_config', 'this connection has no pairing')
    return this.opts.getWsTicket()
  }

  private ticketProof(ticketId: string): string {
    if (!this.opts.devicePrivateKeyPem) throw rpcResponseError('invalid_config', 'this connection has no pairing')
    return signWithDeviceKey(this.opts.devicePrivateKeyPem, ticketId)
  }

  /** Pause the handshake slice around an old node's ticket fetch, then restart it. */
  private async fetchTicketOutsideHandshake<T>(
    handshake: { pauseHandshakeTimer(): void; restartHandshakeTimer(): void },
    fetchTicket: () => Promise<T>,
  ): Promise<T> {
    handshake.pauseHandshakeTimer()
    try {
      return await fetchTicket()
    } finally {
      handshake.restartHandshakeTimer()
    }
  }

  /**
   * Open the encrypted channel on a fresh socket and attach it to the node
   * session with the ticket and device proof, all inside the channel.
   */
  private async attachThroughChannel(
    ws: NodeSocket,
    credential: ChannelCredential | MeshChannelCredential,
    handshake: { pauseHandshakeTimer(): void; restartHandshakeTimer(): void; authSignal: AbortSignal },
  ): Promise<void> {
    let channel: SecureChannel
    let inlineAuth = false
    let memberStatus: string | undefined
    try {
      const established = await establishSecureChannel(ws, credential, HANDSHAKE_TIMEOUT_MS)
      channel = established.channel
      inlineAuth = established.ready.inlineAuth === true
      memberStatus = established.ready.status
    } catch (err) {
      const e = err as { code?: string; message?: string }
      // A wrong pairing secret needs user action, not a reconnect loop.
      if (e.code === 'unauthorized' && !this.opts.mesh) throw rpcResponseError('unauthorized', e.message || 'channel authentication failed')
      throw transportError(e.message || 'encrypted channel failed')
    }
    this.channels.set(ws, {
      channel,
      encoder: new WireEncoder(nodeWireCompression),
      decoder: new WireDecoder(nodeWireCompression),
      framing: false,
    })
    if (this.opts.mesh) {
      // The node decides again on every dial: a suspension lifts, and a roster it just took may name this member.
      if (memberStatus && memberStatus !== 'ok') throw transportError(`the node does not take this member: ${memberStatus}`)
      return
    }
    const authorize = inlineAuth ? this.opts.authorizeInline : undefined
    // An old node has no inline auth, so the ticket is minted on its own
    // channel. That round trip must not consume this socket's handshake budget.
    const ticket = authorize
      ? await authorize((input) => exchangeOnSecureChannel(ws, channel, {
          ...input,
          timeoutMs: CHANNEL_CONNECT_TIMEOUT_MS,
          signal: handshake.authSignal,
        }))
      : await this.fetchTicketOutsideHandshake(handshake, () => this.wsTicket())
    const ticketId = ticket.split('.')[0] || ticket
    const sig = this.ticketProof(ticketId)
    const requestId = randomUUID()
    await new Promise<void>((resolve, reject) => {
      const onAttach = (raw: WebSocket.RawData) => {
        ws.off('message', onAttach)
        try {
          const msg = channel.open(raw as Buffer) as { type?: string; requestId?: string; error?: { code?: string; message?: string } }
          if (msg.type === 'attach_ok' && msg.requestId === requestId) {
            resolve()
            return
          }
          reject(rpcResponseError(msg.error?.code || 'unauthorized', msg.error?.message || 'attach failed'))
        } catch (err) {
          reject(transportError(err instanceof Error ? err.message : String(err)))
        }
      }
      ws.on('message', onAttach)
      this.sendFrame(ws, { type: 'attach', requestId, ticket, proof: ticketId, sig })
    })
  }

  private sendFrame(ws: NodeSocket, msg: unknown): void {
    const state = this.channels.get(ws)
    if (!state) {
      ws.send(JSON.stringify(msg))
      return
    }
    if (!state.framing) {
      ws.send(state.channel.seal(msg))
      return
    }
    for (const frame of state.encoder.encode(msg)) ws.send(state.channel.sealBytes(frame))
  }

  /**
   * Throws on malformed JSON, and on channel tampering or replay. `undefined`
   * while a fragmented message is still arriving.
   */
  private decodeFrame(ws: NodeSocket, data: WebSocket.RawData, isBinary = false): unknown {
    const state = this.channels.get(ws)
    if (!state) {
      // A plain socket carries messages as text, so a binary frame is a tunnel frame.
      if (!isBinary) return JSON.parse(data.toString())
      const bytes = data as Buffer
      if (!isTunnelFrame(bytes)) throw new Error('unexpected binary frame')
      return new ReceivedTunnelFrame(bytes)
    }
    const bytes = state.channel.openBytes(data as Buffer)
    return isTunnelFrame(bytes) ? new ReceivedTunnelFrame(bytes) : state.decoder.decode(bytes)
  }

  /** Any decrypted frame proves the socket still delivers, not only a pong. */
  private noteDelivery(): void {
    this.pendingPingId = null
    this.missedPongs = 0
    this.clearLivenessProbe()
  }

  private onMessage(conn: RpcConnection, raw: unknown): void {
    this.noteDelivery()
    if ((raw as { type?: unknown } | null)?.type === 'pong') return
    conn.receive(raw)
  }
}

/**
 * Bytes the socket's TCP connection has read, counting a frame still arriving.
 * A plain `ws` socket keeps its net.Socket on `_socket`; a relay slot has none,
 * and gets the frame-only check.
 */
function socketBytesRead(ws: NodeSocket): number | null {
  const read = (ws as { _socket?: { bytesRead?: unknown } })._socket?.bytesRead
  return typeof read === 'number' ? read : null
}

/**
 * One call missed its deadline. Not a transport failure: the socket may still
 * be fine, and a retry must not drop it or resend on that account alone.
 */
function deadlineError(message: string): Error {
  return Object.assign(new Error(message), {
    code: 'deadline_exceeded' as const,
    transport: false as const,
  })
}

/** Locally generated transport failure — safe to reconnect/resend with same key. */
function transportError(message: string): Error {
  return Object.assign(new Error(message), {
    code: 'unavailable' as const,
    transport: true as const,
  })
}

/** Server-originated RPC/handshake error — never auto-retried. */
function rpcResponseError(code: string, message: string, details?: Record<string, unknown>): Error {
  return Object.assign(new Error(message), {
    code,
    transport: false as const,
    rpcError: true as const,
    ...(details ? { details } : {}),
  })
}

function isTransportError(err: Error): boolean {
  // Only explicit local transport markers — never server rpc_error by message/code.
  return (err as { transport?: boolean }).transport === true
}
