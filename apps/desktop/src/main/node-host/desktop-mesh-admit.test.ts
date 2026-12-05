import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCliMeshJoinCommand,
  buildMeshInviteUrl,
  parseMeshJoinInput,
} from './desktop-mesh-admit'
import { readMeshDisabledCapabilities, writeMeshDisabledCapabilities } from '@superone/runtime/mesh/local-limits'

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
    const cli = buildCliMeshJoinCommand(parsed, {
      remoteExec: '/home/me/.npm/bin/superone',
      remoteNodeHome: '/home/me/.superone/node',
      nodeBinDir: '/opt/node/bin',
      name: "Bob's box",
    })
    expect(cli).toBe(
      'export PATH=/opt/node/bin:$PATH && /home/me/.npm/bin/superone mesh join'
      + ` --relay wss://relay.superone.dev --room room-1 --temp-key ${'ab'.repeat(32)} --mesh-id ${'11'.repeat(32)}`
      + " --code 482910 --home /home/me/.superone/node --name 'Bob'\\''s box'",
    )
  })

  it('leaves the code out of a shareable link and takes it from the joining desktop', () => {
    const link = buildMeshInviteUrl({
      relayUrl: 'wss://relay.superone.dev',
      channelId: 'room-1',
      tempKeyHex: 'ab'.repeat(32),
      meshId: '11'.repeat(32),
      to: '11'.repeat(32),
      serverPublicKeyHex: '22'.repeat(32),
    })
    expect(link).not.toContain('code=')
    expect(() => parseMeshJoinInput({ inviteUrl: link })).toThrow(/six digits/)
    expect(parseMeshJoinInput({ inviteUrl: link, code: '482910' }).code).toBe('482910')
  })

  it('persists valid disabled capabilities in mesh-preferences.json', () => {
    const home = tempHome()
    expect(readMeshDisabledCapabilities(home)).toEqual([])
    const saved = writeMeshDisabledCapabilities(home, ['computer', 'browser', 'invalid.cap', 'browser'])
    expect(saved).toEqual(['computer', 'browser'])
    expect(readMeshDisabledCapabilities(home)).toEqual(['computer', 'browser'])
  })
})
