import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))

import { producerDir } from '../media-output-paths'
import { markZoneOwner, readZoneOwner } from './zone-owner'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zone-owner-mesh-'))
  state.userData = root
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('zone owner and provider directories', () => {
  it('refuses to overwrite a marker that names anyone else, local included', () => {
    markZoneOwner('shared', 'host-a')
    expect(() => markZoneOwner('shared', 'host-b')).toThrow(/zone owner is host-a/)
    expect(readZoneOwner('shared')).toBe('host-a')

    markZoneOwner('local-session', null)
    expect(readZoneOwner('local-session')).toBeNull()
    expect(() => markZoneOwner('local-session', 'remote-caller')).toThrow(/zone owner is local/)
    expect(readZoneOwner('local-session')).toBeNull()
  })

  it('lands two providers of one file name in different directories', () => {
    const left = join(producerDir('s1', 'download', 'prov-a'), 'log.txt')
    const right = join(producerDir('s1', 'download', 'prov-b'), 'log.txt')
    expect(left).not.toBe(right)
    expect(left.endsWith('/download/prov-a/log.txt') || left.endsWith('\\download\\prov-a\\log.txt')).toBe(true)
    expect(right.endsWith('/download/prov-b/log.txt') || right.endsWith('\\download\\prov-b\\log.txt')).toBe(true)
  })
})