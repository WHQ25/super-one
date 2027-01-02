import { createPublicKey, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ed25519Key, memoryKv } from '@superone/relay-client'
import { meshSigningBytes } from '@superone/shared/mesh'
import { PHONE_MESH_CHANNEL_KEY } from './mesh-channel'
import { movableDesktops, parseDesktopInviteQr, readPhoneMeshKeys, signDesktopJoinInstruction, type RosterMemberView } from './mesh-move'

const MESH = 'aa'.repeat(32)
const OTHER_MESH = 'bb'.repeat(32)
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const invite = (code = '') =>
  `superone://mesh?channel=room-1&key=${'ab'.repeat(32)}&relay=${encodeURIComponent('wss://relay.example')}&mesh=${OTHER_MESH}&to=${OTHER_MESH}&server=${'cd'.repeat(32)}${code ? `&code=${code}` : ''}`

async function phoneKeys() {
  const kv = memoryKv()
  const roster = ed25519Key().keygen()
  await kv.set(PHONE_MESH_CHANNEL_KEY, JSON.stringify({
    v: 2, meshId: MESH, publicKey: 'ee'.repeat(32), rosterPrivateKey: hex(roster.secretKey), rosterPublicKey: hex(roster.publicKey),
  }))
  return { keys: (await readPhoneMeshKeys(kv, MESH))!, rosterPublic: hex(roster.publicKey) }
}

describe('admin phone joins a desktop to another mesh', () => {
  it('reads the Add Desktop QR only without a code', () => {
    expect(parseDesktopInviteQr(invite())).toMatchObject({ channelId: 'room-1', meshId: OTHER_MESH, relayUrl: 'wss://relay.example' })
    expect(parseDesktopInviteQr(invite('123456'))).toBeNull()
  })

  it('offers the desktops of its mesh only while the live roster makes it an admin with its roster key', async () => {
    const { keys, rosterPublic } = await phoneKeys()
    const phone: RosterMemberView = { key: 'p'.repeat(64), name: 'Phone', kind: 'phone', environmentId: 'env-p', publicKey: 'ee'.repeat(32), admin: true, rosterKey: rosterPublic }
    const desk: RosterMemberView = { key: 'd'.repeat(64), name: 'Desk', kind: 'desktop', environmentId: 'env-d', publicKey: 'dd'.repeat(32) }
    const node: RosterMemberView = { key: 'n'.repeat(64), name: 'Node', kind: 'node', environmentId: 'env-n', publicKey: '11'.repeat(32) }
    expect(movableDesktops({ meshId: MESH, members: [phone, desk, node] }, keys)).toMatchObject({ ok: true, desktops: [desk] })
    expect(movableDesktops({ meshId: MESH, members: [{ ...phone, admin: false }, desk] }, keys)).toEqual({ ok: false, reason: 'not_admin' })
    expect(movableDesktops({ meshId: OTHER_MESH, members: [phone, desk] }, keys)).toEqual({ ok: false, reason: 'other_mesh' })

    const instruction = signDesktopJoinInstruction({ keys, self: phone, desktop: desk, qr: parseDesktopInviteQr(invite())!, code: '654321', now: 1 })
    expect(instruction).toMatchObject({ typ: 'move', action: 'join', trustMeshId: MESH, member: desk.key, join: { meshId: OTHER_MESH, code: '654321' } })
    const { sig, ...signed } = instruction as { sig: string }
    const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(rosterPublic, 'hex')])
    expect(verify(null, Buffer.from(meshSigningBytes(signed)), createPublicKey({ key: der, format: 'der', type: 'spki' }), Buffer.from(sig, 'base64url'))).toBe(true)
    expect(() => signDesktopJoinInstruction({ keys, self: phone, desktop: desk, qr: parseDesktopInviteQr(invite())!, code: '12' })).toThrow('six digits')
  })
})
