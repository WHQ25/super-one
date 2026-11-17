import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSignedToken, generateEd25519KeyPair, verifySignedToken } from '../crypto/crypto-util'
import { meshSigningBytes } from '@superone/shared/mesh/roster'
import { createMesh, leaveMesh, meshStatus, ROSTER_KEY_FILE_WARNING } from './store'
import { nodeMeshVerifier, signMeshRecord } from './sign'

describe('mesh roster runtime', () => {
  it('rejects a mesh typ as an access token and does not treat a mesh signature as one', () => {
    const roster = generateEd25519KeyPair()
    const mesh = generateEd25519KeyPair()
    const token = createSignedToken(roster.privateKeyPem, { typ: 'entry', meshId: mesh.fingerprint })
    expect(verifySignedToken(roster.publicKeyPem, token)).toEqual({ ok: false, reason: 'mesh record' })
    const record = signMeshRecord(roster.privateKeyPem, {
      typ: 'entry' as const,
      meshId: mesh.fingerprint,
      issuer: mesh.fingerprint,
      issuedAt: 1,
      key: mesh.fingerprint,
      publicKey: Buffer.from(mesh.publicKeyRaw).toString('hex'),
      environmentId: 'env',
      name: 'N',
      kind: 'node',
      admin: false,
      epoch: 1,
    })
    const disguised = `${Buffer.from(meshSigningBytes(record)).toString('base64url')}.${record.sig}`
    expect(verifySignedToken(roster.publicKeyPem, disguised).ok).toBe(false)
    expect(nodeMeshVerifier().verify(new Uint8Array(roster.publicKeyRaw), meshSigningBytes(record), Buffer.from(record.sig, 'base64url'))).toBe(true)
  })

  it('creates one roster, reports the same owner and hash, then leaves', () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-mesh-'))
    const created = createMesh(home, { name: 'lab' })
    const again = meshStatus(home)
    expect(created.inMesh).toBe(true)
    expect(again.ownerFingerprint).toBe(created.ownerFingerprint)
    expect(again.rosterHash).toBe(created.rosterHash)
    expect(created.warning).toBe(ROSTER_KEY_FILE_WARNING)
    expect(leaveMesh(home)).toMatchObject({ inMesh: false, message: 'not in a mesh' })
    expect(meshStatus(home)).toMatchObject({ inMesh: false, message: 'not in a mesh' })
    expect(meshStatus(home).message).toBe('not in a mesh')
  })
})
