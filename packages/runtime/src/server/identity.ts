import { existsSync, readFileSync, rmSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import { createPublicKey, randomBytes } from 'node:crypto'
import {
  fingerprintPublicKeyPem,
  generateEd25519KeyPair,
  loadPrivateKey,
  publicKeyToRaw,
  sha256Hex,
  type Ed25519KeyPair,
} from '../crypto/crypto-util'
import { nodeIdentityPaths } from './node-paths'
import { ensurePrivateDir, writeSecretFile } from './secret-file'
import { deviceHome } from '../mesh/homes'

export interface NodeIdentity {
  environmentId: string
  /** Earlier ids of this environment (`ExecutionEnvironmentDescriptor.environmentAliases`). */
  aliases?: string[]
  label: string
  privateKeyPem: string
  publicKeyPem: string
  publicKeyFingerprint: string
  /** Binding derived from host machine identity, Unix UID, and data-dir path. */
  bindingHash: string
  nodeHome: string
  /**
   * True when persisted binding no longer matches this host/UID/data-dir.
   * Node serves only local admin recovery until regenerate/adopt.
   */
  identityConflict: boolean
  persistedBindingHash: string | null
}

export interface IdentityFiles {
  environmentIdPath: string
  instanceKeyPath: string
}

export function computeBindingHash(nodeHome: string): string {
  let uid = 'unknown'
  try {
    uid = String(userInfo().uid)
  } catch {
    /* windows / restricted */
  }
  const host = hostname()
  return sha256Hex(`${host}|${uid}|${nodeHome}`)
}

/** This device's identity. A mesh home answers with the identity of the device it is kept on. */
export function loadOrCreateIdentity(home: string, label?: string): NodeIdentity {
  const nodeHome = deviceHome(home)
  const paths = nodeIdentityPaths(nodeHome)
  ensurePrivateDir(nodeHome)
  ensurePrivateDir(paths.secretsDir)
  ensurePrivateDir(paths.logsDir)

  let environmentId: string
  if (existsSync(paths.environmentId)) {
    environmentId = readFileSync(paths.environmentId, 'utf8').trim()
    if (!environmentId) {
      environmentId = crypto.randomUUID()
      writeSecretFile(paths.environmentId, `${environmentId}\n`)
    }
  } else {
    environmentId = crypto.randomUUID()
    writeSecretFile(paths.environmentId, `${environmentId}\n`)
  }

  let keyPair: Ed25519KeyPair
  if (existsSync(paths.instanceKey)) {
    const privateKeyPem = readFileSync(paths.instanceKey, 'utf8')
    const privateKey = loadPrivateKey(privateKeyPem)
    const publicKey = createPublicKey(privateKey)
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const publicKeyRaw = publicKeyToRaw(publicKey)
    keyPair = {
      privateKeyPem,
      publicKeyPem,
      publicKeyRaw,
      fingerprint: fingerprintPublicKeyPem(publicKeyPem),
    }
  } else {
    keyPair = generateEd25519KeyPair()
    writeSecretFile(paths.instanceKey, keyPair.privateKeyPem)
  }

  const bindingHash = computeBindingHash(nodeHome)
  const bindingPath = join(paths.secretsDir, 'binding-hash')
  let persistedBindingHash: string | null = null
  let identityConflict = false
  if (existsSync(bindingPath)) {
    persistedBindingHash = readFileSync(bindingPath, 'utf8').trim() || null
    if (persistedBindingHash && persistedBindingHash !== bindingHash) {
      identityConflict = true
    }
  } else {
    writeSecretFile(bindingPath, `${bindingHash}\n`)
    persistedBindingHash = bindingHash
  }

  return {
    environmentId,
    label: label || hostname() || 'superone',
    privateKeyPem: keyPair.privateKeyPem,
    publicKeyPem: keyPair.publicKeyPem,
    publicKeyFingerprint: keyPair.fingerprint,
    bindingHash,
    nodeHome,
    identityConflict,
    persistedBindingHash,
  }
}

/**
 * Regenerate identity (new environmentId + key pair) without wiping project data.
 * Used after clone detection / VM restore before network access.
 * Also rewrites binding hash to the current host binding.
 */
export function regenerateIdentity(nodeHome: string, label?: string): NodeIdentity {
  const paths = nodeIdentityPaths(nodeHome)
  ensurePrivateDir(nodeHome)
  ensurePrivateDir(paths.secretsDir)

  const environmentId = crypto.randomUUID()
  writeSecretFile(paths.environmentId, `${environmentId}\n`)

  const keyPair = generateEd25519KeyPair()
  writeSecretFile(paths.instanceKey, keyPair.privateKeyPem)

  const bindingHash = computeBindingHash(nodeHome)
  writeSecretFile(join(paths.secretsDir, 'binding-hash'), `${bindingHash}\n`)
  // A clone must not keep serving the channel secrets of the original node.
  rmSync(paths.channelRoot, { force: true })

  return {
    environmentId,
    label: label || hostname() || 'superone',
    privateKeyPem: keyPair.privateKeyPem,
    publicKeyPem: keyPair.publicKeyPem,
    publicKeyFingerprint: keyPair.fingerprint,
    bindingHash,
    nodeHome,
    identityConflict: false,
    persistedBindingHash: bindingHash,
  }
}

/**
 * Root secret from which the node derives each pairing's channel secret
 * (`deriveIssuedChannelSecret` in `@superone/relay-client/secure-channel`).
 */
export function loadOrCreateChannelRoot(nodeHome: string): string {
  const path = nodeIdentityPaths(nodeHome).channelRoot
  if (existsSync(path)) {
    const existing = readFileSync(path, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(existing)) return existing
  }
  const root = randomBytes(32).toString('hex')
  writeSecretFile(path, `${root}\n`)
  return root
}
