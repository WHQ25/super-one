import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js'
import { aesGcm, ed25519Key, x25519Key } from './crypto-backend'
import { SecureChannel, SecureChannelError } from './secure-channel'

export const MESH_CHANNEL_LABEL = 'superone-channel/v2'
const IV_BYTES = 12
const SAFE_ID = /^[A-Za-z0-9._:-]+$/
const HEX_64 = /^[0-9a-fA-F]{64}$/
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export type MeshReadyStatus = 'ok' | 'suspended' | 'paused' | 'removed' | 'unknown_member'

export interface MeshChannelReady {
  type: 'channel_ready'
  status: MeshReadyStatus
  rosterHead?: string
  removal?: unknown
  roster?: unknown[]
}

export interface MeshClientDecision {
  status: MeshReadyStatus
  rosterHead?: string
  roster?: unknown[]
  removal?: unknown
  fingerprint?: string
  /** The mesh the client came for; never sent to the client. */
  meshId?: string
  /** The admitted member's roster name; never sent to the client. */
  name?: string
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function zeros(bytes: Uint8Array): boolean {
  return bytes.length === 0 || bytes.every((byte) => byte === 0)
}

function parseHex32(value: unknown, message: string): Uint8Array {
  if (typeof value !== 'string' || !HEX_64.test(value)) {
    throw new SecureChannelError('channel_protocol', message)
  }
  return hexToBytes(value)
}

function validateChannelId(value: unknown, message: string): string {
  if (typeof value !== 'string' || !value || !SAFE_ID.test(value)) {
    throw new SecureChannelError('channel_protocol', message)
  }
  return value
}

function sharedSecret(secret: Uint8Array, peer: Uint8Array): Uint8Array {
  if (peer.length !== 32 || zeros(peer)) {
    throw new SecureChannelError('channel_auth_failed', 'all-zero shared secret')
  }
  let shared: Uint8Array
  try {
    shared = x25519Key().sharedSecret(secret, peer)
  } catch {
    throw new SecureChannelError('channel_auth_failed', 'all-zero shared secret')
  }
  if (shared.length !== 32 || zeros(shared)) {
    throw new SecureChannelError('channel_auth_failed', 'all-zero shared secret')
  }
  return shared
}

export function meshTranscriptHash(
  meshId: string,
  to: string,
  nonceC: Uint8Array,
  ephC: Uint8Array,
  nonceS: Uint8Array,
  ephS: Uint8Array,
): Uint8Array {
  return sha256(concat(encoder.encode(`${MESH_CHANNEL_LABEL}|${meshId}|${to}|`), nonceC, ephC, nonceS, ephS))
}

function domainMessage(role: 'server' | 'client', transcript: Uint8Array): Uint8Array {
  return concat(encoder.encode(`${MESH_CHANNEL_LABEL}|${role}|`), transcript)
}

export function deriveMeshChannelKeys(shared: Uint8Array, nonceC: Uint8Array, nonceS: Uint8Array, transcript: Uint8Array) {
  const salt = concat(nonceC, nonceS)
  const hex = bytesToHex(transcript)
  const key = (name: string) => hkdf(sha256, shared, salt, encoder.encode(`${MESH_CHANNEL_LABEL}|${name}|${hex}`), 32)
  return { hsS2c: key('hs-s2c'), hsC2s: key('hs-c2s'), s2c: key('s2c'), c2s: key('c2s') }
}

function sealBlob(key: Uint8Array, value: unknown, aad: Uint8Array, iv: Uint8Array): string {
  const sealed = aesGcm().seal(key, iv, encoder.encode(JSON.stringify(value)), aad)
  return bytesToHex(concat(iv, sealed))
}

function openBlob(key: Uint8Array, hex: string, aad: Uint8Array): unknown {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new SecureChannelError('channel_decrypt', 'handshake blob is not valid hex')
  }
  const raw = hexToBytes(hex)
  if (raw.length < IV_BYTES + 16) throw new SecureChannelError('channel_decrypt', 'handshake blob too short')
  let plain: Uint8Array
  try {
    plain = aesGcm().open(key, raw.subarray(0, IV_BYTES), raw.subarray(IV_BYTES), aad)
  } catch {
    throw new SecureChannelError('channel_auth_failed', 'handshake blob failed authentication')
  }
  return JSON.parse(decoder.decode(plain))
}

function readHello(raw: unknown): { meshId: string; to: string; nonce: Uint8Array; eph: Uint8Array } {
  const msg = raw as { v?: unknown; meshId?: unknown; to?: unknown; nonce?: unknown; eph?: unknown }
  if (!msg || msg.v !== 2) {
    throw new SecureChannelError('channel_protocol', 'mesh hello is not version 2')
  }
  const meshId = validateChannelId(msg.meshId, 'mesh hello is missing a valid meshId')
  const to = validateChannelId(msg.to, 'mesh hello is missing a valid target')
  const nonce = parseHex32(msg.nonce, 'mesh hello is missing a 32-byte nonce')
  const eph = parseHex32(msg.eph, 'mesh hello is missing a 32-byte ephemeral key')
  return { meshId, to, nonce, eph }
}

export interface MeshChannelCredential {
  v: 2
  meshId: string
  to: string
  serverPublicKey: Uint8Array
  clientPrivateKey: Uint8Array
  chain: unknown[]
  rosterHead?: string
  roster?: unknown[]
  verifyRemoval?: (removal: unknown) => boolean
  onServerRoster?: (roster: unknown[], rosterHead?: string) => void
  onRemoved?: (removal: unknown) => void
  /** The member admitted this device with the credential. */
  onAccepted?: () => void
}

export interface MeshHello {
  v: 2
  meshId: string
  to: string
  nonce: string
  eph: string
  rosterHead?: string
}

export function startMeshClientHandshake(input: {
  meshId: string
  to: string
  serverPublicKey: Uint8Array
  clientPrivateKey: Uint8Array
  chain: unknown[]
  rosterHead?: string
  nonce?: Uint8Array
  ephSecret?: Uint8Array
}): {
  hello: MeshHello
  finish(challenge: unknown, iv?: Uint8Array): { proof: { v: 2; sealed: string }; channel: SecureChannel }
} {
  validateChannelId(input.meshId, 'invalid meshId')
  validateChannelId(input.to, 'invalid target')
  const nonce = input.nonce ?? crypto.getRandomValues(new Uint8Array(32))
  if (nonce.length !== 32) throw new SecureChannelError('channel_protocol', 'client nonce must be 32 bytes')
  const eph = input.ephSecret ? { secretKey: input.ephSecret, publicKey: x25519Key().getPublicKey(input.ephSecret) } : x25519Key().keygen()
  const hello: MeshHello = {
    v: 2,
    meshId: input.meshId,
    to: input.to,
    nonce: bytesToHex(nonce),
    eph: bytesToHex(eph.publicKey),
    ...(input.rosterHead ? { rosterHead: input.rosterHead } : {}),
  }
  return {
    hello,
    finish(challenge, iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))) {
      const msg = challenge as { v?: unknown; nonce?: unknown; eph?: unknown; sealed?: unknown }
      if (!msg || msg.v !== 2 || typeof msg.sealed !== 'string') {
        throw new SecureChannelError('channel_protocol', 'mesh challenge is not version 2')
      }
      const nonceS = parseHex32(msg.nonce, 'mesh challenge is missing a 32-byte nonce')
      const ephS = parseHex32(msg.eph, 'mesh challenge is missing a 32-byte ephemeral key')
      const shared = sharedSecret(eph.secretKey, ephS)
      const transcript = meshTranscriptHash(input.meshId, input.to, nonce, eph.publicKey, nonceS, ephS)
      const keys = deriveMeshChannelKeys(shared, nonce, nonceS, transcript)
      const opened = openBlob(keys.hsS2c, msg.sealed, transcript) as { sig?: unknown }
      const sigHex = typeof opened?.sig === 'string' && /^[0-9a-fA-F]{128}$/.test(opened.sig) ? opened.sig : ''
      const signature = sigHex ? hexToBytes(sigHex) : new Uint8Array()
      const serverMessage = domainMessage('server', transcript)
      let verified = false
      try {
        verified = signature.length === 64 && input.serverPublicKey.length === 32
          && ed25519Key().verify(signature, serverMessage, input.serverPublicKey)
      } catch {
        verified = false
      }
      if (!verified) {
        throw new SecureChannelError('channel_auth_failed', 'server signature does not match')
      }
      const clientSig = ed25519Key().sign(domainMessage('client', transcript), input.clientPrivateKey)
      return {
        proof: { v: 2, sealed: sealBlob(keys.hsC2s, { chain: input.chain, sig: bytesToHex(clientSig) }, transcript, iv) },
        channel: new SecureChannel(keys.c2s, keys.s2c, MESH_CHANNEL_LABEL),
      }
    },
  }
}

export function acceptMeshClientHello(input: {
  hello: unknown
  serverPrivateKey: Uint8Array
  expectedTo?: string
  expectedMeshId?: string
  seenNonce?: (nonceHex: string) => boolean
  nonce?: Uint8Array
  ephSecret?: Uint8Array
  decide: (proof: { chain: unknown[]; sig: string; clientMessage: Uint8Array; meshId: string; to: string }) => MeshClientDecision
  signDomain?: 'server' | 'client'
}): {
  challenge: { v: 2; nonce: string; eph: string; sealed: string }
  finish(proof: unknown): { channel: SecureChannel; readyFrame: Uint8Array; decision: MeshClientDecision }
} {
  const hello = readHello(input.hello)
  if (input.expectedTo && hello.to.toLowerCase() !== input.expectedTo.toLowerCase()) {
    throw new SecureChannelError('channel_auth_failed', 'mesh hello target does not match this member')
  }
  if (input.expectedMeshId && hello.meshId.toLowerCase() !== input.expectedMeshId.toLowerCase()) {
    throw new SecureChannelError('channel_auth_failed', 'mesh hello meshId does not match this mesh')
  }
  if (input.seenNonce?.(bytesToHex(hello.nonce))) {
    throw new SecureChannelError('channel_replay', 'replayed hello')
  }
  const nonceS = input.nonce ?? crypto.getRandomValues(new Uint8Array(32))
  const eph = input.ephSecret ? { secretKey: input.ephSecret, publicKey: x25519Key().getPublicKey(input.ephSecret) } : x25519Key().keygen()
  const shared = sharedSecret(eph.secretKey, hello.eph)
  const transcript = meshTranscriptHash(hello.meshId, hello.to, hello.nonce, hello.eph, nonceS, eph.publicKey)
  const keys = deriveMeshChannelKeys(shared, hello.nonce, nonceS, transcript)
  const serverSig = ed25519Key().sign(domainMessage(input.signDomain ?? 'server', transcript), input.serverPrivateKey)
  const challengeIv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  return {
    challenge: {
      v: 2,
      nonce: bytesToHex(nonceS),
      eph: bytesToHex(eph.publicKey),
      sealed: sealBlob(keys.hsS2c, { sig: bytesToHex(serverSig) }, transcript, challengeIv),
    },
    finish(rawProof) {
      const proofMsg = rawProof as { v?: unknown; sealed?: unknown }
      if (!proofMsg || proofMsg.v !== 2 || typeof proofMsg.sealed !== 'string') {
        throw new SecureChannelError('channel_protocol', 'mesh proof is not version 2')
      }
      const opened = openBlob(keys.hsC2s, proofMsg.sealed, transcript) as { chain?: unknown[]; sig?: string }
      const decision = input.decide({
        chain: Array.isArray(opened?.chain) ? opened.chain : [],
        sig: typeof opened?.sig === 'string' ? opened.sig : '',
        clientMessage: domainMessage('client', transcript),
        meshId: hello.meshId,
        to: hello.to,
      })
      const channel = new SecureChannel(keys.s2c, keys.c2s, MESH_CHANNEL_LABEL)
      const remoteHead = rosterHeadOf(input.hello)
      const sendRoster = rosterExchange({
        status: decision.status,
        localHash: decision.rosterHead ?? '',
        remoteHash: remoteHead,
      }).send
      const ready = readyPayload(decision, sendRoster)
      return { channel, readyFrame: channel.seal(ready), decision }
    },
  }
}

function rosterHeadOf(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const head = (raw as { rosterHead?: unknown }).rosterHead
  return typeof head === 'string' ? head : undefined
}

function readyPayload(decision: MeshClientDecision, includeRoster: boolean): MeshChannelReady {
  return {
    type: 'channel_ready',
    status: decision.status,
    ...(decision.rosterHead ? { rosterHead: decision.rosterHead } : {}),
    ...(decision.status === 'removed' && decision.removal ? { removal: decision.removal } : {}),
    ...(includeRoster && decision.roster ? { roster: decision.roster } : {}),
  }
}

export function handleChannelReady(
  ready: MeshChannelReady,
  verifyRemoval: (removal: unknown) => boolean,
): { giveUp: boolean; sendRoster: boolean; acceptRoster: boolean } {
  if (ready.status === 'removed') {
    return { giveUp: Boolean(ready.removal && verifyRemoval(ready.removal)), sendRoster: false, acceptRoster: false }
  }
  if (ready.status === 'unknown_member') return { giveUp: false, sendRoster: true, acceptRoster: false }
  if (ready.status === 'ok') return { giveUp: false, sendRoster: false, acceptRoster: true }
  return { giveUp: false, sendRoster: false, acceptRoster: false }
}

export function rosterExchange(input: { status: MeshReadyStatus; localHash: string; remoteHash?: string }): { send: boolean } {
  if (input.status !== 'ok') return { send: false }
  return { send: input.localHash !== input.remoteHash }
}
