import { meshMemberCredential } from '@superone/runtime/mesh/member-client'
import { dialThroughMember } from '@superone/runtime/mesh/member-tunnel'
import { ConnectionSupervisorCore, type SupervisorSnapshot } from '@superone/shared/environment'
import type { MeshAgentRoute } from './mesh-agent-routes'
import { probeNodeHealth } from './node-health-probe'
import { NodeRpcClient } from './node-rpc-client'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'

/** Never resolved: every socket of such a client goes through the member that carries it. */
const CARRIED_BASE_URL = 'http://carried.invalid'

export interface TunneledEnvironment {
  client: NodeRpcClient
  gateway: RemoteEnvironmentGateway
  supervisor: ConnectionSupervisorCore
}

/**
 * This desktop's own connection to an environment another member passes on
 * to it, carried by that member (`mesh/member-tunnel.ts`).
 *
 * It is the client, gateway and supervisor a paired node has. Only two things
 * differ: the socket is a stream on the link to the member in between, and
 * the channel proves this desktop's member key instead of a pairing, so the
 * node admits what was passed on to this desktop and nothing else. `route`
 * is read for each dial: whichever link is up then carries it.
 */
export function createTunneledEnvironment(input: {
  connectionId: string
  environmentId: string
  route(): MeshAgentRoute
  onState(snapshot: SupervisorSnapshot): void
}): TunneledEnvironment {
  const tunnel = () => {
    const route = input.route()
    if (!route.tunnel) throw Object.assign(new Error('no member carries a connection to this environment'), { code: 'unavailable' })
    return { ...route.tunnel, connection: route.connection }
  }
  const client = new NodeRpcClient({
    baseUrl: CARRIED_BASE_URL,
    dial: () => dialThroughMember(tunnel().connection, input.environmentId),
    mesh: () => {
      const { nodeHome, member } = tunnel()
      return meshMemberCredential(nodeHome, member)
    },
    tier: () => input.route().connection.relayLegs > 0 ? 'relay' : 'lan',
    expectedEnvironmentId: input.environmentId,
    expectedNodePublicKeyFingerprint: tunnel().member.key,
    supervised: true,
    // The close handler clears its socket first.
    onUnexpectedDisconnect: (error) => queueMicrotask(() => supervisor.notifyDisconnected(error)),
  })
  const gateway = new RemoteEnvironmentGateway(client)
  const supervisor: ConnectionSupervisorCore = new ConnectionSupervisorCore({
    environmentId: input.environmentId,
    connectionId: input.connectionId,
    connect: async () => {
      await client.connect()
      await gateway.refreshDescriptor()
    },
    healthProbe: async (reason) => await probeNodeHealth(client, reason) !== 'failed',
    invalidateTransport: (reason) => client.invalidateTransport(reason),
    onStateChange: input.onState,
  })
  return { client, gateway, supervisor }
}
