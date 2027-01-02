import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { mergeRoster, meshSigningBytes, personalMeshId, rosterRecordId, type MeshEntry, type MeshRecord, type MeshRemoval, type MeshVerifier } from './roster'

const SPKI = Buffer.from('302a300506032b6570032100', 'hex')
const verifier: MeshVerifier = {
  verify: (publicKey, message, signature) => verify(null, Buffer.from(message),
    createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(publicKey)]), format: 'der', type: 'spki' }), Buffer.from(signature)),
  sha256: (data) => new Uint8Array(createHash('sha256').update(data).digest()),
}

function key() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const raw = new Uint8Array((publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(12))
  return { privateKey: createPrivateKey(privateKey.export({ type: 'pkcs8', format: 'pem' })), raw, hex: Buffer.from(raw).toString('hex'), fp: createHash('sha256').update(raw).digest('hex') }
}
const device = (name: string, kind = 'desktop') => ({ name, kind, id: key(), roster: key() })
type Device = ReturnType<typeof device>

function mesh(creator: Device) {
  const meshId = personalMeshId(verifier, creator.id.fp, creator.roster.hex)
  const sealed = <T extends object>(by: Device, body: T) =>
    ({ ...body, sig: sign(null, Buffer.from(meshSigningBytes(body)), by.roster.privateKey).toString('base64url') })
  const entry = (by: Device, of: Device, at: number, fields: Partial<MeshEntry> = {}): MeshEntry => {
    const controller = fields.controller ?? true
    return sealed(by, {
      typ: 'entry' as const, meshId, issuer: by.id.fp, issuedAt: at, key: of.id.fp, publicKey: of.id.hex, environmentId: of.name, name: of.name,
      kind: of.kind, admin: controller && of.kind !== 'node', epoch: 1, rosterKey: of.roster.hex, ...fields, controller,
    })
  }
  const removal = (by: Device, of: Device, at: number, keep: MeshRecord[] = [], epoch = 1): MeshRemoval => sealed(by, {
    typ: 'removal' as const, meshId, issuer: by.id.fp, issuedAt: at, key: of.id.fp, epoch, keep: keep.map((row) => rosterRecordId(verifier, row)),
  })
  const merge = (records: MeshRecord[]) => mergeRoster(records, { meshId, ownerRosterPublicKey: creator.roster.raw, verifier })
  /** Merges in several orders; every order must agree. */
  const names = (records: MeshRecord[]) => {
    const views = [records, [...records].reverse(), [...records.slice(1), records[0]!]].map(merge)
    for (const view of views) expect(view).toMatchObject({ rosterHash: views[0]!.rosterHash, members: views[0]!.members })
    return views[0]!.members.map((member) => member.name).sort()
  }
  const roles = (records: MeshRecord[]) => Object.fromEntries(merge(records).members.map((member) => [member.name, [member.controller, member.admin]]))
  return { meshId, entry, removal, merge, names, roles, genesis: entry(creator, creator, 1, { meshName: 'Home' }) }
}

describe('personal roster', () => {
  const mac = device('mac')
  const mini = device('mini')
  const phone = device('phone', 'phone')
  const vps = device('vps', 'node')
  const thief = device('thief')

  it('names its type and lets every controller desktop and phone admit others', () => {
    const m = mesh(mac)
    const records = [m.genesis, m.entry(mac, phone, 2), m.entry(phone, mini, 3), m.entry(mini, vps, 4, { controller: false })]
    expect(m.merge(records)).toMatchObject({ type: 'personal', name: 'Home' })
    expect(m.names(records)).toEqual(['mac', 'mini', 'phone', 'vps'])
    expect(m.roles(records)).toEqual({ mac: [true, true], mini: [true, true], phone: [true, true], vps: [false, false] })
  })

  it('never lets a node manage the mesh, even as a controller', () => {
    const m = mesh(mac)
    const records = [m.genesis, m.entry(mac, vps, 2, { admin: true }), m.entry(vps, thief, 3)]
    expect(m.names(records)).toEqual(['mac', 'vps'])
    expect(m.roles(records).vps).toEqual([true, false])
  })

  it('removes the creator, and readmits it at a later epoch', () => {
    const m = mesh(mac)
    const base = [m.genesis, m.entry(mac, phone, 2)]
    const gone = [...base, m.removal(phone, mac, 3, base)]
    expect(m.names(gone)).toEqual(['phone'])
    expect(m.names([...gone, m.entry(phone, mac, 4)])).toEqual(['phone'])
    expect(m.names([...gone, m.entry(phone, mac, 4, { epoch: 2 })])).toEqual(['mac', 'phone'])
  })

  it('does not let a device give itself a role', () => {
    const m = mesh(mac)
    const base = [m.genesis, m.entry(mac, mini, 2), m.entry(mac, mini, 3, { controller: false, epoch: 2 })]
    expect(m.roles(base).mini).toEqual([false, false])
    expect(m.roles([...base, m.entry(mini, mini, 4, { epoch: 3 })]).mini).toEqual([false, false])
    expect(m.roles([...base, m.entry(mac, mini, 4, { epoch: 3 })]).mini).toEqual([true, true])
  })

  it('lets a device give up its role, which only another one gives back', () => {
    const m = mesh(mac)
    const fresh = key()
    const base = [m.genesis, m.entry(mac, mini, 2), m.entry(mini, vps, 3, { controller: false })]
    const gone = [...base, m.entry(mini, mini, 4, { controller: false, epoch: 2, rosterKey: fresh.hex })]
    expect(m.names(gone)).toEqual(['mac', 'mini', 'vps'])
    expect(m.roles(gone).mini).toEqual([false, false])
    expect(m.merge(gone).members.find((member) => member.name === 'mini')?.rosterKey).toBe(fresh.hex)
    // Neither key signs anything now, not even against the device that admitted it.
    for (const by of [mini, { ...mini, roster: fresh }]) {
      const later = [...gone, m.entry(by, mini, 5, { epoch: 3 }), m.entry(by, thief, 5), m.removal(by, mac, 6)]
      expect(m.names(later)).toEqual(['mac', 'mini', 'vps'])
      expect(m.roles(later).mini).toEqual([false, false])
    }
    const back = { ...mini, roster: fresh }
    const restored = [...gone, m.entry(mac, back, 5, { epoch: 3 })]
    expect(m.names([...restored, m.entry(back, phone, 6)])).toContain('phone')
    expect(m.names([...restored, m.entry(mini, thief, 6)])).not.toContain('thief')
    // The creator can do the same.
    expect(m.roles([...base, m.entry(mac, mac, 4, { controller: false, epoch: 2 })])).toMatchObject({ mac: [false, false], mini: [true, true] })
  })

  it('does not let a stolen device get ahead of its removal by giving up its role', () => {
    const m = mesh(mac)
    const base = [m.genesis, m.entry(mac, phone, 2), m.entry(mac, mini, 3), m.entry(mini, vps, 4, { controller: false })]
    const smuggled = m.entry(mini, thief, 5)
    for (const epoch of [2, 99]) for (const at of [3.5, 9]) {
      const forged = m.entry(mini, mini, at, { controller: false, epoch, keep: [rosterRecordId(verifier, smuggled)] })
      expect(m.names([...base, smuggled, forged, m.removal(phone, mini, 10, base)])).toEqual(['mac', 'phone', 'vps'])
      const demoted = [...base, smuggled, forged, m.entry(phone, mini, 10, { controller: false, epoch: 2, keep: base.map((row) => rosterRecordId(verifier, row)) })]
      expect(m.names(demoted)).toEqual(['mac', 'mini', 'phone', 'vps'])
      expect(m.roles(demoted).mini).toEqual([false, false])
    }
  })

  it('drops what a removed device signed later, or dated back', () => {
    const m = mesh(mac)
    const base = [m.genesis, m.entry(mac, phone, 2), m.entry(mac, mini, 3), m.entry(mini, vps, 4, { controller: false })]
    const gone = [...base, m.removal(phone, mini, 10, base)]
    expect(m.names(gone)).toEqual(['mac', 'phone', 'vps'])
    expect(m.names([...gone, m.entry(mini, thief, 11)])).toEqual(['mac', 'phone', 'vps'])
    expect(m.names([...gone, m.entry(mini, thief, 5)])).toEqual(['mac', 'phone', 'vps'])
    expect(m.names([...gone, m.removal(mini, mac, 11, gone)])).toEqual(['mac', 'phone', 'vps'])
  })

  it('never leaves a stolen device in, whatever it signs back', () => {
    const m = mesh(mac)
    const base = [m.genesis, m.entry(mac, phone, 2), m.entry(mac, mini, 3)]
    const removed = m.removal(phone, mini, 10, base)
    for (const at of [4, 10, 20]) {
      // Direct, by taking its remover's role, and through a device it admits for it.
      expect(m.names([...base, removed, m.removal(mini, phone, at)])).not.toContain('mini')
      expect(m.names([...base, removed, m.entry(mini, phone, at, { controller: false, epoch: 2 })])).not.toContain('mini')
      const through = m.names([...base, removed, m.entry(mini, thief, 4), m.removal(thief, phone, at)])
      expect(through).toEqual(['mac', 'phone'])
    }
  })

  it('keeps taking a role away when the device answers by removing who did it', () => {
    const m = mesh(mac)
    const base = [m.genesis, m.entry(mac, phone, 2), m.entry(mac, mini, 3)]
    const demoted = [...base, m.entry(phone, mini, 10, { controller: false, epoch: 2 })]
    for (const at of [4, 20]) expect(m.roles([...demoted, m.removal(mini, phone, at)]).mini).toEqual([false, false])
  })

  it('takes the type and creator from the mesh id', () => {
    const m = mesh(mac)
    const other = mesh(mini)
    expect(m.merge([{ ...other.genesis, meshId: m.meshId } as MeshRecord]).members).toEqual([])
    // Whoever holds the creator's roster key cannot start the same mesh under another device.
    const forged = m.entry({ ...thief, roster: mac.roster }, { ...thief, roster: mac.roster }, 0)
    expect(m.names([m.genesis, forged])).toEqual(['mac'])
  })

  it('takes one device per environment', () => {
    const m = mesh(mac)
    expect(m.names([m.genesis, m.entry(mac, { ...thief, name: 'mac' }, 2)])).toEqual(['mac'])
  })
})
