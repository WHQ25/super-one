import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCliMeshJoinCommand,
  buildMeshInviteUrl,
  parseMeshJoinInput,
} from './desktop-mesh-admit'
import { readMeshDisabledCapabilities, writeMeshDisabledCapabilities } from './mesh-preferences'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-mesh-admit-'))
  dirs.push(dir)
  return dir
}

describe('desktop-mesh-admit and mesh-preferences', () => {
  it('builds and parses mesh invite URLs and CLI join commands', () => {
    const invite = buildMeshInviteUrl({
      relayUrl: 'wss://relay.superone.dev',
      channelId: 'room-1',
      tempKeyHex: 'ab'.repeat(32),
      meshId: '11'.repeat(32),
      to: '11'.repeat(32),
      serverPublicKeyHex: '22'.repeat(32),
      code: '482910',
    })
    const parsed = parseMeshJoinInput({ inviteUrl: invite })
    expect(parsed).toEqual({
      relayUrl: 'wss://relay.superone.dev',
      channelId: 'room-1',
      tempKeyHex: 'ab'.repeat(32),
      meshId: '11'.repeat(32),
      code: '482910',
    })
    const cli = buildCliMeshJoinCommand(parsed)
    expect(cli).toContain('superone mesh join --relay wss://relay.superone.dev')
    expect(cli).toContain('--room room-1')
    expect(cli).toContain('--code 482910')
  })

  it('persists valid disabled capabilities in mesh-preferences.json', () => {
    const home = tempHome()
    expect(readMeshDisabledCapabilities(home)).toEqual([])
    const saved = writeMeshDisabledCapabilities(home, ['computer', 'browser', 'invalid.cap', 'browser'])
    expect(saved).toEqual(['computer', 'browser'])
    expect(readMeshDisabledCapabilities(home)).toEqual(['computer', 'browser'])
  })
})
