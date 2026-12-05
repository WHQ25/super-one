import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadOrCreateIdentity } from '../server/identity'
import { ownMeshRelayRoute } from './relay-room'
import { rawPublicKeyFromPem } from './sign'
import { addMeshMember, createMesh, meshStatus, readMeshDocument, replaceMeshDocument, setMeshMemberAdmin } from './store'
import { generateEd25519KeyPair } from '../crypto/crypto-util'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'superone-relay-room-'))
  dirs.push(dir)
  return dir
}

describe('member entries', () => {
  it('carry the relay a node serves its room on, and a roster key the owner can promote', () => {
    const owner = home()
    const node = home()
    createMesh(owner, { name: 'owner' })
    const identity = loadOrCreateIdentity(node)
    const rosterKey = Buffer.from(generateEd25519KeyPair().publicKeyRaw).toString('hex')
    addMeshMember(owner, {
      key: identity.publicKeyFingerprint,
      publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
      environmentId: identity.environmentId,
      name: 'node',
      rosterKey,
      routes: [{ url: 'wss://relay.example' }],
    })
    replaceMeshDocument(node, readMeshDocument(owner)!)
    expect(ownMeshRelayRoute(node)).toBe('wss://relay.example')
    expect(ownMeshRelayRoute(owner)).toBe('')

    const member = () => meshStatus(owner).members!.find((row) => row.key === identity.publicKeyFingerprint)!
    expect(member()).toMatchObject({ admin: false, rosterKey })
    setMeshMemberAdmin(owner, identity.publicKeyFingerprint, true)
    expect(member()).toMatchObject({ admin: true, epoch: 2, routes: [{ url: 'wss://relay.example' }] })
    setMeshMemberAdmin(owner, identity.publicKeyFingerprint, false)
    expect(member()).toMatchObject({ admin: false, epoch: 3 })
  })
})
