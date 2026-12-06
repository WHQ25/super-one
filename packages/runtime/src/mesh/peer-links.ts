import { CAPABILITY_IDS, capabilitiesInEverything } from '@superone/shared/environment'
import { hexToBytes, meshSigningBytes } from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { effectiveCapabilityGrants } from './local-limits'
import { nodeMeshVerifier, signMeshRecord } from './sign'
import { meshStatus } from './store'

/**
 * How a session host learns what another mesh member offers it.
 *
 * Grants are provider-local (`capability_grants` on host H keyed by member M
 * is what H grants M), so H cannot read what M grants H from its own table.
 * A member connected over a paired channel proves which roster member it is
 * (`mesh.bind`) and then reports what it offers and what it grants this host
 * (`mesh.offers`); the dialing side reads the same from the server's
 * descriptor row. The latest report per member lives here, in memory: every
 * reconnect binds and reports again.
 */

export const MESH_BIND_TTL_MS = 5 * 60_000

export interface MeshBindProof {
  typ: 'bind'
  /** Roster key of the member that signs. */
  member: string
  /** Roster key of the host the proof is for. */
  host: string
  /** Client session the proof binds on that host. */
  client: string
  issuedAt: number
  sig: string
}

export interface MeshPeerReport {
  /** Capabilities the member offers, after its own switches. */
  offered: string[]
  /** Capabilities the member grants the host it reports to. */
  granted: string[]
}

interface PeerLinks {
  memberByClient: Map<string, string>
  clientByMember: Map<string, string>
  reports: Map<string, MeshPeerReport>
}

const linksByHome = new Map<string, PeerLinks>()

function links(nodeHome: string): PeerLinks {
  let found = linksByHome.get(nodeHome)
  if (!found) {
    found = { memberByClient: new Map(), clientByMember: new Map(), reports: new Map() }
    linksByHome.set(nodeHome, found)
  }
  return found
}

const lower = (value: string) => value.toLowerCase()

const KNOWN_CAPABILITIES: ReadonlySet<string> = new Set(CAPABILITY_IDS)

/** Known capability ids from a peer's report, deduplicated; anything else is dropped. */
function capabilityList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && KNOWN_CAPABILITIES.has(item)))]
}

export function signMeshBind(privateKeyPem: string, input: { member: string; host: string; client: string; issuedAt?: number }): MeshBindProof {
  return signMeshRecord(privateKeyPem, {
    typ: 'bind' as const,
    member: lower(input.member),
    host: lower(input.host),
    client: input.client,
    issuedAt: input.issuedAt ?? Date.now(),
  })
}

/**
 * Check a bind proof on the host it names: fresh, for this client session,
 * signed by the identity key of a member of this host's mesh other than the
 * host itself. Returns that member's key.
 */
export function verifyMeshBind(nodeHome: string, raw: unknown, clientSessionId: string, now = Date.now()): string {
  const proof = raw as Partial<MeshBindProof> | null
  if (!proof || proof.typ !== 'bind' || typeof proof.member !== 'string' || typeof proof.host !== 'string') {
    throw new Error('malformed bind proof')
  }
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  if (lower(proof.host) !== self) throw new Error('bind proof names another host')
  if (proof.client !== clientSessionId) throw new Error('bind proof names another client session')
  if (typeof proof.issuedAt !== 'number' || !Number.isFinite(proof.issuedAt) || Math.abs(now - proof.issuedAt) > MESH_BIND_TTL_MS) {
    throw new Error('bind proof expired')
  }
  const key = lower(proof.member)
  if (key === self) throw new Error('bind proof names this host')
  const member = meshStatus(nodeHome).members?.find((row) => row.key === key)
  if (!member) throw new Error('bind proof names no member of this mesh')
  const publicKey = hexToBytes(member.publicKey)
  const sig = Buffer.from(String(proof.sig ?? ''), 'base64url')
  if (!publicKey || !nodeMeshVerifier().verify(publicKey, meshSigningBytes(proof), sig)) {
    throw new Error('bind proof signature failed')
  }
  return key
}

export function bindMeshClient(nodeHome: string, clientSessionId: string, memberKey: string): void {
  const state = links(nodeHome)
  const key = lower(memberKey)
  const previous = state.clientByMember.get(key)
  if (previous && previous !== clientSessionId) state.memberByClient.delete(previous)
  state.memberByClient.set(clientSessionId, key)
  state.clientByMember.set(key, clientSessionId)
}

/** The client session a member last bound on this host. */
export function boundMeshClient(nodeHome: string, memberKey: string): string | null {
  return links(nodeHome).clientByMember.get(lower(memberKey)) ?? null
}

export function recordMeshPeerReport(nodeHome: string, memberKey: string, raw: unknown): MeshPeerReport {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { offered?: unknown; granted?: unknown }
  const report = { offered: capabilityList(body.offered), granted: capabilityList(body.granted) }
  links(nodeHome).reports.set(lower(memberKey), report)
  return report
}

export function meshPeerReport(nodeHome: string, memberKey: string): MeshPeerReport | null {
  return links(nodeHome).reports.get(lower(memberKey)) ?? null
}

/** What this host grants a member, expanded, for that member's report. */
export function grantedToMember(nodeHome: string, memberKey: string): string[] {
  const everything = capabilitiesInEverything()
  const caps = effectiveCapabilityGrants(nodeHome, memberKey).flatMap((grant) =>
    grant.capability === '*' ? everything : [grant.capability])
  return [...new Set(caps)]
}

export interface MeshTargetMemberView {
  id: string
  key: string
  offers: string[]
  grantsCaller: string[]
}

/**
 * Every other member as the session host sees it: what it offers and what it
 * grants this host, from its latest report. A member that has not reported
 * offers nothing.
 */
export function meshTargetMembers(nodeHome: string, selfKey: string): MeshTargetMemberView[] {
  const status = meshStatus(nodeHome)
  if (!status.inMesh || !status.members) return []
  return status.members
    .filter((member) => member.key !== lower(selfKey))
    .map((member) => {
      const report = meshPeerReport(nodeHome, member.key)
      const offers = report?.offered ?? []
      return {
        id: member.environmentId,
        key: member.key,
        offers,
        grantsCaller: (report?.granted ?? []).filter((capability) => offers.includes(capability)),
      }
    })
}

/** Test seam: forget every bind and report. */
export function resetMeshPeerLinksForTests(): void {
  linksByHome.clear()
}
