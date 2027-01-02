import { createCipheriv, createDecipheriv } from 'node:crypto'
import { setCryptoBackend, type AesGcm } from '@superone/relay-client'
import { nodeMeshCrypto } from '@superone/relay-client/node-crypto'
import { acceptMeshClientHello, type MeshClientDecision } from '@superone/relay-client/mesh-channel'
import { isMeshChannelHello, LINK_CHANNEL_FRAME, openLinkFrame, sealLinkFrame, type LinkHandshakeInfo, type LinkHeader } from '@superone/relay-client/phone-link'
import { acceptClientHello, type SecureChannel } from '@superone/relay-client/secure-channel'

/**
 * Host half of the phone link (relay-client `phone-link.ts`), shared by the LAN
 * server and the relay connection. A phone proves the secret issued to it at
 * pairing; the host derives that secret from its root and the key id, so a
 * removed device's key id no longer resolves. Format: docs/architecture/relay-crypto.md.
 *
 * Load this module with a dynamic `import()` (or import only its types): the
 * noble crypto it pulls in must not land in the eager main chunk.
 */

const TAG_BYTES = 16

/** OpenSSL AES-GCM for the shared sealing code; pure JS would block Electron main on large frames. */
const nodeAesGcm: AesGcm = {
  seal(key, iv, plaintext, aad) {
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    if (aad) cipher.setAAD(aad)
    const head = cipher.update(plaintext)
    const tail = cipher.final()
    return new Uint8Array(Buffer.concat([head, tail, cipher.getAuthTag()]))
  },
  open(key, iv, sealed, aad) {
    if (sealed.length < TAG_BYTES) throw new Error('ciphertext too short')
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    if (aad) decipher.setAAD(aad)
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES))
    const head = decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES))
    return new Uint8Array(Buffer.concat([head, decipher.final()]))
  },
}
setCryptoBackend({ aesGcm: nodeAesGcm, ...nodeMeshCrypto() })

export { deriveIssuedChannelSecret } from '@superone/relay-client/secure-channel'

/** This module's shape, for holders of the lazily loaded module. */
export type PhoneLinkHost = typeof import('./phone-link-host')

/** A paired phone as the host knows it, resolved from the key id it presents. */
export type PhoneKey = {
  keyId: string
  deviceId: string
  deviceName: string
  secretHex: string
  /** False while this desktop keeps the phone out without unpairing it. */
  enabled: boolean
  /** The mesh a member connected in. */
  meshId?: string
}
export type ResolvePhoneKey = (keyId: string) => PhoneKey | null

/**
 * The pairing a channel was opened under still stands: its key id resolves to
 * the same device and secret. Checked when the handshake completes and before
 * each command, so removing a device cuts it off even mid-handshake.
 */
export function stillPaired(resolve: ResolvePhoneKey, device: PhoneKey): boolean {
  const live = resolve(device.keyId)
  return live !== null && live.deviceId === device.deviceId && live.secretHex === device.secretHex
}

/**
 * The phone may use its channel now. A switched-off phone is turned away
 * without `kicked`, which would make it forget the pairing.
 */
export function phoneAllowed(resolve: ResolvePhoneKey, device: PhoneKey): boolean {
  return resolve(device.keyId)?.enabled === true
}

/**
 * A mesh member has no pairing secret. It stays only while the acceptor is on,
 * the roster still admits that fingerprint, and the handshake marked it enabled.
 * A pairing key keeps the two separate checks at the call site (kick versus
 * access off).
 */
export function channelDeviceAllowed(resolve: ResolvePhoneKey, device: PhoneKey, mesh?: PhoneMeshAccept): boolean {
  const fingerprint = device.keyId.startsWith('mesh:') ? device.keyId.slice('mesh:'.length) : null
  if (fingerprint) return mesh?.enabled() === true && mesh.admits?.(fingerprint, device.meshId) === true && device.enabled
  return stillPaired(resolve, device) && phoneAllowed(resolve, device)
}

export type ChannelEnvelope = { type: typeof LINK_CHANNEL_FRAME; msg?: unknown; hello?: unknown; data?: unknown }

export type HandshakeStep =
  | { kind: 'challenge'; reply: ChannelEnvelope }
  | { kind: 'established'; channel: SecureChannel; device: PhoneKey; readyFrame?: Uint8Array; decisionStatus?: MeshClientDecision['status'] }
  /** Unknown or revoked key id, or a device presenting another device's key. */
  | { kind: 'rejected'; reason: string }
  /** Malformed or out-of-turn message, or a proof that does not verify. */
  | { kind: 'failed'; reason: string }

export interface PhoneMeshAccept {
  enabled(): boolean
  serverPrivateKey(): Uint8Array
  expectedTo?(): string | undefined
  expectedMeshId?(asked?: string): string | undefined
  seenNonce?(nonceHex: string): boolean
  decide(proof: { chain: unknown[]; sig: string; clientMessage: Uint8Array; meshId?: string; to?: string }): MeshClientDecision
  admits?(fingerprint: string, meshId?: string): boolean
  onAccepted?(decision: MeshClientDecision): void
  onClientRoster?(roster: unknown[]): void
}

export class PhoneHandshake {
  private pending:
    | { kind: 'pairing'; accept: ReturnType<typeof acceptClientHello>; device: PhoneKey }
    | { kind: 'mesh'; finish: (proof: unknown) => { channel: SecureChannel; readyFrame: Uint8Array; decision: MeshClientDecision } }
    | null = null

  constructor(
    private readonly resolve: ResolvePhoneKey,
    private readonly expectedDeviceId?: string,
    private readonly mesh?: PhoneMeshAccept,
  ) {}

  get pendingDeviceId(): string | null {
    return this.pending?.kind === 'pairing' ? this.pending.device.deviceId : null
  }

  step(envelope: ChannelEnvelope): HandshakeStep {
    const msg = envelope.msg as { type?: unknown; v?: unknown } | undefined
    if (isMeshChannelHello(msg)) {
      this.pending = null
      if (!this.mesh?.enabled()) return { kind: 'failed', reason: 'mesh channel is off' }
      try {
        const expectedTo = this.mesh.expectedTo?.()
        const asked = (msg as { meshId?: unknown }).meshId
        const expectedMeshId = this.mesh.expectedMeshId?.(typeof asked === 'string' ? asked : undefined)
        const accepted = acceptMeshClientHello({
          hello: msg,
          serverPrivateKey: this.mesh.serverPrivateKey(),
          ...(expectedTo ? { expectedTo } : {}),
          ...(expectedMeshId ? { expectedMeshId } : {}),
          seenNonce: this.mesh.seenNonce,
          decide: (proof) => this.mesh!.decide(proof),
        })
        this.pending = { kind: 'mesh', finish: accepted.finish }
        return { kind: 'challenge', reply: { type: LINK_CHANNEL_FRAME, msg: accepted.challenge, hello: (msg as { nonce?: unknown }).nonce } }
      } catch (err) {
        return { kind: 'failed', reason: err instanceof Error ? err.message : String(err) }
      }
    }
    if (msg?.type === 'channel_hello') {
      this.pending = null
      const found: { device: PhoneKey | null } = { device: null }
      try {
        const accept = acceptClientHello(msg, (keyId) => {
          const device = this.resolve(keyId)
          found.device = device && (this.expectedDeviceId === undefined || device.deviceId === this.expectedDeviceId) ? device : null
          return found.device?.secretHex ?? null
        })
        this.pending = { kind: 'pairing', accept, device: found.device! }
        return { kind: 'challenge', reply: { type: LINK_CHANNEL_FRAME, msg: accept.challenge, hello: (msg as { nonce?: unknown }).nonce } }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        return found.device === null && (err as { code?: string }).code === 'channel_auth_failed'
          ? { kind: 'rejected', reason }
          : { kind: 'failed', reason }
      }
    }
    if (this.pending?.kind === 'mesh' && msg && typeof msg === 'object' && (msg as { v?: unknown }).v === 2) {
      const finish = this.pending.finish
      this.pending = null
      try {
        const result = finish(msg)
        if (result.decision.status === 'ok') this.mesh?.onAccepted?.(result.decision)
        return {
          kind: 'established',
          channel: result.channel,
          readyFrame: result.readyFrame,
          decisionStatus: result.decision.status,
          device: {
            keyId: `mesh:${result.decision.fingerprint ?? 'unknown'}`,
            deviceId: result.decision.fingerprint ?? 'mesh',
            deviceName: result.decision.name || 'Mesh member',
            secretHex: '',
            enabled: result.decision.status === 'ok',
            ...(result.decision.meshId ? { meshId: result.decision.meshId } : {}),
          },
        }
      } catch (err) {
        return { kind: 'failed', reason: err instanceof Error ? err.message : String(err) }
      }
    }
    if (msg?.type === 'channel_proof' && this.pending?.kind === 'pairing') {
      const { accept, device } = this.pending
      this.pending = null
      let channel: SecureChannel
      try {
        channel = accept.finish(msg)
      } catch (err) {
        return { kind: 'failed', reason: err instanceof Error ? err.message : String(err) }
      }
      // The device may have been removed since its hello.
      if (!stillPaired(this.resolve, device)) return { kind: 'rejected', reason: 'pairing removed during the handshake' }
      return { kind: 'established', channel, device }
    }
    return { kind: 'failed', reason: 'unexpected channel message' }
  }
}

/** The host's first sealed frame on a new channel: who it is and where its LAN server answers. */
export function sealHandshake(channel: SecureChannel, info: LinkHandshakeInfo): ChannelEnvelope {
  return { type: LINK_CHANNEL_FRAME, data: sealLinkFrame(channel, { t: 'handshake', ...info }) }
}

export function sealHostFrame(channel: SecureChannel, header: Exclude<LinkHeader, { t: 'handshake' | 'command' }>, framed: Uint8Array): string {
  return sealLinkFrame(channel, header, framed)
}

/** The phone's native protocol frame for its authenticated connection. */
export type PhoneFrame = { kind: 'rpc'; frame: Uint8Array }

/** Open a phone's sealed frame; throws on tampering, replay or a frame a phone does not send. */
export function openPhoneFrame(channel: SecureChannel, data: string): PhoneFrame {
  const { header, payload } = openLinkFrame(channel, data)
  if (header.t !== 'rpc') throw new Error(`expected rpc, got ${header.t}`)
  return { kind: 'rpc', frame: payload }
}

/** Envelope type of a host's protocol frames: forwarded by the relay to its `targets` as sealed. */
export { isMeshChannelHello, PHONE_RPC_ENVELOPE } from '@superone/relay-client/phone-link'
