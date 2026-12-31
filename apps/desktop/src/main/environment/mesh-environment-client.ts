import { randomUUID } from 'node:crypto'
import type { MeshMemberConnection } from '@superone/runtime/mesh/member-client'
import type { ClientStreamMessage, ControlLostEvent, ExecutionEnvironmentDescriptor, TopicSubscribeInput } from '@superone/shared/environment'
import type { DetailUpdate } from '@superone/shared/environment/detail'
import type { RpcStreamHandlers } from '@superone/shared/environment/rpc-connection'
import { EnvironmentRpcClient, type TopicStream } from './environment-rpc-client'

const unavailable = () => Object.assign(new Error('Mesh environment disconnected'), { code: 'unavailable' })

/** Borrow an authenticated member link. Only its owner can close the transport. */
export class MeshEnvironmentClient extends EnvironmentRpcClient {
  private readonly cleanup = new Set<() => void>()
  private detached = false

  constructor(readonly connection: MeshMemberConnection) {
    super()
  }

  get connected(): boolean {
    return !this.detached && !this.connection.closed
  }

  get tier(): 'relay' | 'lan' {
    return this.connection.relayLegs > 0 ? 'relay' : 'lan'
  }

  detach(): void {
    for (const stop of this.cleanup) stop()
    this.cleanup.clear()
    for (const [subscriptionId, sessionId] of this.details) void this.unsubscribeDetail({ subscriptionId, sessionId })
    this.detached = true
  }

  rpc<T = unknown>(method: string, payload?: unknown, environmentId?: string, commandKey?: string, reported?: readonly string[]): Promise<T> {
    if (!this.connected) return Promise.reject(unavailable())
    return this.connection.rpc<T>(method, payload, environmentId, commandKey, reported)
  }

  async getDescriptor(): Promise<ExecutionEnvironmentDescriptor> {
    const descriptor = await this.rpc<ExecutionEnvironmentDescriptor>('environment.descriptor')
    if (!matchesMember(this.connection, descriptor)) {
      throw Object.assign(new Error('Mesh member identity mismatch'), { code: 'identity_conflict' })
    }
    return meshDescriptor(descriptor)
  }

  private listen(listener: (event: ClientStreamMessage['event']) => void): () => void {
    if (!this.connected || !this.connection.onPush) return () => {}
    const stop = this.connection.onPush(listener)
    this.cleanup.add(stop)
    return () => { this.cleanup.delete(stop); stop() }
  }

  onControlLost(listener: (event: ControlLostEvent) => void): () => void {
    return this.listen(event => { if (event.type === 'control_lost') listener(event) })
  }

  onClientEvent(listener: (event: Exclude<ClientStreamMessage['event'], ControlLostEvent>) => void): () => void {
    return this.listen(event => { if (event.type !== 'control_lost') listener(event) })
  }

  async subscribeEvents(input: Omit<TopicSubscribeInput, 'subscriptionId'>, handlers: RpcStreamHandlers): Promise<TopicStream> {
    const streams = this.connection.streams
    if (!this.connected || !streams) throw unavailable()
    const subscriptionId = randomUUID()
    const close = () => {
      this.cleanup.delete(close)
      if (streams.closeStream(subscriptionId)) void this.rpc('topic.unsubscribe', { subscriptionId }).catch(() => {})
    }
    streams.openStream(subscriptionId, handlers)
    this.cleanup.add(close)
    try {
      await this.rpc('topic.subscribe', { ...input, subscriptionId })
      if (!this.connected) throw unavailable()
    } catch (error) {
      this.cleanup.delete(close)
      streams.closeStream(subscriptionId)
      throw error
    }
    return {
      close,
      update: async topics => {
        if (streams.hasStream(subscriptionId)) await this.rpc('topic.update', { subscriptionId, topics })
      },
    }
  }

  private readonly details = new Map<string, string>()

  async subscribeDetail(
    input: { sessionId: string; detailRef: string; subscriptionId: string; chunkedSnapshot?: boolean },
    onUpdate: (update: DetailUpdate) => void,
  ): Promise<DetailUpdate> {
    const streams = this.connection.streams
    if (!this.connected || !streams) throw unavailable()
    streams.watchDetail(input.subscriptionId, onUpdate)
    this.details.set(input.subscriptionId, input.sessionId)
    try {
      const result = await this.rpc<DetailUpdate>('session.subscribeDetail', input)
      if (!this.connected) throw unavailable()
      return result
    } catch (error) {
      this.details.delete(input.subscriptionId)
      streams.unwatchDetail(input.subscriptionId)
      throw error
    }
  }

  async unsubscribeDetail(input: { sessionId: string; subscriptionId: string }): Promise<void> {
    if (!this.details.delete(input.subscriptionId) || !this.connection.streams?.unwatchDetail(input.subscriptionId)) return
    await this.rpc('session.unsubscribeDetail', input).catch(() => {})
  }
}

export function matchesMember(connection: MeshMemberConnection, descriptor: ExecutionEnvironmentDescriptor): boolean {
  return descriptor.environmentId === connection.environmentId &&
    (!descriptor.nodePublicKeyFingerprint || descriptor.nodePublicKeyFingerprint === connection.memberKey)
}

/** Member links do not carry loopback tunnel frames. */
export function meshDescriptor(descriptor: ExecutionEnvironmentDescriptor): ExecutionEnvironmentDescriptor {
  const capabilities = { ...descriptor.capabilities }
  delete capabilities.loopbackTunnelV1
  delete capabilities.loopbackH2ProxyV1
  return { ...descriptor, capabilities }
}
