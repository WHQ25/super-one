import { createDecipheriv, createHash, hkdfSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { setCryptoBackend } from './crypto-backend'
import {
  acceptMeshClientHello,
  deriveMeshChannelKeys,
  handleChannelReady,
  meshTranscriptHash,
  rosterExchange,
  startMeshClientHandshake,
  MESH_CHANNEL_LABEL,
} from './mesh-channel'
import { nodeChannelCrypto } from './node-crypto'
import { openChannelBytes, SecureChannelError } from './secure-channel'

const vectors = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/secure-channel-vectors.json'), 'utf8')) as {
  v2: {
    meshId: string
    to: string
    nonceCHex: string
    nonceSHex: string
    ephSecretCHex: string
    ephSecretSHex: string
    edSecretCHex: string
    edSecretSHex: string
    ephCHex: string
    ephSHex: string
    sharedHex: string
    transcriptHex: string
    hsS2cHex: string
    hsC2sHex: string
    s2cHex: string
    c2sHex: string
    serverPublicHex: string
    clientPublicHex: string
    serverSigHex: string
    clientSigHex: string
    proofIvHex: string
    proofSealedHex: string
    frameHex: string
    framePayload: { type: string; status: string; rosterHead: string }
  }
}
const v2 = vectors.v2
const text = new TextEncoder()

function hex(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, 'hex'))
}

function nodeKeys() {
  const nonceC = hex(v2.nonceCHex)
  const nonceS = hex(v2.nonceSHex)
  const shared = hex(v2.sharedHex)
  const transcript = hex(v2.transcriptHex)
  const salt = Buffer.concat([Buffer.from(nonceC), Buffer.from(nonceS)])
  const key = (name: string) => Buffer.from(hkdfSync('sha256', shared, salt, text.encode(`${MESH_CHANNEL_LABEL}|${name}|${v2.transcriptHex}`), 32))
  return { key }
}

function openNodeFrame(keyHex: string, frame: Uint8Array, aad: Uint8Array): { seq: bigint; json: unknown } {
  const raw = Buffer.from(frame)
  const iv = raw.subarray(0, 12)
  const sealed = raw.subarray(12)
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv)
  decipher.setAAD(aad)
  decipher.setAuthTag(sealed.subarray(sealed.length - 16))
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()])
  return { seq: plain.readBigUint64BE(0), json: JSON.parse(plain.subarray(8).toString('utf8')) }
}

beforeAll(() => {
  setCryptoBackend(nodeChannelCrypto())
})

describe('mesh channel v2', () => {
  it('matches the node:crypto golden vector and refuses a v1 frame label', () => {
    const transcript = createHash('sha256')
      .update(Buffer.concat([
        Buffer.from(`${MESH_CHANNEL_LABEL}|${v2.meshId}|${v2.to}|`, 'utf8'),
        Buffer.from(v2.nonceCHex, 'hex'),
        Buffer.from(v2.ephCHex, 'hex'),
        Buffer.from(v2.nonceSHex, 'hex'),
        Buffer.from(v2.ephSHex, 'hex'),
      ]))
      .digest('hex')
    expect(transcript).toBe(v2.transcriptHex)
    const { key } = nodeKeys()
    expect(key('hs-s2c').toString('hex')).toBe(v2.hsS2cHex)
    expect(key('hs-c2s').toString('hex')).toBe(v2.hsC2sHex)
    expect(key('s2c').toString('hex')).toBe(v2.s2cHex)
    expect(key('c2s').toString('hex')).toBe(v2.c2sHex)
    const derived = deriveMeshChannelKeys(hex(v2.sharedHex), hex(v2.nonceCHex), hex(v2.nonceSHex), hex(v2.transcriptHex))
    expect(Buffer.from(derived.s2c).toString('hex')).toBe(v2.s2cHex)
    expect(openNodeFrame(v2.s2cHex, hex(v2.frameHex), text.encode(MESH_CHANNEL_LABEL)).json).toEqual(v2.framePayload)
    expect(() => openNodeFrame(v2.s2cHex, hex(v2.frameHex), text.encode('superone-channel/v1'))).toThrow()
  })

  it('handshakes through the shipped entry points and opens the first frame with node:crypto', () => {
    const chain = [{ meshId: 'other' }]
    const client = startMeshClientHandshake({
      meshId: v2.meshId,
      to: v2.to,
      serverPublicKey: hex(v2.serverPublicHex),
      clientPrivateKey: hex(v2.edSecretCHex),
      chain,
      nonce: hex(v2.nonceCHex),
      ephSecret: hex(v2.ephSecretCHex),
    })
    expect(client.hello).toMatchObject({ v: 2, meshId: v2.meshId, to: v2.to, nonce: v2.nonceCHex, eph: v2.ephCHex })
    const server = acceptMeshClientHello({
      hello: client.hello,
      serverPrivateKey: hex(v2.edSecretSHex),
      nonce: hex(v2.nonceSHex),
      ephSecret: hex(v2.ephSecretSHex),
      decide: (proof) => {
        expect(proof.sig).toBe(v2.clientSigHex)
        expect(proof.chain).toEqual(chain)
        return { status: 'ok', rosterHead: 'abc', roster: [{ key: 'member' }] }
      },
    })
    expect(server.challenge.eph).toBe(v2.ephSHex)
    const finished = client.finish(server.challenge, hex(v2.proofIvHex))
    expect(finished.proof.sealed).toBe(v2.proofSealedHex)
    const accepted = server.finish(finished.proof)
    const ready = finished.channel.open(accepted.readyFrame) as { type: string; status: string; roster: unknown[] }
    expect(ready).toEqual({ type: 'channel_ready', status: 'ok', rosterHead: 'abc', roster: [{ key: 'member' }] })
    expect(openNodeFrame(v2.s2cHex, accepted.readyFrame, text.encode(MESH_CHANNEL_LABEL)).json).toEqual(ready)
    expect(() => openChannelBytes(hex(v2.s2cHex), accepted.readyFrame, text.encode('superone-channel/v1'))).toThrow(SecureChannelError)
    expect(accepted.channel.open(finished.channel.seal({ type: 'ping' }))).toEqual({ type: 'ping' })
    expect(meshTranscriptHash(v2.meshId, v2.to, hex(v2.nonceCHex), hex(v2.ephCHex), hex(v2.nonceSHex), hex(v2.ephSHex)))
      .toEqual(hex(v2.transcriptHex))
  })

  it('refuses a wrong server key, a replay, a tampered ephemeral, an all-zero share, and a reflected signature', () => {
    const input = {
      meshId: v2.meshId,
      to: v2.to,
      serverPublicKey: hex(v2.serverPublicHex),
      clientPrivateKey: hex(v2.edSecretCHex),
      chain: [] as unknown[],
      nonce: hex(v2.nonceCHex),
      ephSecret: hex(v2.ephSecretCHex),
    }
    const client = startMeshClientHandshake(input)
    const server = acceptMeshClientHello({
      hello: client.hello,
      serverPrivateKey: hex(v2.edSecretSHex),
      nonce: hex(v2.nonceSHex),
      ephSecret: hex(v2.ephSecretSHex),
      decide: () => ({ status: 'ok' }),
    })
    const wrong = startMeshClientHandshake({ ...input, serverPublicKey: hex(v2.clientPublicHex) })
    expect(() => wrong.finish(server.challenge)).toThrow(/server signature does not match/)

    const seen = new Set<string>()
    const first = acceptMeshClientHello({
      hello: client.hello,
      serverPrivateKey: hex(v2.edSecretSHex),
      ephSecret: hex(v2.ephSecretSHex),
      seenNonce: (nonce) => seen.has(nonce),
      decide: () => ({ status: 'ok' }),
    })
    seen.add(client.hello.nonce)
    expect(() => acceptMeshClientHello({
      hello: client.hello,
      serverPrivateKey: hex(v2.edSecretSHex),
      seenNonce: (nonce) => seen.has(nonce),
      decide: () => ({ status: 'ok' }),
    })).toThrow(/replayed hello/)
    void first

    const tampered = { ...client.hello, eph: v2.ephSHex }
    const tamperedServer = acceptMeshClientHello({
      hello: tampered,
      serverPrivateKey: hex(v2.edSecretSHex),
      ephSecret: hex(v2.ephSecretSHex),
      decide: () => ({ status: 'ok' }),
    })
    expect(() => client.finish(tamperedServer.challenge)).toThrow(/handshake blob failed authentication/)

    expect(() => acceptMeshClientHello({
      hello: { ...client.hello, eph: '00'.repeat(32) },
      serverPrivateKey: hex(v2.edSecretSHex),
      decide: () => ({ status: 'ok' }),
    })).toThrow(/all-zero shared secret/)

    const reflected = acceptMeshClientHello({
      hello: client.hello,
      serverPrivateKey: hex(v2.edSecretSHex),
      ephSecret: hex(v2.ephSecretSHex),
      signDomain: 'client',
      decide: () => ({ status: 'ok' }),
    })
    expect(() => client.finish(reflected.challenge)).toThrow(/server signature does not match/)
  })

  it('handles every ready status and sends a roster only to an accepted peer whose hash differs', () => {
    const removal = { typ: 'removal', key: 'member' }
    expect(handleChannelReady({ type: 'channel_ready', status: 'removed', removal }, () => true)).toEqual({
      giveUp: true, sendRoster: false, acceptRoster: false,
    })
    expect(handleChannelReady({ type: 'channel_ready', status: 'removed', removal }, () => false).giveUp).toBe(false)
    expect(handleChannelReady({ type: 'channel_ready', status: 'removed' }, () => true).giveUp).toBe(false)
    expect(handleChannelReady({ type: 'channel_ready', status: 'unknown_member' }, () => false)).toEqual({
      giveUp: false, sendRoster: true, acceptRoster: false,
    })
    expect(handleChannelReady({ type: 'channel_ready', status: 'ok' }, () => false).acceptRoster).toBe(true)
    expect(handleChannelReady({ type: 'channel_ready', status: 'suspended' }, () => false)).toEqual({
      giveUp: false, sendRoster: false, acceptRoster: false,
    })
    expect(handleChannelReady({ type: 'channel_ready', status: 'paused' }, () => false).giveUp).toBe(false)
    expect(rosterExchange({ status: 'ok', localHash: 'a', remoteHash: 'b' })).toEqual({ send: true })
    expect(rosterExchange({ status: 'ok', localHash: 'a', remoteHash: 'a' }).send).toBe(false)
    expect(rosterExchange({ status: 'removed', localHash: 'a', remoteHash: 'b' }).send).toBe(false)
    expect(rosterExchange({ status: 'unknown_member', localHash: 'a' }).send).toBe(false)

    for (const status of ['unknown_member', 'removed', 'suspended', 'paused'] as const) {
      const client = startMeshClientHandshake({
        meshId: v2.meshId,
        to: v2.to,
        serverPublicKey: hex(v2.serverPublicHex),
        clientPrivateKey: hex(v2.edSecretCHex),
        chain: [{ meshId: 'elsewhere' }],
      })
      const server = acceptMeshClientHello({
        hello: client.hello,
        serverPrivateKey: hex(v2.edSecretSHex),
        decide: () => status === 'removed'
          ? { status, removal }
          : { status, roster: [{ key: 'secret' }], rosterHead: 'head' },
      })
      const proof = client.finish(server.challenge)
      const done = server.finish(proof.proof)
      const opened = proof.channel.open(done.readyFrame) as { status: string; roster?: unknown; removal?: unknown }
      expect(opened.status).toBe(status)
      expect(opened.roster).toBeUndefined()
      if (status === 'removed') expect(opened.removal).toEqual(removal)
    }
  })
})
