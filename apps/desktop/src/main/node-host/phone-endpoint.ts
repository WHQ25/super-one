import { createConnectionRpc, createFramedWire, type AuthenticatedClient, type RpcContext } from '@superone/runtime/server'
import { meshHomeById } from '@superone/runtime/mesh/store'
import { ADMIN_PAIRING_SCOPES } from '@superone/shared/environment'
import log from '../logger'
import type { DesktopDomain } from './desktop-domain'
import { bindControlActor } from '@superone/runtime/lease'

/** One open link of a paired phone (a LAN socket or its relay slot), as the endpoint writes to it. */
export interface PhoneLink {
  deviceId: string
  /** The pairing's key id; the actor's fingerprint. */
  keyId: string
  /** The mesh a member connected in. */
  meshId?: string
  transport: 'lan' | 'relay'
  /** Seal one protocol frame for this link's channel and send it. */
  write(frame: Uint8Array): void
  /** Bytes the link's socket still holds. */
  buffered(): number
  close(code: number, reason: string): void
}

/** A phone's protocol connection on one link: frames in, closed with the link. */
export interface PhoneConnection {
  receive(frame: Uint8Array): void
  close(): void
}

export function phoneClient(link: Pick<PhoneLink, 'deviceId' | 'keyId' | 'meshId'>): AuthenticatedClient {
  if (link.keyId.startsWith('mesh:')) {
    const fingerprint = link.keyId.slice('mesh:'.length)
    return {
      clientSessionId: `phone:${link.deviceId}`,
      scopes: [...ADMIN_PAIRING_SCOPES],
      devicePublicKeyFingerprint: fingerprint,
      devicePublicKeyPem: '',
      mesh: true,
      meshFingerprint: fingerprint,
      meshKind: 'phone',
      ...(link.meshId ? { meshId: link.meshId } : {}),
      hostActionConsumer: false,
    }
  }
  return {
    clientSessionId: `phone:${link.deviceId}`,
    scopes: [...ADMIN_PAIRING_SCOPES],
    devicePublicKeyFingerprint: link.keyId,
    devicePublicKeyPem: '',
  }
}

export function openPhoneConnection(domain: DesktopDomain, link: PhoneLink): PhoneConnection {
  const wire = createFramedWire({ write: link.write, buffered: link.buffered })
  const client = phoneClient(link)
  const routed = domain.openMemberRoute(client)
  const rpc = createConnectionRpc<RpcContext>({
    identity: domain.identity,
    client,
    wire,
    route: link.transport,
    surface: 'phone',
    context: {
      ...domain.clientContext(),
      leases: bindControlActor(domain.leases, {
        clientSessionId: client.clientSessionId,
        holderClientId: `desktop:${domain.identity.environmentId}`,
        delegate: client.clientSessionId,
        yields: 'none',
      }),
    },
    dispatch: domain.dispatchRpc,
    control: domain.leases,
    holdsControl: lease => lease.delegate === client.clientSessionId,
    routeRpc: routed?.dispatch,
    isRevoked: () => {
      if (!client.mesh || !client.meshFingerprint) return false
      if (!domain.experimentalMeshEnabled()) return true
      const home = meshHomeById(domain.nodeHome, client.meshId)
      if (!home) return true
      const hold = domain.auth.meshSessionHold(client.meshFingerprint, home)
      return hold?.suspended === true || hold?.paused === true
    },
    close: link.close,
  })
  return {
    receive(frame) {
      let message: unknown
      try {
        message = wire.read(frame, true)
      } catch (err) {
        log.warn('[phone-endpoint] unreadable frame from %s: %s', link.deviceId, err instanceof Error ? err.message : String(err))
        link.close(1008, 'protocol_error')
        return
      }
      if (message !== undefined) void rpc(() => message)
    },
    close() {
      rpc.dispose()
      routed?.close()
      wire.close()
    },
  }
}
