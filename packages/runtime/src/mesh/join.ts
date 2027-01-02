import { joinPairRoom, type OpenPairRoomSocket, type PairRoom } from '@superone/relay-client/pair-room'
import { MESH_TYPES, type MeshRouteHint } from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import { rawPublicKeyFromPem } from './sign'
import { acceptMeshJoin, applyAcceptedJoin, joinBodyFields, signMeshJoin, type MeshJoinBody } from './admission'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import { mergeMeshDocument, meshStatus, readMeshDocument, type MeshRosterDocument, type MeshStatus } from './store'

export const MESH_JOIN_REQUEST = 'mesh_join'
export const MESH_JOIN_ROSTER = 'mesh_roster'
export const MESH_JOIN_REJECTED = 'mesh_join_rejected'

export interface MeshJoinRoom {
  relayUrl: string
  channelId: string
  tempKeyHex: string
  code: string
  meshId: string
  openSocket: OpenPairRoomSocket
  timeoutMs?: number
  /** Admitting side, personal mesh: whether the device that joins controls the others; absent takes what its kind starts with. */
  controller?(): boolean | undefined
}

function parseIncomingJoinBody(raw: Record<string, unknown>): (MeshJoinBody & { signature: string }) | null {
  const text = ['meshId', 'roomId', 'code', 'key', 'publicKey', 'name', 'kind', 'environmentId', 'signature'] as const
  if (text.some((field) => typeof raw[field] !== 'string')) return null
  return { ...joinBodyFields(raw as unknown as MeshJoinBody), signature: raw.signature as string }
}

function roomBody(nodeHome: string, room: MeshJoinRoom): MeshJoinBody & { signature: string } {
  const identity = loadOrCreateIdentity(nodeHome)
  const body: MeshJoinBody = {
    meshId: room.meshId,
    roomId: room.channelId,
    code: room.code,
    key: identity.publicKeyFingerprint,
    publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
    name: identity.label || 'device',
    kind: 'node',
    environmentId: identity.environmentId,
  }
  return { ...body, signature: signMeshJoin(identity.privateKeyPem, body) }
}

export interface MeshJoinOptions {
  name?: string
  kind?: string
  /** Route hints for this device's entry, e.g. the relay its room is on. */
  routes?: MeshRouteHint[]
  /**
   * Offer a fresh roster key with the request, so the owner can make this
   * device an admin later. Only for devices whose roster key store is a keychain.
   */
  offerRosterKey?: boolean
  /** Personal mesh: whether its controllers may use this device; by default they may. */
  worker?: boolean
  /** Join requests signed by members this device carries along. */
  carried?: Array<MeshJoinBody & { signature: string }>
  /** Runs with the returned roster before this device switches to it, while its current mesh still answers. */
  beforeApply?: (value: { document: MeshRosterDocument; adminFingerprint: string }) => Promise<void>
}

export function startMeshJoin(
  nodeHome: string,
  room: MeshJoinRoom & MeshJoinOptions,
): PairRoom<{ document: ReturnType<typeof readMeshDocument>; adminFingerprint: string; status: MeshStatus }> {
  const identity = loadOrCreateIdentity(nodeHome)
  const offered = room.offerRosterKey ? generateEd25519KeyPair() : null
  const body = joinBodyFields({
    ...roomBody(nodeHome, room),
    ...(offered ? { rosterKey: Buffer.from(offered.publicKeyRaw).toString('hex') } : {}),
    ...(room.name ? { name: room.name } : {}),
    ...(room.kind ? { kind: room.kind } : {}),
    ...(room.routes?.length ? { routes: room.routes } : {}),
  })
  const signed = { ...body, signature: signMeshJoin(identity.privateKeyPem, body) }
  const joined = joinPairRoom<{ document: MeshRosterDocument; adminFingerprint: string }>({
    relayUrl: room.relayUrl,
    channelId: room.channelId,
    tempKeyHex: room.tempKeyHex,
    role: 'mobile',
    openSocket: room.openSocket,
    timeoutMs: room.timeoutMs,
    onOpen: (open) => {
      const { signature, ...body } = signed
      open.send(MESH_JOIN_REQUEST, { ...body, signature, meshTypes: MESH_TYPES, ...(room.carried?.length ? { carried: room.carried } : {}) })
    },
    onFrame: (frame, settle) => {
      if (frame.type === MESH_JOIN_REJECTED) {
        const reason = typeof frame.body?.message === 'string' ? frame.body.message : 'join rejected'
        settle({ ok: false, error: new Error(reason) })
        return
      }
      if (frame.type !== MESH_JOIN_ROSTER || !frame.body) return
      const document = frame.body.document as MeshRosterDocument | undefined
      const adminFingerprint = frame.body.adminFingerprint
      if (!document || typeof document !== 'object' || typeof adminFingerprint !== 'string') {
        settle({ ok: false, error: new Error('roster was not returned') })
        return
      }
      const merged = mergeMeshDocument(document)
      if (!merged || !merged.members.some((member) => member.key === identity.publicKeyFingerprint)) {
        settle({ ok: false, error: new Error('returned roster does not include a valid signed entry for this device') })
        return
      }
      settle({
        ok: true,
        value: { document, adminFingerprint },
      })
    },
  })
  return {
    send: joined.send.bind(joined),
    cancel: joined.cancel.bind(joined),
    done: joined.done.then(async (value) => {
      await room.beforeApply?.(value)
      const status = applyAcceptedJoin(nodeHome, value.document, value.adminFingerprint, {
        ...(offered ? { rosterPem: offered.privateKeyPem } : {}),
        ...(room.worker === undefined ? {} : { worker: room.worker }),
      })
      return { ...value, status }
    }),
  }
}

/** Admit the members a joining device carries: each request must name this room and code. */
function admitCarried(nodeHome: string, room: MeshJoinRoom, raw: unknown): { admitted: string[]; rejected: Array<{ key: string; message: string }> } {
  const admitted: string[] = []
  const rejected: Array<{ key: string; message: string }> = []
  for (const item of Array.isArray(raw) ? raw : []) {
    const parsed = item && typeof item === 'object' ? parseIncomingJoinBody(item as Record<string, unknown>) : null
    const key = parsed?.key?.toLowerCase() ?? ''
    try {
      if (!parsed) throw new Error('malformed join request')
      if (parsed.roomId !== room.channelId || parsed.meshId !== room.meshId || parsed.code !== room.code) {
        throw new Error('carried request names another room')
      }
      admitted.push(acceptMeshJoin(nodeHome, parsed).entry.key)
    } catch (error) {
      rejected.push({ key, message: error instanceof Error ? error.message : 'join rejected' })
    }
  }
  return { admitted, rejected }
}

export function admitMeshJoinFrame(
  nodeHome: string,
  room: Pick<MeshJoinRoom, 'channelId' | 'meshId' | 'code' | 'controller'>,
  frame: { type: string; body?: Record<string, unknown> },
  reply: (type: string, body?: Record<string, unknown>) => void,
): { ok: true; value: { key: string; carried: string[] } } | { ok: false; error: Error } | null {
  if (frame.type !== MESH_JOIN_REQUEST || !frame.body) return null
  const code = frame.body.code
  if (code !== room.code) {
    const message = typeof code === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(code) ? 'confirmation code does not match' : 'confirmation code expired'
    reply(MESH_JOIN_REJECTED, { message })
    return { ok: false, error: new Error(message) }
  }
  try {
    const parsedBody = parseIncomingJoinBody(frame.body)
    if (!parsedBody) throw new Error('malformed join request')
    const personal = meshStatus(nodeHome).type === 'personal'
    if (personal && !(Array.isArray(frame.body.meshTypes) && frame.body.meshTypes.includes('personal'))) {
      throw new Error('update SuperOne on the device that joins, then try again')
    }
    const accepted = acceptMeshJoin(nodeHome, parsedBody, room.controller?.())
    const carried = admitCarried(nodeHome, { ...room, relayUrl: '', tempKeyHex: '', openSocket: undefined as never }, frame.body.carried)
    const document = readMeshDocument(nodeHome)
    if (!document) throw new Error('entry was not recorded')
    reply(MESH_JOIN_ROSTER, { document, adminFingerprint: accepted.entry.issuer, carriedRejected: carried.rejected })
    return { ok: true, value: { key: accepted.entry.key, carried: carried.admitted } }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'join rejected'
    reply(MESH_JOIN_REJECTED, { message })
    return { ok: false, error: new Error(message) }
  }
}

export function startMeshAdmit(nodeHome: string, room: MeshJoinRoom): PairRoom<{ key: string; carried: string[] }> {
  let send: PairRoom<{ key: string; carried: string[] }>['send'] | null = null
  const admit = joinPairRoom<{ key: string; carried: string[] }>({
    relayUrl: room.relayUrl,
    channelId: room.channelId,
    tempKeyHex: room.tempKeyHex,
    role: 'desktop',
    openSocket: room.openSocket,
    timeoutMs: room.timeoutMs,
    onFrame: (frame, settle) => {
      const outcome = admitMeshJoinFrame(nodeHome, room, frame, (type, body) => {
        if (!send) throw new Error('pairing room is not ready')
        send(type, body)
      })
      if (outcome) settle(outcome)
    },
  })
  send = admit.send.bind(admit)
  return admit
}
