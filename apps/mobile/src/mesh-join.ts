import {
  ed25519Key,
  joinOrderedPairRoom,
  joinPairRoom,
  orderedPairJoinCandidates,
  parsePairQrEndpoints,
  readPairQr,
  sha256Hex,
  type HostPortEndpoint,
  type Kv,
  type OpenPairRoomSocket,
} from '@superone/relay-client'
import { bytesToBase64Url, bytesToHex, hexToBytes, meshSigningBytes } from '@superone/shared/mesh'
import { MESH_TYPES, mergeRoster } from '@superone/shared/mesh/roster'
import { mobileMeshVerifier, persistPhoneMeshJoin, readStoredPhoneMeshKeyPair, readStoredPhoneRosterKeyPair } from './mesh-channel'

export interface PhoneMeshJoinQr {
  channelId: string
  tempKeyHex: string
  relayUrl: string
  meshId: string
  to: string
  serverPublicKey: Uint8Array
  code: string
  lans: HostPortEndpoint[]
  tailscale: HostPortEndpoint[]
}

export function parsePhoneMeshJoinQr(raw: string): PhoneMeshJoinQr {
  const { params, channelId, tempKeyHex, relayUrl } = readPairQr(raw.trim(), 'mesh')
  const meshId = params.get('mesh') ?? ''
  const to = params.get('to') ?? ''
  const server = params.get('server') ?? ''
  const code = params.get('code') ?? ''
  if (!meshId || !to) throw new Error('QR is missing the mesh')
  const serverPublicKey = /^[0-9a-f]{64}$/i.test(server) ? hexToBytes(server) : null
  if (!serverPublicKey || serverPublicKey.length !== 32) throw new Error('QR server key is invalid')
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(code)) throw new Error('confirmation code is invalid')
  const { lans, tailscale } = parsePairQrEndpoints(params)
  return { channelId, tempKeyHex, relayUrl, meshId, to, serverPublicKey, code, lans, tailscale }
}

/** A desktop of the joined mesh, which this phone can dial by its relay room. */
export interface PhoneMeshDesktop {
  key: string
  name: string
  publicKey: string
}

function signedRosterRecords(
  document: unknown,
  meshId: string,
  publicKey: string,
): { records: unknown[]; ownerRosterPublicKey?: string; meshName?: string; ownerName?: string; desktops?: PhoneMeshDesktop[] } | null {
  if (!document || typeof document !== 'object') return null
  const doc = document as { meshId?: unknown; ownerRosterPublicKey?: unknown; records?: unknown }
  if (doc.meshId !== meshId || !Array.isArray(doc.records)) return null
  if (typeof doc.ownerRosterPublicKey === 'string' && doc.ownerRosterPublicKey.length > 0) {
    const ownerBytes = /^[0-9a-f]{64}$/i.test(doc.ownerRosterPublicKey) ? hexToBytes(doc.ownerRosterPublicKey) : null
    if (!ownerBytes || ownerBytes.length !== 32) return null
    const merged = mergeRoster(doc.records, {
      meshId,
      ownerRosterPublicKey: ownerBytes,
      verifier: mobileMeshVerifier(),
    })
    if (!merged || !merged.members.some((member) => member.publicKey.toLowerCase() === publicKey.toLowerCase())) {
      return null
    }
    const desktops = merged.members
      .filter((member) => member.kind === 'desktop')
      .map((member) => ({ key: member.key, name: member.name, publicKey: member.publicKey }))
    const ownerName = merged.members.find((member) => member.owner)?.name
    return {
      records: doc.records,
      ownerRosterPublicKey: doc.ownerRosterPublicKey.toLowerCase(),
      ...(merged.name ? { meshName: merged.name } : {}),
      ...(ownerName ? { ownerName } : {}),
      desktops,
    }
  }
  const signed = doc.records.some((record) => {
    if (!record || typeof record !== 'object') return false
    const entry = record as { typ?: unknown; sig?: unknown; meshId?: unknown; publicKey?: unknown }
    return entry.typ === 'entry'
      && entry.meshId === meshId
      && entry.publicKey === publicKey
      && typeof entry.sig === 'string'
      && entry.sig.length > 0
  })
  return signed ? { records: doc.records } : null
}

export async function startPhoneMeshJoin(opts: {
  qr: PhoneMeshJoinQr
  openSocket: OpenPairRoomSocket
  name?: string
  environmentId?: string
  kv?: Kv
  timeoutMs?: number
  checkLan?: (host: string, port: number) => Promise<boolean>
}): Promise<{ code: string; done: Promise<{ desktops: PhoneMeshDesktop[]; lanHostPort?: string }> }> {
  const existing = await readStoredPhoneMeshKeyPair(opts.qr.meshId, opts.kv)
  const member = existing ?? ed25519Key().keygen()
  // Offered so the owner can make this phone an admin; kept in the secure store.
  const rosterKeyPair = (await readStoredPhoneRosterKeyPair(opts.qr.meshId, opts.kv)) ?? ed25519Key().keygen()
  const publicKey = bytesToHex(member.publicKey)
  const key = sha256Hex(member.publicKey)
  const body = {
    meshId: opts.qr.meshId,
    roomId: opts.qr.channelId,
    code: opts.qr.code,
    key,
    publicKey,
    name: opts.name || 'phone',
    kind: 'phone',
    environmentId: opts.environmentId || `phone-${key.slice(0, 12)}`,
    rosterKey: bytesToHex(rosterKeyPair.publicKey),
  }
  const signature = bytesToBase64Url(ed25519Key().sign(meshSigningBytes({ typ: 'join', ...body }), member.secretKey))
  const dialRoom = (baseUrl: string, lanHostPort?: string) => joinPairRoom<{ desktops: PhoneMeshDesktop[]; lanHostPort?: string }>({
    relayUrl: baseUrl,
    channelId: opts.qr.channelId,
    tempKeyHex: opts.qr.tempKeyHex,
    role: 'mobile',
    openSocket: opts.openSocket,
    timeoutMs: opts.timeoutMs,
    onOpen: (open) => { open.send('mesh_join', { ...body, signature, meshTypes: MESH_TYPES }) },
    onFrame: (frame, settle) => {
      if (frame.type === 'mesh_join_rejected') {
        const reason = typeof frame.body?.message === 'string' ? frame.body.message : 'join rejected'
        settle({ ok: false, error: new Error(reason) })
        return
      }
      if (frame.type !== 'mesh_roster' || !frame.body) return
      const verified = signedRosterRecords(frame.body.document, opts.qr.meshId, publicKey)
      if (!verified) {
        settle({ ok: false, error: new Error('roster was not signed') })
        return
      }
      const rosterHead = typeof frame.body.rosterHead === 'string' ? frame.body.rosterHead : undefined
      void persistPhoneMeshJoin({
        meshId: opts.qr.meshId,
        to: opts.qr.to,
        serverPublicKey: opts.qr.serverPublicKey,
        ...(verified.ownerRosterPublicKey ? { ownerRosterPublicKey: verified.ownerRosterPublicKey } : {}),
        ...(verified.meshName ? { meshName: verified.meshName } : {}),
        ...(verified.ownerName ? { ownerName: verified.ownerName } : {}),
        clientPrivateKey: member.secretKey,
        publicKey: member.publicKey,
        chain: verified.records,
        rosterKeyPair,
        ...(rosterHead ? { rosterHead } : {}),
      }, opts.kv).then(
        () => settle({
          ok: true,
          value: {
            desktops: (verified.desktops ?? []).filter((desktop) => desktop.publicKey !== publicKey),
            ...(lanHostPort ? { lanHostPort } : {}),
          },
        }),
        (error) => settle({ ok: false, error }),
      )
    },
  })
  const candidates = await orderedPairJoinCandidates(
    { lans: opts.qr.lans ?? [], tailscale: opts.qr.tailscale ?? [], relayUrl: opts.qr.relayUrl },
    opts.checkLan,
  )
  const done = joinOrderedPairRoom(candidates, (candidate) => dialRoom(candidate.url, candidate.lanHostPort).done)
    .then(({ result }) => result)
  return { code: opts.qr.code, done }
}
