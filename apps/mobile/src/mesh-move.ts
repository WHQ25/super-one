import { ed25519Key, readPairQr, type Kv } from '@superone/relay-client'
import { bytesToBase64Url, hexToBytes, meshSigningBytes } from '@superone/shared/mesh'
import { PHONE_MESH_CHANNEL_KEY } from './mesh-channel'

/**
 * An admin phone has a desktop of its mesh join another mesh on its behalf.
 * Contract: docs/proposals/device-mesh.md §5.2.
 */

/** The Add Desktop link as a QR: the room of the mesh to join, without the code. */
export interface DesktopInviteQr {
  channelId: string
  tempKeyHex: string
  relayUrl: string
  meshId: string
}

/** A mesh QR without a code; null for one that carries a code (the phone joins itself then). */
export function parseDesktopInviteQr(raw: string): DesktopInviteQr | null {
  const { params, channelId, tempKeyHex, relayUrl } = readPairQr(raw.trim(), 'mesh')
  if (params.get('code')) return null
  const meshId = params.get('mesh') ?? ''
  if (!/^[0-9a-f]{64}$/i.test(meshId)) throw new Error('QR is missing the mesh')
  return { channelId, tempKeyHex, relayUrl, meshId }
}

/** A member as `mesh.roster` returns it. */
export interface RosterMemberView {
  key: string
  name: string
  kind: string
  environmentId: string
  publicKey: string
  admin?: boolean
  owner?: boolean
  rosterKey?: string
}

/** This phone's keys in its mesh, from the secure store. */
export interface PhoneMeshKeys {
  meshId: string
  publicKey: string
  rosterSecretKey: Uint8Array
  rosterPublicKey: string
}

export async function readPhoneMeshKeys(kv: Kv): Promise<PhoneMeshKeys | null> {
  try {
    const parsed = JSON.parse((await kv.get(PHONE_MESH_CHANNEL_KEY)) ?? '') as Record<string, unknown>
    if (typeof parsed.meshId !== 'string' || typeof parsed.publicKey !== 'string') return null
    if (typeof parsed.rosterPrivateKey !== 'string' || typeof parsed.rosterPublicKey !== 'string') return null
    const rosterSecretKey = hexToBytes(parsed.rosterPrivateKey)
    if (rosterSecretKey?.length !== 32) return null
    return {
      meshId: parsed.meshId,
      publicKey: parsed.publicKey.toLowerCase(),
      rosterSecretKey,
      rosterPublicKey: parsed.rosterPublicKey.toLowerCase(),
    }
  } catch {
    return null
  }
}

/**
 * The desktops this phone may move: it must be an owner or admin in the live
 * roster with the roster key it holds. Each desktop checks this again.
 */
export function movableDesktops(
  roster: { meshId?: string; members?: RosterMemberView[] },
  keys: PhoneMeshKeys,
): { ok: true; self: RosterMemberView; desktops: RosterMemberView[] } | { ok: false; reason: 'other_mesh' | 'not_admin' } {
  if (roster.meshId !== keys.meshId) return { ok: false, reason: 'other_mesh' }
  const members = roster.members ?? []
  const self = members.find((member) => member.publicKey.toLowerCase() === keys.publicKey)
  if (!self || !(self.admin || self.owner) || self.rosterKey?.toLowerCase() !== keys.rosterPublicKey) {
    return { ok: false, reason: 'not_admin' }
  }
  return { ok: true, self, desktops: members.filter((member) => member.kind === 'desktop' && member.key !== self.key) }
}

/** Sign the instruction the desktop verifies against its own roster before it joins. */
export function signDesktopJoinInstruction(input: {
  keys: PhoneMeshKeys
  self: RosterMemberView
  desktop: RosterMemberView
  qr: DesktopInviteQr
  code: string
  now?: number
}): Record<string, unknown> {
  if (!/^\d{6}$/.test(input.code)) throw new Error('confirmation code must be six digits')
  const instruction = {
    typ: 'move' as const,
    action: 'join' as const,
    trustMeshId: input.keys.meshId,
    issuer: input.self.key,
    member: input.desktop.key,
    issuedAt: input.now ?? Date.now(),
    join: {
      meshId: input.qr.meshId,
      roomId: input.qr.channelId,
      code: input.code,
      relayUrl: input.qr.relayUrl,
      tempKeyHex: input.qr.tempKeyHex,
    },
  }
  const sig = bytesToBase64Url(ed25519Key().sign(meshSigningBytes(instruction), input.keys.rosterSecretKey))
  return { ...instruction, sig }
}
