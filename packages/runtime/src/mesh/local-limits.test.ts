import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import { resolveMeshDbPath } from './db-path'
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

  it('refuses a scope key the capability does not register, and admits nothing through a stored one', () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-limits-'))
    dirs.push(home)
    createMesh(home, { name: 'owner' })
    const plain = member('plain')
    addMeshMember(home, plain)

    expect(replaceCapabilityGrants(home, { memberFingerprint: plain.key, grants: [{ capability: 'agent', scope: { project: 'a' } }] }))
      .toEqual({ ok: false, reason: 'invalid_argument' })
    expect(replaceCapabilityGrants(home, { memberFingerprint: plain.key, grants: [{ capability: 'browser', scope: { harness: 'codex' } }] }))
      .toEqual({ ok: false, reason: 'invalid_argument' })
    expect(replaceCapabilityGrants(home, { memberFingerprint: plain.key, grants: [{ capability: 'agent', scope: { harness: ['codex'] } }] }))
      .toEqual({ ok: true })

    // A row written before the check, or by another build.
    const db = openNodeDatabase(resolveMeshDbPath(home))
    db.prepare(`UPDATE capability_grants SET scope_json = ? WHERE member_fingerprint = ?`).run(JSON.stringify({ harness: ['codex'], project: 'a' }), plain.key)
    db.close()
    expect(effectiveCapabilityGrants(home, plain.key)).toEqual([])
  })

  it('keeps a narrowed "everything" on each capability\'s own dimensions when a limit spells it out', () => {
    const home = mkdtempSync(join(tmpdir(), 'superone-limits-'))
    dirs.push(home)
    createMesh(home, { name: 'owner' })
    const plain = member('plain')
    addMeshMember(home, plain)
    replaceCapabilityGrants(home, { memberFingerprint: plain.key, grants: [{ capability: '*', scope: { harness: 'codex' } }] })
    writeMeshDisabledCapabilities(home, ['computer'])
    const grants = effectiveCapabilityGrants(home, plain.key)
    expect(grants.find((grant) => grant.capability === 'agent')?.scope).toEqual({ harness: 'codex' })
    expect(grants.find((grant) => grant.capability === 'browser')?.scope).toBeNull()
  })
})
