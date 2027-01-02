import {
  DATABASE_SCHEMA_GENERATION,
  PROTOCOL_GENERATION,
  negotiateHandshake,
} from '@superone/shared/environment'
import type { AuthenticatedClient } from './auth-service'
import { ReceivedTunnelFrame, type ConnectionWire } from './connection-wire'
import type { TunnelStream } from '@superone/shared/environment/loopback-tunnel'
import { createLoopbackTunnelServer, type LoopbackTunnelServer } from './loopback-tunnel'
import type { EventStreamHandle } from './event-stream'
import type { NodeIdentity } from './identity'
import type { RpcContext, RpcResult, RpcStreams } from './rpc-context'
import { meshPortOf } from './rpc-helpers'
import { ConnectionDelivery } from '../stream/delivery/connection-delivery'
import { deliveryPolicy, type ClientSurface, type ConnectionRoute } from '../stream/delivery-policy'
import type { ControlLeaseService } from '../lease/control-lease'
import { watchMeshGrants, watchMeshOffers } from '../mesh/grant-watch'
import { authorizeMeshCall } from '@superone/shared/environment/capability-registry'
import type { ControlLease } from '@superone/shared/environment'
import { readReportedChain } from '@superone/shared/environment/rpc'
import { TRANSCRIPT_WINDOW_METHOD } from '@superone/shared/environment/transcript-window'

/** Per-request fields the transport adds to the host's context. */
export interface NodeRpcRequestContext {
  client: AuthenticatedClient
  requestId?: string
  idempotencyKey?: string
  /** Members the caller says the call came through before it; logged, never an authorization. */
  reportedChain?: readonly string[]
  streams?: RpcStreams
}

export type NodeRpcDispatch<C extends NodeRpcRequestContext = RpcContext> = (
  method: string,
  payload: unknown,
  ctx: C,
) => Promise<RpcResult>

/** One connection's RPC handler; `dispose` closes its push streams with the connection. */
export type ConnectionRpc = ((read: () => unknown) => Promise<void>) & { dispose: () => void }

export interface ConnectionRpcOptions<C extends NodeRpcRequestContext> {
  identity: Pick<NodeIdentity, 'environmentId' | 'aliases'>
  client: AuthenticatedClient
  wire: ConnectionWire
  /** The link this connection came over; picks its delivery tier. */
  route: ConnectionRoute
  surface: ClientSurface
  context: Omit<C, keyof NodeRpcRequestContext>
  dispatch: NodeRpcDispatch<C>
  /** Authority notices are private to this authenticated principal. */
  control?: Pick<ControlLeaseService, 'get' | 'onChange'> & Partial<Pick<ControlLeaseService, 'revokeHolder'>>
  holdsControl?: (lease: ControlLease) => boolean
  /** Trusted host routing, available only on surfaces authorized to reach other environments. */
  routeRpc?: (environmentId: string, method: string, payload: unknown, ctx: C) => Promise<RpcResult>
  isRevoked: (clientSessionId: string) => boolean
  close: (code: number, reason: string) => void
  /**
   * Serve the loopback tunnel on this connection. Absent on a host or link
   * that does not offer it: a stream is then refused as `forbidden`.
   */
  loopbackTunnel?: LoopbackTunnelPolicy
  /** Carries this client's tunnel stream to another mesh member this host passes on (`mesh/member-tunnel.ts`). */
  memberTunnel?: (stream: TunnelStream, environmentId: string) => void
}

/** What a host decides about loopback tunnel streams; read again for every stream. */
export interface LoopbackTunnelPolicy {
  allowed(client: AuthenticatedClient): boolean
  blockedPorts?(): readonly number[]
}

/**
 * The protocol on one authenticated connection, whatever carries it (a node
 * socket, a relay slot, a phone link): generation handshake, envelope checks,
 * dispatch with the connection's push streams and delivery, replies to the
 * asking connection.
 */
export function createConnectionRpc<C extends NodeRpcRequestContext>(opts: ConnectionRpcOptions<C>): ConnectionRpc {
  const { wire, client, identity } = opts
  const send = wire.reply
  const granted = new Map<string, ControlLease>()
  const resourceKey = (resource: ControlLease['resource']) => JSON.stringify([resource.environmentId,
    'sessionId' in resource ? 'session' : 'terminal', 'sessionId' in resource ? resource.sessionId : resource.terminalId])
  const holds = opts.holdsControl ?? ((lease: ControlLease) => lease.holderClientId === client.clientSessionId)
  const stopControl = opts.control?.onChange((resource, lease) => {
    const key = resourceKey(resource)
    const previous = granted.get(key)
    if (lease && holds(lease)) granted.set(key, lease)
    else granted.delete(key)
    if (previous && (!lease || !holds(lease) || lease.leaseId !== previous.leaseId || lease.generation !== previous.generation)) {
      wire.reply({ type: 'client', event: { type: 'control_lost', resource, leaseId: previous.leaseId, generation: previous.generation } })
    }
  })
  let negotiatedGeneration: { protocol: number; databaseSchema: number } | undefined
  let tunnel: LoopbackTunnelServer | null = null
  const openStreams = new Map<string, EventStreamHandle>()
  const streams: RpcStreams = {
    open(subscriptionId, stream) {
      openStreams.get(subscriptionId)?.close()
      openStreams.set(subscriptionId, stream)
    },
    close(subscriptionId) {
      openStreams.get(subscriptionId)?.close()
      openStreams.delete(subscriptionId)
    },
    get: (subscriptionId) => openStreams.get(subscriptionId),
    push: wire.push,
    flow: wire.flow,
    delivery: new ConnectionDelivery(deliveryPolicy(opts.route, opts.surface)),
    fail(reason: string) {
      const ids = [...openStreams.keys()]
      if (ids.length === 0) wire.push({ type: 'client', event: { type: 'grant_revoked', reason } })
      for (const id of ids) {
        wire.push({ type: 'client', event: { type: 'grant_revoked', reason, subscriptionId: id } })
        openStreams.get(id)?.close()
        openStreams.delete(id)
      }
    },
  }
  interface MeshPort {
    nodeHome?: string
    meshHome?: string
    grantsFor?(fingerprint: string): Array<{ capability: string; scope?: Record<string, unknown> | null }>
    unbind?(clientSessionId: string): void
    forMesh?(meshId: string): MeshPort | undefined
  }
  const hostMesh = (opts.context as { mesh?: MeshPort }).mesh
  /** The mesh this client came in by. A paired client names it when it binds (`mesh.bind`), and may bind in several, one after another. */
  const meshOfClient = (): MeshPort | undefined => meshPortOf(hostMesh, client.meshId)
  const meshPort = meshOfClient()
  /** Meshes this connection may call in: the one its channel was opened in, or each one a paired client bound in. */
  const boundMeshes = new Set<string>(client.meshId ? [client.meshId] : [])
  const homeOf = (mesh: MeshPort | undefined) => mesh?.meshHome ?? mesh?.nodeHome
  const nodeHome = homeOf(meshPort)
  // A mesh member holds every scope, so the host's scope check passes it. A
  // tunnel reaches any local port, as a terminal here can, so it also needs
  // the grant a terminal needs (`agent`), read again for every stream.
  const meshTunnelGranted = (): boolean => {
    if (client.mesh !== true) return true
    const grants = client.meshFingerprint && meshPort?.grantsFor ? meshPort.grantsFor(client.meshFingerprint) : []
    return authorizeMeshCall({ method: 'terminal.create', grants }).ok
  }
  const stopGrantWatch = client.mesh === true && client.meshFingerprint && nodeHome
    ? watchMeshGrants(nodeHome, client.meshFingerprint, (reason) => {
        streams.fail?.(reason)
        opts.control?.revokeHolder?.(client.clientSessionId)
        opts.close(4003, 'grant_revoked')
      })
    : undefined
  // A member that exchanges offers with this host over this connection, a
  // paired client that bound its key or a node's or desktop's own link, is
  // told to ask again when what this host offers changes. A phone reads what
  // it holds from the descriptor.
  const offerWatches = new Map<string, () => void>()
  const watchOffers = () => {
    const home = homeOf(meshOfClient())
    if (!home || offerWatches.has(home)) return
    offerWatches.set(home, watchMeshOffers(home, (except) => {
      const exchanges = client.mesh !== true || client.meshKind === 'node' || client.meshKind === 'desktop'
      if (exchanges && client.meshFingerprint && client.meshFingerprint !== except) {
        wire.push({ type: 'client', event: { type: 'mesh_offers_changed' } })
      }
    }))
  }
  watchOffers()

  const handle = async (read: () => unknown): Promise<void> => {
    let requestId = 'unknown'
    try {
      if (opts.isRevoked(client.clientSessionId)) {
        opts.close(4001, 'session_revoked')
        return
      }

      const received = read()
      if (received instanceof ReceivedTunnelFrame) {
        // Tunnel frames are not RPC: no envelope, no reply. Before the
        // generation handshake the peer's framing is not agreed yet.
        if (!negotiatedGeneration) return
        tunnel ??= createLoopbackTunnelServer({
          send: wire.tunnel,
          allowed: () => !opts.isRevoked(client.clientSessionId) && (opts.loopbackTunnel?.allowed(client) ?? false) && meshTunnelGranted(),
          blockedPorts: opts.loopbackTunnel?.blockedPorts,
          member: opts.memberTunnel,
        })
        tunnel.receive(received.bytes)
        return
      }
      const msg = received as {
        type?: string
        requestId?: string
        method?: string
        payload?: unknown
        environmentId?: string
        protocolVersion?: number
        idempotencyKey?: string
        reported?: unknown
        meshId?: unknown
      }
      requestId = msg.requestId || 'unknown'

      if (msg.type === 'ping') {
        send({ type: 'pong', requestId })
        return
      }

      if (msg.type === 'handshake') {
        const remote = (msg.payload || {}) as {
          protocol?: unknown
          databaseSchema?: unknown
        }
        const result = negotiateHandshake(
          {
            protocol: { ...PROTOCOL_GENERATION },
            databaseSchema: { ...DATABASE_SCHEMA_GENERATION },
          },
          {
            protocol: remote.protocol as { current: number; min: number; max: number },
            databaseSchema: remote.databaseSchema as { current: number; min: number; max: number },
          },
        )
        if (!result.ok) {
          send({
            type: 'rpc_error',
            requestId,
            error: { code: 'protocol_incompatible', message: result.reason },
          })
          opts.close(4002, 'protocol_incompatible')
          return
        }
        negotiatedGeneration = { protocol: result.protocol, databaseSchema: result.databaseSchema }
        send({
          type: 'handshake_ok',
          requestId,
          result: {
            protocol: result.protocol,
            databaseSchema: result.databaseSchema,
            environmentId: identity.environmentId,
          },
        })
        wire.startFraming()
        return
      }

      if (msg.type !== 'rpc' && !msg.method) {
        send({
          type: 'rpc_error',
          requestId,
          error: { code: 'invalid_argument', message: 'expected rpc message' },
        })
        return
      }

      const method = msg.method || ''
      const bootstrapRead =
        method === 'environment.descriptor' ||
        method === 'environment.health' ||
        method === 'environment.systemInfo'
      if (!negotiatedGeneration && !bootstrapRead) {
        send({
          type: 'rpc_error',
          requestId,
          error: {
            code: 'failed_precondition',
            message: 'handshake required before non-bootstrap RPC',
          },
        })
        return
      }
      if (negotiatedGeneration && msg.protocolVersion !== negotiatedGeneration.protocol) {
        send({
          type: 'rpc_error',
          requestId,
          error: {
            code: 'protocol_incompatible',
            message:
              msg.protocolVersion === undefined
                ? 'protocolVersion required on RPC envelopes after handshake'
                : `protocolVersion ${msg.protocolVersion} not negotiated`,
          },
        })
        return
      }

      const local = msg.environmentId === identity.environmentId || identity.aliases?.includes(msg.environmentId ?? '')
      if (!msg.environmentId || (!local && !opts.routeRpc)) {
        send({
          type: 'rpc_error',
          requestId,
          error: {
            code: 'environment_mismatch',
            message: msg.environmentId
              ? 'environmentId does not match this node'
              : 'environmentId is required on every RPC envelope',
          },
        })
        return
      }

      // A call that names its mesh is served there or not at all. A bind names the one it asks for in its proof.
      const namedMesh = method !== 'mesh.bind' && msg.meshId !== undefined ? String(msg.meshId).toLowerCase() : undefined
      const meshId = namedMesh ?? client.meshId
      const mesh = meshPortOf(hostMesh, meshId)
      if (namedMesh !== undefined && (!boundMeshes.has(namedMesh) || !mesh)) {
        send({ type: 'rpc_error', requestId, error: { code: 'failed_precondition', message: 'this connection is not bound in the mesh the call names' } })
        return
      }

      const context = {
        ...opts.context,
        ...(meshId ? { mesh, meshId } : {}),
        client,
        requestId,
        idempotencyKey: msg.idempotencyKey,
        reportedChain: readReportedChain(msg.reported),
        streams,
      } as C
      // A local call meets the grant check in dispatch. A routed one goes out with
      // this host's credentials, so the route decides who may send it (`mesh/member-router.ts`).
      const result = local
        ? await opts.dispatch(method, msg.payload, context)
        : await opts.routeRpc!(msg.environmentId!, method, msg.payload, context)
      if (method === 'mesh.bind' && !result.error) {
        if (client.meshId) boundMeshes.add(client.meshId)
        watchOffers()
      }
      if (local && opts.control && !result.error && result.result
        && (method === 'session.acquireControl' || method === 'terminal.acquireControl')) {
        const lease = result.result as ControlLease
        const current = opts.control.get(lease.resource)
        if (!current || !holds(current) || current.leaseId !== lease.leaseId || current.generation !== lease.generation) {
          send({ type: 'rpc_error', requestId, error: { code: 'lease_stale', message: 'Control changed before admission completed' } })
          return
        }
        granted.set(resourceKey(current.resource), current)
      }
      if (result.error) {
        send({ type: 'rpc_error', requestId, error: result.error })
      } else {
        // A window page moves the holder's held window. Patches already queued
        // were diffed against the window before it, so the page must not overtake them.
        send({ type: 'rpc_result', requestId, result: result.result }, { afterStream: method === TRANSCRIPT_WINDOW_METHOD })
      }
    } catch (err) {
      const e = err as { message?: string; code?: string }
      send({
        type: 'rpc_error',
        requestId,
        error: { code: e.code || 'internal', message: e.message || 'internal error' },
      })
    }
  }
  const miniAppsPort = (opts.context as { miniApps?: { cancelClient?(clientSessionId: string): void } }).miniApps
  return Object.assign(handle, {
    dispose: () => {
      stopGrantWatch?.()
      for (const stop of offerWatches.values()) stop()
      miniAppsPort?.cancelClient?.(client.clientSessionId)
      if (client.mesh !== true && client.meshFingerprint) meshPort?.unbind?.(client.clientSessionId)
      stopControl?.()
      granted.clear()
      for (const stream of openStreams.values()) stream.close()
      openStreams.clear()
      tunnel?.close()
      tunnel = null
    },
  })
}
