import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import { replaceCapabilityGrants } from './grants'
import {
  effectiveCapabilityGrants,
  readMeshLocalLimits,
  setMeshMemberBlocks,
  writeMeshDisabledCapabilities,
} from './local-limits'
import { addMeshMember, createMesh } from './store'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function member(name: string, admin = false) {
  const keys = generateEd25519KeyPair()
  const roster = generateEd25519KeyPair()
  return {
    key: keys.fingerprint,
    publicKey: Buffer.from(keys.publicKeyRaw).toString('hex'),
    environmentId: `env-${name}`,
    name,
    admin,
    ...(admin ? { rosterKey: Buffer.from(roster.publicKeyRaw).toString('hex') } : {}),
  }
}

describe('mesh local limits', () => {
  it('gives admins access, keeps grants for others, and lets the device take either away', () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-limits-'))
    dirs.push(home)
    createMesh(home, { name: 'owner' })
    const admin = member('admin', true)
    const plain = member('plain')
    addMeshMember(home, admin)
    addMeshMember(home, plain)
    replaceCapabilityGrants(home, { memberFingerprint: plain.key, grants: [{ capability: '*' }] })

    expect(effectiveCapabilityGrants(home, admin.key).map((grant) => grant.capability)).toEqual(['access'])
    expect(effectiveCapabilityGrants(home, plain.key).map((grant) => grant.capability)).toEqual(['*'])

    writeMeshDisabledCapabilities(home, ['computer'])
    const limited = effectiveCapabilityGrants(home, plain.key).map((grant) => grant.capability)
    expect(limited).not.toContain('computer')
    expect(limited).not.toContain('access')
    expect(limited).toContain('browser')

    setMeshMemberBlocks(home, admin.key, ['access'])
    expect(effectiveCapabilityGrants(home, admin.key)).toEqual([])
    expect(readMeshLocalLimits(home)).toEqual({ disabledCapabilities: ['computer'], memberBlocks: { [admin.key]: ['access'] } })

    // A grant written through the mesh does not lift the limit.
    replaceCapabilityGrants(home, { memberFingerprint: admin.key, grants: [{ capability: 'access' }] })
    expect(effectiveCapabilityGrants(home, admin.key)).toEqual([])
  })
})
