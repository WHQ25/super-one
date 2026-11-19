import { generatePairCode, newPairRoomKeys, readPairQr, type PairRoom } from '@superone/relay-client'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { convertLegacyPairing } from '@superone/runtime/mesh/admission'
import { resolveMeshDbPath } from '@superone/runtime/mesh/db-path'
import { startMeshAdmit, startMeshJoin } from '@superone/runtime/mesh/join'
import { rawPublicKeyFromPem } from '@superone/runtime/mesh/sign'
import { meshStatus } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type {
  MeshAdmitEvent,
  MeshAdmitSession,
  MeshJoinInput,
} from '@superone/shared/mesh/devices-view'
import { openPairRoomSocket } from '../remote/pair-room-socket'

interface ActiveAdmit {
  room: PairRoom<{ key: string }>
  cancelled: boolean
}

let activeAdmit: ActiveAdmit | null = null

export function buildMeshInviteUrl(input: {
  relayUrl: string
  channelId: string
  tempKeyHex: string
  meshId: string
  to: string
  serverPublicKeyHex: string
  code: string
}): string {
  const params = new URLSearchParams({
    channel: input.channelId,
    key: input.tempKeyHex,
    relay: input.relayUrl,
    mesh: input.meshId,
    to: input.to,
    server: input.serverPublicKeyHex,
    code: input.code,
  })
  return `superone://mesh?${params.toString()}`
}

export function buildCliMeshJoinCommand(input: {
  relayUrl: string
  channelId: string
  tempKeyHex: string
  meshId: string
  code: string
}): string {
  return `superone mesh join --relay ${input.relayUrl} --room ${input.channelId} --temp-key ${input.tempKeyHex} --mesh-id ${input.meshId} --code ${input.code}`
}

export function parseMeshJoinInput(input: MeshJoinInput): {
  relayUrl: string
  channelId: string
  tempKeyHex: string
  meshId: string
  code: string
} {
  if (input.inviteUrl?.trim()) {
    const { params, channelId, tempKeyHex, relayUrl } = readPairQr(input.inviteUrl.trim(), 'mesh')
    const meshId = params.get('mesh') ?? ''
    const code = (input.code?.trim() || params.get('code') || '').trim()
    if (!meshId) throw new Error('Invite link is missing the mesh id')
    if (!/^\d{6}$/.test(code)) throw new Error('Confirmation code must be six digits')
    return { relayUrl, channelId, tempKeyHex, meshId, code }
  }
  const relayUrl = input.relayUrl?.trim() ?? ''
  const channelId = input.channelId?.trim() ?? ''
  const tempKeyHex = input.tempKeyHex?.trim() ?? ''
  const meshId = input.meshId?.trim() ?? ''
  const code = input.code?.trim() ?? ''
  if (!relayUrl || !channelId || !tempKeyHex || !meshId) {
    throw new Error('Invite link or room details are required')
  }
  if (!/^\d{6}$/.test(code)) throw new Error('Confirmation code must be six digits')
  return { relayUrl, channelId, tempKeyHex, meshId, code }
}

export function cancelActiveMeshAdmit(): void {
  if (!activeAdmit) return
  activeAdmit.cancelled = true
  activeAdmit.room.cancel()
  activeAdmit = null
}

export function openDesktopMeshAdmitRoom(opts: {
  nodeHome: string
  relayUrl: string
  onEvent: (event: MeshAdmitEvent) => void
  onAdmitted?: (key: string) => void
}): MeshAdmitSession {
  cancelActiveMeshAdmit()
  const status = meshStatus(opts.nodeHome)
  if (!status.inMesh || !status.meshId) throw new Error('Not in a mesh')
  const identity = loadOrCreateIdentity(opts.nodeHome)
  const self = status.members?.find((member) => member.key === identity.publicKeyFingerprint)
  if (!self?.owner && !self?.admin) throw new Error('This device cannot admit new members')
  const keys = newPairRoomKeys()
  const code = generatePairCode()
  const serverPublicKeyHex = Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex')
  const room = startMeshAdmit(opts.nodeHome, {
    relayUrl: opts.relayUrl,
    channelId: keys.channelId,
    tempKeyHex: keys.tempKeyHex,
    code,
    meshId: status.meshId,
    openSocket: openPairRoomSocket,
  })
  const current: ActiveAdmit = { room, cancelled: false }
  activeAdmit = current
  room.done.then(
    ({ key }) => {
      if (activeAdmit === current) activeAdmit = null
      if (current.cancelled) return
      opts.onAdmitted?.(key)
      opts.onEvent({ type: 'admitted', key })
    },
    (error: unknown) => {
      if (activeAdmit === current) activeAdmit = null
      if (current.cancelled) return
      const message = error instanceof Error ? error.message : String(error)
      const reason = /timeout|expired/i.test(message)
        ? 'expired'
        : /reject|match/i.test(message)
          ? 'rejected'
          : 'error'
      opts.onEvent({ type: 'failed', reason, message })
    },
  )
  return {
    qrUrl: buildMeshInviteUrl({
      relayUrl: opts.relayUrl,
      channelId: keys.channelId,
      tempKeyHex: keys.tempKeyHex,
      meshId: status.meshId,
      to: identity.publicKeyFingerprint,
      serverPublicKeyHex,
      code,
    }),
    code,
    cliCommand: buildCliMeshJoinCommand({
      relayUrl: opts.relayUrl,
      channelId: keys.channelId,
      tempKeyHex: keys.tempKeyHex,
      meshId: status.meshId,
      code,
    }),
    channelId: keys.channelId,
    relayUrl: opts.relayUrl,
  }
}

export async function runDesktopMeshJoin(opts: {
  nodeHome: string
  localName: string
  input: MeshJoinInput
}): Promise<void> {
  const parsed = parseMeshJoinInput(opts.input)
  const room = startMeshJoin(opts.nodeHome, {
    ...parsed,
    name: opts.localName,
    kind: 'desktop',
    openSocket: openPairRoomSocket,
  })
  await room.done
}

export function convertLegacyControllerById(nodeHome: string, clientSessionId: string, fallbackName: string): boolean {
  const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
  let row: {
    client_session_id: string
    device_public_key_pem: string
    device_public_key_fingerprint: string
    label: string | null
    revoked_at: number | null
  } | undefined
  try {
    row = db.prepare(
      `SELECT client_session_id, device_public_key_pem, device_public_key_fingerprint, label, revoked_at
       FROM client_sessions WHERE client_session_id = ?`,
    ).get(clientSessionId) as typeof row
  } finally {
    db.close()
  }
  if (!row || row.revoked_at != null) return false
  const publicKeyHex = Buffer.from(rawPublicKeyFromPem(row.device_public_key_pem)).toString('hex')
  const key = row.device_public_key_fingerprint.toLowerCase()
  const result = convertLegacyPairing(nodeHome, {
    key,
    publicKey: publicKeyHex,
    environmentId: `desktop-${key.slice(0, 12)}`,
    name: row.label?.trim() || fallbackName || key.slice(0, 8),
    kind: 'desktop',
    legacy: [row.device_public_key_fingerprint],
    clientSessionId: row.client_session_id,
  })
  return result.committed
}
