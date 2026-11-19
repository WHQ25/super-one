import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateEd25519KeyPair } from '@superone/runtime/crypto/crypto-util'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { createMesh, meshStatus } from '@superone/runtime/mesh/store'
import {
  buildCliMeshJoinCommand,
  buildMeshInviteUrl,
  convertLegacyControllerById,
  parseMeshJoinInput,
} from './desktop-mesh-admit'
import { readMeshDisabledCapabilities, writeMeshDisabledCapabilities } from './mesh-preferences'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-mesh-admit-'))
  dirs.push(dir)
  return dir
}

describe('desktop-mesh-admit and mesh-preferences', () => {
  it('builds and parses mesh invite URLs and CLI join commands', () => {
    const invite = buildMeshInviteUrl({
      relayUrl: 'wss://relay.superone.dev',
      channelId: 'room-1',
      tempKeyHex: 'ab'.repeat(32),
      meshId: '11'.repeat(32),
      to: '11'.repeat(32),
      serverPublicKeyHex: '22'.repeat(32),
      code: '482910',
    })
    const parsed = parseMeshJoinInput({ inviteUrl: invite })
    expect(parsed).toEqual({
      relayUrl: 'wss://relay.superone.dev',
      channelId: 'room-1',
      tempKeyHex: 'ab'.repeat(32),
      meshId: '11'.repeat(32),
      code: '482910',
    })
    const cli = buildCliMeshJoinCommand(parsed)
    expect(cli).toContain('superone mesh join --relay wss://relay.superone.dev')
    expect(cli).toContain('--room room-1')
    expect(cli).toContain('--code 482910')
  })

  it('persists valid disabled capabilities in mesh-preferences.json', () => {
    const home = tempHome()
    expect(readMeshDisabledCapabilities(home)).toEqual([])
    const saved = writeMeshDisabledCapabilities(home, ['computer', 'browser', 'invalid.cap', 'browser'])
    expect(saved).toEqual(['computer', 'browser'])
    expect(readMeshDisabledCapabilities(home)).toEqual(['computer', 'browser'])
  })

  it('atomically converts a legacy desktop controller into a mesh member', () => {
    const home = tempHome()
    createMesh(home, { name: 'Host Mac', kind: 'desktop' })
    const controllerKey = generateEd25519KeyPair()
    const db = openNodeDatabase(join(home, 'state.sqlite'))
    db.prepare(
      `INSERT INTO client_sessions
       (client_session_id, device_public_key_pem, device_public_key_fingerprint, label, scopes_json, refresh_family_id, refresh_hash, refresh_expires_at, created_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, '[]', 'fam-1', 'hash-1', 9999999999999, 1, 1, NULL)`,
    ).run('ctrl-session-1', controllerKey.publicKeyPem, controllerKey.fingerprint, 'Work MacBook')
    db.close()

    const ok = convertLegacyControllerById(home, 'ctrl-session-1', 'Fallback')
    expect(ok).toBe(true)

    const status = meshStatus(home)
    expect(status.members?.some((m) => m.key === controllerKey.fingerprint && m.name === 'Work MacBook')).toBe(true)

    const verifyDb = openNodeDatabase(join(home, 'state.sqlite'))
    const legacy = verifyDb.prepare(`SELECT revoked_at FROM client_sessions WHERE client_session_id = 'ctrl-session-1'`).get() as { revoked_at: number | null }
    verifyDb.close()
    expect(legacy.revoked_at).not.toBeNull()
  })
})
