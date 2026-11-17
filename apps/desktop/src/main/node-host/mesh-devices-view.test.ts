import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateEd25519KeyPair } from '@superone/runtime/crypto/crypto-util'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { addMeshMember, createMesh } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { readMeshDevicesView } from './mesh-devices-view'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-devices-view-'))
  homes.push(dir)
  return dir
}

describe('readMeshDevicesView', () => {
  it('lists only this device when the home is not in a mesh', () => {
    const view = readMeshDevicesView(home(), 'Studio')
    expect(view.roster).toEqual([])
    expect(view.grants).toEqual([])
    expect(view.dictation).toEqual([
      { id: 'local', name: 'Studio', kind: 'local', available: true },
    ])
  })

  it('marks a member unavailable until that member grants speech.transcribe', () => {
    const nodeHome = home()
    createMesh(nodeHome, { name: 'Studio', kind: 'desktop' })
    const identity = loadOrCreateIdentity(nodeHome)
    const member = generateEd25519KeyPair()
    addMeshMember(nodeHome, {
      key: member.fingerprint,
      publicKey: member.publicKeyRaw.toString('hex'),
      environmentId: 'env-phone',
      name: 'Phone',
      kind: 'phone',
    })
    const before = readMeshDevicesView(nodeHome, 'Studio')
    expect(before.roster.map((device) => device.name)).toEqual(['Studio', 'Phone'])
    expect(before.dictation).toEqual([
      { id: 'local', name: 'Studio', kind: 'local', available: true },
      { id: 'env-phone', name: 'Phone', kind: 'member', available: false, reason: 'grant removed' },
    ])

    const db = openNodeDatabase(`${nodeHome}/state.sqlite`)
    db.prepare(
      `INSERT INTO capability_grants (member_fingerprint, origin_member, capability_id, scope_json, written_by) VALUES (?, ?, 'speech.transcribe', NULL, 'admin')`,
    ).run(identity.publicKeyFingerprint, member.fingerprint)
    db.close()
    const granted = readMeshDevicesView(nodeHome, 'Studio')
    expect(granted.dictation).toContainEqual({
      id: 'env-phone', name: 'Phone', kind: 'member', available: true,
    })
  })
})
