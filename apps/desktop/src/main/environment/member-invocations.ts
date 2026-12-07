import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { dialMeshMember, memberRoutesOf, orderMemberRoutes, type MeshMemberRoute } from '@superone/runtime/mesh/member-links'
import type { MeshMemberConnection } from '@superone/runtime/mesh/member-client'
import { meshStatus } from '@superone/runtime/mesh/store'
import { NamedInvocations } from '@superone/runtime/mesh/target'
import { meshActiveDomain } from '../node-host/mesh-domain-ref'
import { EnvironmentRpcClient } from './environment-rpc-client'
import { memberInvocationId } from './member-invocation-id'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'
import { RemoteHostActionConsumer, type HostActionExecutor } from './remote-host-action-consumer'

const unavailable = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })

/** A mesh member connection as the gateway and the consumer use one: calls only. */
class MemberInvocationClient extends EnvironmentRpcClient {
  constructor(private readonly connection: MeshMemberConnection) {
    super()
  }

  get connected(): boolean {
    return !this.connection.closed
  }

  get tier(): 'relay' | 'lan' {
    return this.connection.relayLegs > 0 ? 'relay' : 'lan'
  }

  rpc<T = unknown>(method: string, payload?: unknown, environmentId?: string, commandKey?: string, reported?: readonly string[]): Promise<T> {
    return this.connection.rpc<T>(method, payload, environmentId, commandKey, reported)
  }

  getDescriptor(): Promise<ExecutionEnvironmentDescriptor> {
    return this.rpc<ExecutionEnvironmentDescriptor>('environment.descriptor')
  }

  subscribeEvents(): Promise<never> {
    return Promise.reject(unavailable('a member connection carries calls only'))
  }

  subscribeDetail(): Promise<never> {
    return Promise.reject(unavailable('a member connection carries calls only'))
  }

  async unsubscribeDetail(): Promise<void> {}
}

/** How long a connection already open is given to show the host still holds its end. */
const PROBE_TIMEOUT_MS = 3_000

function answers(connection: MeshMemberConnection): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS)
    connection.rpc('environment.health').then(() => true, () => false).then((ok) => {
      clearTimeout(timer)
      resolve(ok)
    })
  })
}

/** Waits before each try to reach a session host again for files still owed to it. */
const REDIAL_DELAYS_MS = [2_000, 10_000, 30_000, 60_000, 120_000]

interface Invocation {
  connectionId: string
  hostKey: string
  environmentId: string
  connection: MeshMemberConnection
  gateway: RemoteEnvironmentGateway
  consumer: RemoteHostActionConsumer
}

export interface MemberInvocationsOptions {
  executor: HostActionExecutor
  concurrency?: number
  pollWaitMs?: number
  /** Deferred uploads of files this desktop owes the session host, per connection. */
  transfers?: () => { start(connectionId: string): void; stop(connectionId: string): void } | null
  /** Whether a file is still owed over that connection: it is opened again for it after it closed. */
  owes?: (connectionId: string) => boolean
  redialDelaysMs?: readonly number[]
  /** The ways to a member; defaults to the listeners and relay rooms its route hints and roster entry name. */
  routesOf?: (member: RosterMember, members: readonly RosterMember[]) => MeshMemberRoute[]
  /** Dials one member may ask for to session hosts other than itself, within a minute. */
  dialsPerMinute?: number
  log?: { info(message: string): void; warn(message: string): void }
}

/** A member that asks for another member makes this desktop open a connection; this is how often it may. */
const DIALS_PER_WINDOW = 6
const DIAL_WINDOW_MS = 60_000

type RosterMember = NonNullable<ReturnType<typeof meshStatus>['members']>[number]

/**
 * This desktop's connections to session hosts that asked it to run tools
 * for their sessions (`invocation.wake`).
 *
 * Each is a mesh channel this desktop dials with its member key to the
 * member that asked, with the Host Action consumer running on it: poll,
 * claim, execute, respond. It is no pairing: it is listed nowhere, controls
 * no session, and holds no lease. It ends when the transport closes; the
 * session host asks again when it has another action, and this desktop
 * dials again by itself, a few times, while it still owes the host a
 * file. Files are written to the host without a session lease; the host
 * takes a provider's files only under that provider's own directory of the
 * session's zone.
 */
export class MemberInvocations {
  private readonly live = new Map<string, Invocation>()
  private readonly opening = new Map<string, Promise<void>>()
  /** The actions other members asked this desktop to run for session hosts it grants nothing itself. */
  readonly named = new NamedInvocations()
  /** When each member last made this desktop dial a session host other than itself. */
  private readonly asked = new Map<string, number[]>()
  /** Tries made for files owed, and the wait before the next, per connection. */
  private readonly redials = new Map<string, { tries: number; timer: ReturnType<typeof setTimeout> | null }>()

  constructor(private readonly options: MemberInvocationsOptions) {}

  /**
   * Connect to a member of this desktop's mesh and run the consumer there.
   * Resolves once it runs; rejects when the member cannot be reached.
   * `askedBy`: the member that asked, when it asks for another member; how
   * often it makes this desktop dial is limited.
   */
  connect(hostKey: string, askedBy?: string): Promise<void> {
    const key = hostKey.toLowerCase()
    const running = this.opening.get(key)
    if (running) return running
    const work = this.open(key, askedBy?.toLowerCase()).finally(() => { this.opening.delete(key) })
    this.opening.set(key, work)
    return work
  }

  /** Whether a member may make this desktop dial another session host now; counts the dial when it may. */
  private paced(askedBy: string): boolean {
    const now = Date.now()
    const recent = (this.asked.get(askedBy) ?? []).filter((at) => now - at < DIAL_WINDOW_MS)
    if (recent.length >= (this.options.dialsPerMinute ?? DIALS_PER_WINDOW)) return false
    recent.push(now)
    if (this.asked.size >= 256) this.asked.clear()
    this.asked.set(askedBy, recent)
    return true
  }

  private async open(hostKey: string, askedBy?: string): Promise<void> {
    const domain = meshActiveDomain()
    if (!domain) throw unavailable('this device is in no mesh')
    const members = meshStatus(domain.nodeHome).members ?? []
    const member = members.find((row) => row.key === hostKey && row.key !== domain.memberFingerprint)
    if (!member) throw unavailable('the session host is no member of this mesh')
    const connectionId = memberInvocationId(member.environmentId)
    const existing = this.live.get(connectionId)
    if (existing && !existing.connection.closed) {
      // The host asks because it sees no consumer: a connection it no longer holds its end of is replaced.
      if (await answers(existing.connection)) return
      this.end(existing, 'stale')
    }
    if (askedBy && askedBy !== hostKey && !this.paced(askedBy)) throw unavailable('asked to connect to session hosts too often')
    const { connection, route } = await dialMeshMember({
      nodeHome: domain.nodeHome,
      member,
      routes: orderMemberRoutes(this.options.routesOf?.(member, members) ?? memberRoutesOf(domain.nodeHome, member, members), new Map()),
    })
    try {
      const client = new MemberInvocationClient(connection)
      const gateway = new RemoteEnvironmentGateway(client)
      // The sync zone and the methods the host serves are read from its descriptor.
      gateway.rememberDescriptor(await client.getDescriptor())
      const consumer = new RemoteHostActionConsumer({
        connectionId,
        client,
        executor: this.options.executor,
        ...(this.options.concurrency ? { concurrency: this.options.concurrency } : {}),
        ...(this.options.pollWaitMs ? { pollWaitMs: this.options.pollWaitMs } : {}),
      })
      const invocation: Invocation = { connectionId, hostKey, environmentId: member.environmentId, connection, gateway, consumer }
      this.live.set(connectionId, invocation)
      connection.onClose(() => this.end(invocation, 'closed'))
      if (connection.closed) throw unavailable('the connection to the session host closed')
      consumer.start()
      this.options.transfers?.()?.start(connectionId)
      this.options.log?.info(`[member-invocation] ${hostKey.slice(0, 8)}: serving over ${route.id}`)
    } catch (err) {
      connection.close()
      throw err
    }
  }

  private end(invocation: Invocation, reason: string): void {
    if (this.live.get(invocation.connectionId) !== invocation) return
    this.live.delete(invocation.connectionId)
    this.options.transfers?.()?.stop(invocation.connectionId)
    invocation.consumer.stop(reason)
    invocation.connection.close()
    // The host asks again for an action, never for a file: one still owed goes over a connection opened for it.
    if (reason === 'closed') this.redial(invocation.connectionId, invocation.hostKey)
  }

  private owes(connectionId: string): boolean {
    try {
      return this.options.owes?.(connectionId) === true
    } catch {
      return false
    }
  }

  private redial(connectionId: string, hostKey: string): void {
    const delays = this.options.redialDelaysMs ?? REDIAL_DELAYS_MS
    const state = this.redials.get(connectionId) ?? { tries: 0, timer: null }
    if (!this.owes(connectionId)) {
      this.redials.delete(connectionId)
      return
    }
    if (state.timer || state.tries >= delays.length) return
    state.timer = setTimeout(() => {
      state.timer = null
      state.tries += 1
      if (this.live.has(connectionId) || !this.owes(connectionId)) return
      this.connect(hostKey).catch(() => this.redial(connectionId, hostKey))
    }, delays[state.tries])
    state.timer.unref?.()
    this.redials.set(connectionId, state)
  }

  /** The gateway of a member connection, or null when the id names none that is open. */
  resolve(connectionId: string): { gateway: RemoteEnvironmentGateway; environmentId: string } | null {
    const found = this.live.get(connectionId)
    return found && !found.connection.closed ? { gateway: found.gateway, environmentId: found.environmentId } : null
  }

  /** Calls to a session host this desktop serves, for a confirmation raised there. */
  link(environmentId: string): { rpc(method: string, payload?: unknown): Promise<unknown> } | null {
    const found = this.live.get(memberInvocationId(environmentId))
    return found && !found.connection.closed ? { rpc: (method, payload) => found.connection.rpc(method, payload) } : null
  }

  stopAll(reason = 'stopped'): void {
    for (const state of this.redials.values()) if (state.timer) clearTimeout(state.timer)
    this.redials.clear()
    for (const invocation of [...this.live.values()]) this.end(invocation, reason)
  }
}
