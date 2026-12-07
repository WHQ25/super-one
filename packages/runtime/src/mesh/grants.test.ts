import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import { watchMeshGrants } from './grant-watch'
import { deleteCapabilityGrants, listCapabilityGrants, listPassedOnGrants, replaceCapabilityGrants } from './grants'
import { effectiveCapabilityGrants, effectivePassedOnGrants, setMeshMemberBlocks, writeMeshDisabledCapabilities } from './local-limits'
import { addMeshMember, createMesh } from './store'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function member(name: string) {
  const keys = generateEd25519KeyPair()
  return { key: keys.fingerprint, publicKey: Buffer.from(keys.publicKeyRaw).toString('hex'), environmentId: `env-${name}`, name }
}

/** A device in a mesh with a provider it holds capabilities from and two members it grants to. */
function middle() {
  const home = mkdtempSync(join(tmpdir(), 'superone-grants-'))
  dirs.push(home)
  createMesh(home, { name: 'middle' })
  const provider = member('provider')
  const phone = member('phone')
  const tablet = member('tablet')
  for (const row of [provider, phone, tablet]) addMeshMember(home, row)
  const revoked: string[] = []
  for (const row of [phone, tablet]) watchMeshGrants(home, row.key, () => revoked.push(row.name))
  return { home, provider, phone, tablet, revoked }
}

describe('capability grants by origin', () => {
  it('keeps a passed-on step apart from what this device grants of its own', () => {
    const { home, provider, phone } = middle()
    replaceCapabilityGrants(home, { memberFingerprint: phone.key, grants: [{ capability: 'browser' }] })
    replaceCapabilityGrants(home, {
      memberFingerprint: phone.key,
      originMember: provider.key,
      grants: [{ capability: 'agent', scope: { harness: 'codex' } }],
    })

    // The step from the provider gives the phone nothing on this device itself.
    expect(listCapabilityGrants(home, phone.key).map((grant) => grant.capability)).toEqual(['browser'])
    expect(effectiveCapabilityGrants(home, phone.key).map((grant) => grant.capability)).toEqual(['browser'])
    expect(listPassedOnGrants(home, phone.key)).toEqual([{ originMember: provider.key, capability: 'agent', scope: { harness: 'codex' } }])
    expect(effectivePassedOnGrants(home, phone.key)).toEqual([{ originMember: provider.key, capability: 'agent', scope: { harness: 'codex' } }])

    // Replacing the own grants leaves the step, and the other way round.
    replaceCapabilityGrants(home, { memberFingerprint: phone.key, grants: [] })
    expect(listPassedOnGrants(home, phone.key)).toHaveLength(1)
    replaceCapabilityGrants(home, { memberFingerprint: phone.key, grants: [{ capability: 'device' }] })
    replaceCapabilityGrants(home, { memberFingerprint: phone.key, originMember: provider.key, grants: [] })
    expect(listCapabilityGrants(home, phone.key).map((grant) => grant.capability)).toEqual(['device'])
    expect(listPassedOnGrants(home, phone.key)).toEqual([])

    expect(replaceCapabilityGrants(home, { memberFingerprint: phone.key, originMember: phone.key, grants: [{ capability: 'agent' }] }))
      .toEqual({ ok: false, reason: 'invalid_argument' })
  })

  it('applies this device\'s limits to the steps it passes on', () => {
    const { home, provider, phone, tablet } = middle()
    for (const row of [phone, tablet]) {
      replaceCapabilityGrants(home, { memberFingerprint: row.key, originMember: provider.key, grants: [{ capability: 'agent' }, { capability: 'browser' }] })
    }
    writeMeshDisabledCapabilities(home, ['browser'])
    expect(effectivePassedOnGrants(home, phone.key).map((grant) => grant.capability)).toEqual(['agent'])
    setMeshMemberBlocks(home, phone.key, ['agent'])
    expect(effectivePassedOnGrants(home, phone.key)).toEqual([])
    expect(effectivePassedOnGrants(home, tablet.key).map((grant) => grant.capability)).toEqual(['agent'])
  })

  it('ends a member\'s streams when a step passed on to it is removed or narrowed', () => {
    const { home, provider, phone, tablet, revoked } = middle()
    const step = (grants: Array<{ capability: string; scope?: Record<string, unknown> }>) =>
      replaceCapabilityGrants(home, { memberFingerprint: phone.key, originMember: provider.key, grants })
    step([{ capability: 'agent' }, { capability: 'browser' }])
    expect(revoked).toEqual([])
    // Writing the same step again, or widening it, ends nothing.
    step([{ capability: 'agent' }, { capability: 'browser' }])
    expect(revoked).toEqual([])
    step([{ capability: 'agent', scope: { harness: 'codex' } }, { capability: 'browser' }])
    expect(revoked).toEqual(['phone'])
    step([{ capability: 'agent', scope: { harness: 'codex' } }])
    expect(revoked).toEqual(['phone', 'phone'])
    // A change to the phone's own grants is judged on those rows alone.
    replaceCapabilityGrants(home, { memberFingerprint: phone.key, grants: [{ capability: 'device' }] })
    expect(revoked).toEqual(['phone', 'phone'])
    expect(tablet.key).not.toBe(phone.key)
  })

  it('drops the steps passed on from a removed member and ends their holders\' streams', () => {
    const { home, provider, phone, tablet, revoked } = middle()
    replaceCapabilityGrants(home, { memberFingerprint: provider.key, grants: [{ capability: 'agent' }] })
    replaceCapabilityGrants(home, { memberFingerprint: phone.key, originMember: provider.key, grants: [{ capability: 'agent' }] })
    replaceCapabilityGrants(home, { memberFingerprint: tablet.key, grants: [{ capability: 'browser' }] })

    deleteCapabilityGrants(home, provider.key)
    expect(listCapabilityGrants(home, provider.key)).toEqual([])
    expect(listPassedOnGrants(home, phone.key)).toEqual([])
    expect(listCapabilityGrants(home, tablet.key).map((grant) => grant.capability)).toEqual(['browser'])
    expect(revoked).toEqual(['phone'])
  })
})
