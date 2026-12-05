import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSignedToken, generateEd25519KeyPair, verifySignedToken } from '../crypto/crypto-util'
import { meshSigningBytes } from '@superone/shared/mesh/roster'
import {
  createMesh,
  forgetMeshProfile,
  leaveMesh,
  listMeshProfiles,
  meshStatus,
  readMeshDocument,
  replaceMeshDocument,
  addMeshMember,
  removeMeshMember,
  ROSTER_KEY_FILE_WARNING,
  switchMeshProfile,
  syncMeshRecords,
} from './store'
import { loadOrCreateIdentity } from '../server/identity'
import { nodeMeshVerifier, rawPublicKeyFromPem, signMeshRecord } from './sign'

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
    expect(listMeshProfiles(home).map((profile) => profile.meshId)).toEqual([created.meshId])
  })

  it('switches between archived meshes and forgets one with its roster key', () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-mesh-'))
    const other = mkdtempSync(join(tmpdir(), 'superone-mesh-'))
    const own = createMesh(home, { name: 'own' })
    createMesh(other, { name: 'other' })
    const otherDocument = readMeshDocument(other)!
    replaceMeshDocument(home, otherDocument)
    expect(meshStatus(home).meshId).toBe(otherDocument.meshId)
    expect(existsSync(join(home, 'secrets', 'roster.key'))).toBe(false)
    expect(listMeshProfiles(home)).toMatchObject([{ meshId: own.meshId, memberCount: 1, ownerName: 'own' }])

    expect(switchMeshProfile(home, own.meshId!)).toMatchObject({ inMesh: true, meshId: own.meshId })
    expect(existsSync(join(home, 'secrets', 'roster.key'))).toBe(true)
    expect(listMeshProfiles(home).map((profile) => profile.meshId)).toEqual([otherDocument.meshId])
    expect(() => switchMeshProfile(home, 'ab'.repeat(32))).toThrow('no such mesh profile')

    expect(forgetMeshProfile(home, otherDocument.meshId)).toEqual([])
    expect(existsSync(join(home, 'secrets', 'mesh-profiles', otherDocument.meshId))).toBe(false)
    expect(() => forgetMeshProfile(home, '../x')).toThrow('invalid mesh id')
  })

  it('drops a mesh this device was removed from and returns to the latest profile', () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-mesh-'))
    const owner = mkdtempSync(join(tmpdir(), 'superone-mesh-'))
    const own = createMesh(home, { name: 'own' })
    createMesh(owner, { name: 'owner' })
    const self = loadOrCreateIdentity(home)
    addMeshMember(owner, {
      key: self.publicKeyFingerprint,
      publicKey: Buffer.from(rawPublicKeyFromPem(self.publicKeyPem)).toString('hex'),
      environmentId: self.environmentId,
      name: 'joiner',
    })
    replaceMeshDocument(home, readMeshDocument(owner)!)
    const entry = meshStatus(owner).members!.find((member) => member.key === self.publicKeyFingerprint)!
    removeMeshMember(owner, { key: self.publicKeyFingerprint, epoch: entry.epoch })

    expect(syncMeshRecords(home, readMeshDocument(owner)!.records)).toMatchObject({ inMesh: true, meshId: own.meshId })
    expect(listMeshProfiles(home)).toEqual([])
  })
})
