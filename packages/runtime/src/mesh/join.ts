import { joinPairRoom, type OpenPairRoomSocket, type PairRoom } from '@superone/relay-client/pair-room'
import { loadOrCreateIdentity } from '../server/identity'
import { rawPublicKeyFromPem } from './sign'
import { acceptMeshJoin, applyAcceptedJoin, signMeshJoin, type MeshJoinBody } from './admission'
import { mergeMeshDocument, readMeshDocument, type MeshRosterDocument, type MeshStatus } from './store'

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
}

function parseIncomingJoinBody(raw: Record<string, unknown>): (MeshJoinBody & { signature: string }) | null {
  if (
    typeof raw.meshId !== 'string'
    || typeof raw.roomId !== 'string'
    || typeof raw.code !== 'string'
    || typeof raw.key !== 'string'
    || typeof raw.publicKey !== 'string'
    || typeof raw.name !== 'string'
    || typeof raw.kind !== 'string'
    || typeof raw.environmentId !== 'string'
    || typeof raw.signature !== 'string'
  ) {
    return null
  }
  const legacy = Array.isArray(raw.legacy) ? raw.legacy.filter((item): item is string => typeof item === 'string') : []
  return {
    meshId: raw.meshId,
    roomId: raw.roomId,
    code: raw.code,
    key: raw.key,
    publicKey: raw.publicKey,
    name: raw.name,
    kind: raw.kind,
    environmentId: raw.environmentId,
    legacy,
    signature: raw.signature,
  }
}

function roomBody(nodeHome: string, room: MeshJoinRoom, legacy: string[]): MeshJoinBody & { signature: string } {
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
    legacy,
  }
  return { ...body, signature: signMeshJoin(identity.privateKeyPem, body) }
}

export function startMeshJoin(
  nodeHome: string,
  room: MeshJoinRoom & { name?: string; kind?: string; legacy?: string[] },
): PairRoom<{ document: ReturnType<typeof readMeshDocument>; adminFingerprint: string; status: MeshStatus }> {
  const identity = loadOrCreateIdentity(nodeHome)
  const signed = roomBody(nodeHome, room, room.legacy ?? [])
  if (room.name) signed.name = room.name
  if (room.kind) signed.kind = room.kind
  signed.signature = signMeshJoin(identity.privateKeyPem, {
    meshId: signed.meshId,
    roomId: signed.roomId,
    code: signed.code,
    key: signed.key,
    publicKey: signed.publicKey,
    name: signed.name,
    kind: signed.kind,
    environmentId: signed.environmentId,
    legacy: signed.legacy,
  })
  const joined = joinPairRoom<{ document: MeshRosterDocument; adminFingerprint: string }>({
    relayUrl: room.relayUrl,
    channelId: room.channelId,
    tempKeyHex: room.tempKeyHex,
    role: 'mobile',
    openSocket: room.openSocket,
    timeoutMs: room.timeoutMs,
    onOpen: (open) => {
      const { signature, ...body } = signed
      open.send(MESH_JOIN_REQUEST, { ...body, signature })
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
    done: joined.done.then((value) => {
      const status = applyAcceptedJoin(nodeHome, value.document, value.adminFingerprint)
      return { ...value, status }
    }),
  }
}

export function startMeshAdmit(nodeHome: string, room: MeshJoinRoom): PairRoom<{ key: string }> {
  let send: PairRoom<{ key: string }>['send'] | null = null
  const admit = joinPairRoom<{ key: string }>({
    relayUrl: room.relayUrl,
    channelId: room.channelId,
    tempKeyHex: room.tempKeyHex,
    role: 'desktop',
    openSocket: room.openSocket,
    timeoutMs: room.timeoutMs,
    onFrame: (frame, settle) => {
      if (frame.type !== MESH_JOIN_REQUEST || !frame.body) return
      const reply = (type: string, body?: Record<string, unknown>) => {
        if (!send) throw new Error('pairing room is not ready')
        send(type, body)
      }
      const code = frame.body.code
      if (code !== room.code) {
        const message = typeof code === 'string' && /^\d{6}$/.test(code) ? 'confirmation code does not match' : 'confirmation code expired'
        reply(MESH_JOIN_REJECTED, { message })
        settle({ ok: false, error: new Error(message) })
        return
      }
      try {
        const parsedBody = parseIncomingJoinBody(frame.body)
        if (!parsedBody) throw new Error('malformed join request')
        const accepted = acceptMeshJoin(nodeHome, parsedBody)
        const document = readMeshDocument(nodeHome)
        if (!document) throw new Error('entry was not recorded')
        reply(MESH_JOIN_ROSTER, { document, adminFingerprint: accepted.entry.issuer })
        settle({ ok: true, value: { key: accepted.entry.key } })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'join rejected'
        reply(MESH_JOIN_REJECTED, { message })
        settle({ ok: false, error: new Error(message) })
      }
    },
  })
  send = admit.send.bind(admit)
  return admit
}
