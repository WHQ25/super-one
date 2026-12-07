import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  acceptDelegationChain,
  base64UrlToBytes,
  bytesToBase64Url,
  createRosterStore,
  mergeRoster,
  meshSigningBytes,
  rosterRecordId,
  type MeshDelegation,
  type MeshEntry,
  type MeshHandover,
  type MeshRecord,
  type MeshRemoval,
  type MeshVerifier,
} from './roster'

const SPKI = Buffer.from('302a300506032b6570032100', 'hex')

interface Key {
  pem: string
  raw: Uint8Array
  hex: string
  fingerprint: string
}

function key(): Key {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const der = publicKey.export({ type: 'spki', format: 'der' }) as Buffer
  const raw = new Uint8Array(der.subarray(12))
  return {
    pem,
    raw,
    hex: Buffer.from(raw).toString('hex'),
    fingerprint: createHash('sha256').update(raw).digest('hex'),
  }
}

const verifier: MeshVerifier = {
  verify(publicKey, message, signature) {
    const der = Buffer.concat([SPKI, Buffer.from(publicKey)])
    const pub = createPublicKey({ key: der, format: 'der', type: 'spki' })
    return verify(null, Buffer.from(message), pub, Buffer.from(signature))
  },
  sha256(data) {
    return new Uint8Array(createHash('sha256').update(data).digest())
  },
}

function signed<T extends object>(pem: string, record: T): T & { sig: string } {
  const sig = sign(null, Buffer.from(meshSigningBytes(record)), createPrivateKey(pem)).toString('base64url')
  return { ...record, sig }
}

function entry(owner: Key, roster: Key, fields: Partial<MeshEntry> & Pick<MeshEntry, 'key' | 'publicKey' | 'environmentId' | 'name'>): MeshEntry {
  const body: Omit<MeshEntry, 'sig'> = {
    typ: 'entry',
    meshId: owner.fingerprint,
    issuer: owner.fingerprint,
    issuedAt: 1,
    admin: false,
    epoch: 1,
    kind: 'node',
    ...fields,
  }
  return signed(roster.pem, body)
}

describe('mesh roster', () => {
  it('merges the same fixtures to the same members and hash in any order', () => {
    const owner = key()
    const roster = key()
    const admin = key()
    const adminRoster = key()
    const member = key()
    const records: MeshRecord[] = [
      entry(owner, roster, {
        key: owner.fingerprint,
        publicKey: owner.hex,
        environmentId: 'env-owner',
        name: 'Owner',
        admin: true,
        kind: 'desktop',
        rosterKey: roster.hex,
      }),
      entry(owner, roster, {
        key: admin.fingerprint,
        publicKey: admin.hex,
        environmentId: 'env-admin',
        name: 'Admin',
        admin: true,
        kind: 'phone',
        rosterKey: adminRoster.hex,
      }),
      signed<Omit<MeshEntry, 'sig'>>(adminRoster.pem, {
        typ: 'entry',
        meshId: owner.fingerprint,
        issuer: admin.fingerprint,
        issuedAt: 2,
        key: member.fingerprint,
        publicKey: member.hex,
        environmentId: 'env-member',
        name: 'Member',
        admin: false,
        epoch: 1,
        kind: 'node',
      }),
    ]
    const orders = [records, [...records].reverse(), [records[1]!, records[2]!, records[0]!]]
    const merged = orders.map((order) => mergeRoster(order, {
      meshId: owner.fingerprint,
      ownerRosterPublicKey: roster.raw,
      verifier,
    }))
    expect(merged[0]!.members.map((row) => row.key).sort()).toEqual([
      admin.fingerprint,
      member.fingerprint,
      owner.fingerprint,
    ].sort())
    expect(new Set(merged.map((row) => row.rosterHash)).size).toBe(1)
    const stores = orders.map((order) => {
      const store = createRosterStore({ meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier })
      return store.ingest(order)
    })
    expect(stores.map((row) => row.rosterHash)).toEqual([merged[0]!.rosterHash, merged[0]!.rosterHash, merged[0]!.rosterHash])
  })

  it('lets a removal beat one epoch and not the next', () => {
    const owner = key()
    const roster = key()
    const member = key()
    const first = entry(owner, roster, {
      key: member.fingerprint, publicKey: member.hex, environmentId: 'env-m', name: 'M', epoch: 1,
    })
    const second = entry(owner, roster, {
      key: member.fingerprint, publicKey: member.hex, environmentId: 'env-m', name: 'M', epoch: 2,
    })
    const removal = signed<Omit<MeshRemoval, 'sig'>>(roster.pem, {
      typ: 'removal', meshId: owner.fingerprint, issuer: owner.fingerprint, issuedAt: 3,
      key: member.fingerprint, epoch: 1,
    })
    const ownerEntry = entry(owner, roster, {
      key: owner.fingerprint, publicKey: owner.hex, environmentId: 'env-o', name: 'O', admin: true, rosterKey: roster.hex, kind: 'desktop',
    })
    const beaten = mergeRoster([ownerEntry, first, removal], { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier })
    expect(beaten.members.map((row) => row.key)).toEqual([owner.fingerprint])
    const readmitted = mergeRoster([ownerEntry, first, second, removal], { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier })
    expect(readmitted.members.find((row) => row.key === member.fingerprint)?.epoch).toBe(2)
  })

  it('voids an admin signature unless the owner kept it, and unions two keep lists', () => {
    const owner = key()
    const roster = key()
    const admin = key()
    const adminRoster = key()
    const kept = key()
    const dropped = key()
    const ownerEntry = entry(owner, roster, {
      key: owner.fingerprint, publicKey: owner.hex, environmentId: 'env-o', name: 'O', admin: true, rosterKey: roster.hex, kind: 'desktop',
    })
    const adminEntry = entry(owner, roster, {
      key: admin.fingerprint, publicKey: admin.hex, environmentId: 'env-a', name: 'A', admin: true, rosterKey: adminRoster.hex, kind: 'phone',
    })
    const keptEntry = signed<Omit<MeshEntry, 'sig'>>(adminRoster.pem, {
      typ: 'entry', meshId: owner.fingerprint, issuer: admin.fingerprint, issuedAt: 2,
      key: kept.fingerprint, publicKey: kept.hex, environmentId: 'env-k', name: 'K', admin: false, epoch: 1, kind: 'node',
    })
    const droppedEntry = signed<Omit<MeshEntry, 'sig'>>(adminRoster.pem, {
      typ: 'entry', meshId: owner.fingerprint, issuer: admin.fingerprint, issuedAt: 2,
      key: dropped.fingerprint, publicKey: dropped.hex, environmentId: 'env-d', name: 'D', admin: false, epoch: 1, kind: 'node',
    })
    const keptId = rosterRecordId(verifier, keptEntry)
    const removal = (keep: string[] | undefined, issuedAt: number) => signed<Omit<MeshRemoval, 'sig'>>(roster.pem, {
      typ: 'removal', meshId: owner.fingerprint, issuer: owner.fingerprint, issuedAt,
      key: admin.fingerprint, epoch: 1, ...(keep ? { keep } : { keep: [] }),
    })
    const gone = mergeRoster(
      [ownerEntry, adminEntry, keptEntry, droppedEntry, removal([], 4)],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(gone.members.map((row) => row.key)).toEqual([owner.fingerprint])
    expect(gone.rejected.some((row) => row.reason === 'admin_void')).toBe(true)
    const partial = mergeRoster(
      [ownerEntry, adminEntry, keptEntry, droppedEntry, removal([keptId], 4)],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(partial.members.map((row) => row.key).sort()).toEqual([kept.fingerprint, owner.fingerprint].sort())
    const other = rosterRecordId(verifier, droppedEntry)
    const union = mergeRoster(
      [ownerEntry, adminEntry, keptEntry, droppedEntry, removal([keptId], 4), removal([other], 5)],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(union.members.map((row) => row.key).sort()).toEqual([dropped.fingerprint, kept.fingerprint, owner.fingerprint].sort())
  })

  it('keeps a removal an admin issued when the owner lists it, and refuses admin-on-admin', () => {
    const owner = key()
    const roster = key()
    const admin = key()
    const adminRoster = key()
    const otherAdmin = key()
    const otherRoster = key()
    const member = key()
    const ownerEntry = entry(owner, roster, {
      key: owner.fingerprint, publicKey: owner.hex, environmentId: 'env-o', name: 'O', admin: true, rosterKey: roster.hex, kind: 'desktop',
    })
    const adminEntry = entry(owner, roster, {
      key: admin.fingerprint, publicKey: admin.hex, environmentId: 'env-a', name: 'A', admin: true, rosterKey: adminRoster.hex, kind: 'phone',
    })
    const otherEntry = entry(owner, roster, {
      key: otherAdmin.fingerprint, publicKey: otherAdmin.hex, environmentId: 'env-b', name: 'B', admin: true, rosterKey: otherRoster.hex, kind: 'desktop',
    })
    const memberEntry = entry(owner, roster, {
      key: member.fingerprint, publicKey: member.hex, environmentId: 'env-m', name: 'M', kind: 'node',
    })
    const memberRemoval = signed<Omit<MeshRemoval, 'sig'>>(adminRoster.pem, {
      typ: 'removal', meshId: owner.fingerprint, issuer: admin.fingerprint, issuedAt: 3,
      key: member.fingerprint, epoch: 1,
    })
    const removalId = rosterRecordId(verifier, memberRemoval)
    const dropAdmin = signed<Omit<MeshRemoval, 'sig'>>(roster.pem, {
      typ: 'removal', meshId: owner.fingerprint, issuer: owner.fingerprint, issuedAt: 4,
      key: admin.fingerprint, epoch: 1, keep: [removalId],
    })
    const merged = mergeRoster(
      [ownerEntry, adminEntry, otherEntry, memberEntry, memberRemoval, dropAdmin],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(merged.members.map((row) => row.key).sort()).toEqual([otherAdmin.fingerprint, owner.fingerprint].sort())
    const promoted = key()
    const promotedRoster = key()
    const forgedAdmin = signed<Omit<MeshEntry, 'sig'>>(adminRoster.pem, {
      typ: 'entry', meshId: owner.fingerprint, issuer: admin.fingerprint, issuedAt: 6,
      key: promoted.fingerprint, publicKey: promoted.hex, environmentId: 'env-x', name: 'X', admin: true, epoch: 1, kind: 'node', rosterKey: promotedRoster.hex,
    })
    const adminRemoval = signed<Omit<MeshRemoval, 'sig'>>(adminRoster.pem, {
      typ: 'removal', meshId: owner.fingerprint, issuer: admin.fingerprint, issuedAt: 7,
      key: otherAdmin.fingerprint, epoch: 1,
    })
    const refused = mergeRoster(
      [ownerEntry, adminEntry, otherEntry, forgedAdmin, adminRemoval],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(refused.rejected.map((row) => row.reason)).toEqual(expect.arrayContaining([
      'admin_cannot_issue_admin',
      'admin_cannot_remove_admin',
    ]))
    expect(refused.members.some((row) => row.key === otherAdmin.fingerprint)).toBe(true)
  })

  it('rejects an instance key, a forgery, another mesh, and a wrong domain', () => {
    const owner = key()
    const roster = key()
    const member = key()
    const ownerEntry = entry(owner, roster, {
      key: owner.fingerprint, publicKey: owner.hex, environmentId: 'env-o', name: 'O', admin: true, rosterKey: roster.hex, kind: 'desktop',
    })
    const instanceSigned = signed<Omit<MeshEntry, 'sig'>>(member.pem, {
      typ: 'entry', meshId: owner.fingerprint, issuer: owner.fingerprint, issuedAt: 2,
      key: member.fingerprint, publicKey: member.hex, environmentId: 'env-m', name: 'M', admin: false, epoch: 1, kind: 'node',
    })
    const forged = entry(owner, roster, {
      key: member.fingerprint, publicKey: member.hex, environmentId: 'env-m', name: 'M',
    })
    const chars = forged.sig.split('')
    chars[8] = chars[8] === 'A' ? 'B' : 'A'
    forged.sig = chars.join('')
    const otherMesh = owner.fingerprint.replace(/^./, owner.fingerprint.startsWith('a') ? 'b' : 'a')
    const cross = signed<Omit<MeshEntry, 'sig'>>(roster.pem, {
      typ: 'entry', meshId: otherMesh, issuer: owner.fingerprint, issuedAt: 2,
      key: member.fingerprint, publicKey: member.hex, environmentId: 'env-m', name: 'M', admin: false, epoch: 1, kind: 'node',
    })
    const wrongDomainBody = {
      typ: 'entry' as const, meshId: owner.fingerprint, issuer: owner.fingerprint, issuedAt: 2,
      key: member.fingerprint, publicKey: member.hex, environmentId: 'env-m', name: 'M', admin: false, epoch: 1, kind: 'node',
    }
    const wrong = sign(null, Buffer.from(`superone-access/v1|entry|${JSON.stringify(wrongDomainBody)}`), createPrivateKey(roster.pem)).toString('base64url')
    const wrongDomain = { ...wrongDomainBody, sig: wrong }
    const merged = mergeRoster(
      [ownerEntry, instanceSigned, forged, cross, wrongDomain],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(merged.members.map((row) => row.key)).toEqual([owner.fingerprint])
    expect(merged.rejected.map((row) => row.reason)).toEqual(expect.arrayContaining([
      'invalid_signature',
      'cross_mesh',
    ]))
  })

  it('refuses a reused environment id and freezes on two handovers with one number', () => {
    const owner = key()
    const roster = key()
    const first = key()
    const second = key()
    const nextRoster = key()
    const ownerEntry = entry(owner, roster, {
      key: owner.fingerprint, publicKey: owner.hex, environmentId: 'env-o', name: 'O', admin: true, rosterKey: roster.hex, kind: 'desktop',
    })
    const firstEntry = entry(owner, roster, {
      key: first.fingerprint, publicKey: first.hex, environmentId: 'same', name: 'A', kind: 'node',
    })
    const secondEntry = entry(owner, roster, {
      key: second.fingerprint, publicKey: second.hex, environmentId: 'same', name: 'B', kind: 'desktop',
    })
    const reused = mergeRoster([ownerEntry, firstEntry, secondEntry], { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier })
    const kept = [first.fingerprint, second.fingerprint].sort()[0]
    expect(reused.members.map((row) => row.key).sort()).toEqual([kept, owner.fingerprint].sort())
    expect(reused.rejected.some((row) => row.reason === 'environment_id_reused')).toBe(true)

    const other = key()
    const otherEntry = entry(owner, roster, {
      key: other.fingerprint, publicKey: other.hex, environmentId: 'env-other', name: 'Other', kind: 'node',
    })
    const handover = (to: Key, number = 1): MeshHandover => signed(roster.pem, {
      typ: 'handover', meshId: owner.fingerprint, issuer: owner.fingerprint, issuedAt: 9,
      number, fromKey: owner.fingerprint, toKey: to.fingerprint, toRosterKey: nextRoster.hex,
    })
    const late = key()
    const lateEntry = signed<Omit<MeshEntry, 'sig'>>(nextRoster.pem, {
      typ: 'entry', meshId: owner.fingerprint, issuer: first.fingerprint, issuedAt: 10,
      key: late.fingerprint, publicKey: late.hex, environmentId: 'env-late', name: 'Late', admin: false, epoch: 1, kind: 'node',
    })
    const frozen = mergeRoster(
      [ownerEntry, firstEntry, otherEntry, handover(first), handover(other), lateEntry],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(frozen.frozen).toBe(true)
    expect(frozen.ownerKey).toBe(owner.fingerprint)
    expect(frozen.members.map((row) => row.key)).not.toContain(late.fingerprint)
    const again = mergeRoster(
      [lateEntry, handover(other), otherEntry, handover(first), firstEntry, ownerEntry],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(again.rosterHash).toBe(frozen.rosterHash)
    const moved = mergeRoster(
      [ownerEntry, firstEntry, handover(first)],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(moved.frozen).toBe(false)
    expect(moved.ownerKey).toBe(first.fingerprint)
  })

  it('accepts a mesh-key delegation only when each hop narrows, and drops a loop', () => {
    const owner = key()
    const roster = key()
    const granter = key()
    const next = key()
    const ownerEntry = entry(owner, roster, {
      key: owner.fingerprint, publicKey: owner.hex, environmentId: 'env-o', name: 'O', admin: true, rosterKey: roster.hex, kind: 'desktop',
    })
    const granterEntry = entry(owner, roster, {
      key: granter.fingerprint, publicKey: granter.hex, environmentId: 'env-g', name: 'G', kind: 'node',
    })
    const nextEntry = entry(owner, roster, {
      key: next.fingerprint, publicKey: next.hex, environmentId: 'env-n', name: 'N', kind: 'phone',
    })
    const delegation = (from: Key, to: string, scope: Record<string, unknown> | null): MeshDelegation => signed(from.pem, {
      typ: 'delegation', meshId: owner.fingerprint, issuer: from.fingerprint, issuedAt: 3,
      from: from.fingerprint, to, capability: 'agent', scope,
    })
    const chain = [
      delegation(granter, next.fingerprint, { harness: 'codex' }),
      delegation(next, owner.fingerprint, { harness: 'codex' }),
    ]
    const merged = mergeRoster(
      [ownerEntry, granterEntry, nextEntry, ...chain],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(merged.delegations).toHaveLength(2)
    expect(acceptDelegationChain(chain, merged.members, verifier)).toEqual({ ok: true })
    expect(acceptDelegationChain(chain, merged.members, verifier, next.fingerprint)).toEqual({ ok: false, reason: 'loop' })
    const widened = [chain[0]!, delegation(next, owner.fingerprint, null)]
    expect(acceptDelegationChain(widened, merged.members, verifier).ok).toBe(false)
    const unregistered = [delegation(granter, next.fingerprint, { project: 'a' }), delegation(next, owner.fingerprint, { project: 'a' })]
    expect(acceptDelegationChain(unregistered, merged.members, verifier)).toEqual({ ok: false, reason: 'scope_unregistered' })
    const rosterSigned = signed<Omit<MeshDelegation, 'sig'>>(roster.pem, {
      typ: 'delegation', meshId: owner.fingerprint, issuer: granter.fingerprint, issuedAt: 4,
      from: granter.fingerprint, to: next.fingerprint, capability: 'session', scope: null,
    })
    const refused = mergeRoster(
      [ownerEntry, granterEntry, nextEntry, rosterSigned],
      { meshId: owner.fingerprint, ownerRosterPublicKey: roster.raw, verifier },
    )
    expect(refused.delegations).toHaveLength(0)
  })

  it('round-trips a signature through the metro-safe base64url codec', () => {
    const sample = Uint8Array.from({ length: 64 }, (_, index) => index)
    const encoded = bytesToBase64Url(sample)
    expect(encoded).not.toContain('+')
    expect(encoded).not.toContain('/')
    expect(encoded).not.toContain('=')
    expect(base64UrlToBytes(encoded)).toEqual(sample)
  })
})
