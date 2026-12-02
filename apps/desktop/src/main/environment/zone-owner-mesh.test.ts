import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))

import { producerDir } from '../media/media-output-paths'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { markZoneOwner, readZoneOwner } from './zone-owner'

function activeMesh(enabled: boolean, inMesh: boolean): void {
  setActiveMeshDomain({ nodeHome: root, memberFingerprint: 'self', experimentalMeshEnabled: () => enabled, inMesh: () => inMesh })
}

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zone-owner-mesh-'))
  state.userData = root
})
afterEach(() => {
  setActiveMeshDomain(null)
  rmSync(root, { recursive: true, force: true })
})

describe('zone owner and provider directories', () => {
  it('refuses to overwrite a marker that names anyone else, local included', () => {
    activeMesh(true, true)
    markZoneOwner('shared', 'host-a')
    expect(() => markZoneOwner('shared', 'host-b')).toThrow(/zone owner is host-a/)
    expect(readZoneOwner('shared')).toBe('host-a')

    markZoneOwner('local-session', null)
    expect(readZoneOwner('local-session')).toBeNull()
    expect(() => markZoneOwner('local-session', 'remote-caller')).toThrow(/zone owner is local/)
    expect(readZoneOwner('local-session')).toBeNull()
  })

  it('overwrites a marker with a new node id when the mesh is off or this desktop is not in one', () => {
    for (const [enabled, inMesh] of [[false, false], [false, true], [true, false]] as const) {
      activeMesh(enabled, inMesh)
      const session = `s-${enabled}-${inMesh}`
      markZoneOwner(session, 'conn-old')
      expect(() => markZoneOwner(session, 'conn-repaired')).not.toThrow()
      expect(readZoneOwner(session)).toBe('conn-repaired')

      markZoneOwner(`${session}-local`, null)
      expect(() => markZoneOwner(`${session}-local`, 'conn-node')).not.toThrow()
      expect(readZoneOwner(`${session}-local`)).toBe('conn-node')
      markZoneOwner(`${session}-local`, null)
      expect(readZoneOwner(`${session}-local`)).toBe('conn-node')
    }
  })

  it('lands two providers of one file name in different directories', () => {
    const left = join(producerDir('s1', 'download', 'prov-a'), 'log.txt')
    const right = join(producerDir('s1', 'download', 'prov-b'), 'log.txt')
    expect(left).not.toBe(right)
    expect(left.endsWith('/download/prov-a/log.txt') || left.endsWith('\\download\\prov-a\\log.txt')).toBe(true)
    expect(right.endsWith('/download/prov-b/log.txt') || right.endsWith('\\download\\prov-b\\log.txt')).toBe(true)
  })
})