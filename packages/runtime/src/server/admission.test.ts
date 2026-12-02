import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { generatePairCode, joinPairRoom, newPairRoomKeys } from '@superone/relay-client/pair-room'
import {
  deriveIssuedChannelSecret,
  issueChannelCredential,
  type ChannelCredential,
} from '@superone/relay-client/secure-channel'
import {
  ALL_AUTH_SCOPES,
  builtinToolClass,
  capabilitiesInEverything,
  HOST_ACTION_TOOL_GROUPS,
  type BuiltinToolClass,
  type ExecutionEnvironmentDescriptor,
} from '@superone/shared/environment'
import { HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS } from '@superone/shared/environment/host-action-superone-descriptors'
import { generateEd25519KeyPair, verifyPayload } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import {
  acceptMeshJoin,
  applyAcceptedJoin,
  convertLegacyPairing,
  learnMeshRecords,
  signMeshJoin,
  type MeshJoinBody,
} from '../mesh/admission'
import { startMeshAdmit, startMeshJoin } from '../mesh/join'
import { replaceMeshDocument } from '../mesh/store'
import { readSessionLog, readSessionSeen } from '../mesh/client-state'
import { listCapabilityGrants, replaceCapabilityGrants } from '../mesh/grants'
import { executeSessionHostTool } from '../mesh/host-tools'
import { legacyKeyRefused } from '../mesh/legacy-refusals'
import { meshMemberKeepsListener, nodeHostStaysUp } from '../mesh/listener'
import { pathIsLocalToMember, producerOfPath, recordProducedPath } from '../mesh/produced-path'
import { createMeshChannelAccept } from '../mesh/channel-accept'
import {
  addMeshMember,
  createMesh,
  installMeshDocument,
  meshStatus,
  readMeshDocument,
  removeMeshMember,
} from '../mesh/store'
import { EventLog } from '../session/event-log'
import { createSqliteHostActionStore } from '../session/host-action-store'
import { createSimulatedTurnRunner, SessionRuntime, type LeaseGuard } from '../session/session-runtime'
import { createSqliteSessionStore } from '../session/sqlite-session-store'
import { AuthService, type AuthenticatedClient } from './auth-service'
import { loadOrCreateChannelRoot, loadOrCreateIdentity } from './identity'
import { dispatchRpc } from './rpc-dispatch'
import type { HostRpcContext } from './rpc-context'
import { rpcSurface, startNodeServer, type NodeServerHandle } from './node-server'
import { establishSecureChannel } from './secure-channel-client'

const dirs: string[] = []
const servers: NodeServerHandle[] = []
const sockets: WebSocket[] = []

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  while (servers.length) await servers.pop()?.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempHome(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function meshClient(fingerprint: string, extra: Partial<AuthenticatedClient> = {}): AuthenticatedClient {
  return {
    clientSessionId: 'mesh-session',
    scopes: [...ALL_AUTH_SCOPES],
    devicePublicKeyFingerprint: fingerprint,
    devicePublicKeyPem: 'pem',
    mesh: true,
    meshFingerprint: fingerprint,
    ...extra,
  }
}

function hostContext(nodeHome: string, client: AuthenticatedClient): HostRpcContext {
  return {
    client,
    hooks: { experimentalMeshEnabled: () => true },
    mesh: {
      roster: () => meshStatus(nodeHome),
      sync: () => meshStatus(nodeHome),
      deliverRemoval: () => meshStatus(nodeHome),
      listGrants: () => ({ grants: listCapabilityGrants(nodeHome) }),
      setGrants: (input: unknown) => replaceCapabilityGrants(nodeHome, input),
      grantsFor: (fingerprint: string) => listCapabilityGrants(nodeHome, fingerprint),
      nodeHome,
    },
  } as unknown as HostRpcContext
}

function descriptorContext(nodeHome: string, fingerprint: string, environmentId: string, label: string): HostRpcContext {
  return {
    ...hostContext(nodeHome, meshClient(fingerprint)),
    identity: { environmentId, label, publicKeyFingerprint: fingerprint },
    capabilities: { coldSessionResume: false, turnReattach: false, hostActionV1: false },
    hooks: { experimentalMeshEnabled: () => true, resolveReleaseVersion: () => 'test' },
  } as HostRpcContext
}

function fakePairRoom() {
  const sockets: Record<'desktop' | 'mobile', { onopen: ((ev?: unknown) => void) | null; onmessage: ((ev: { data: string }) => void) | null; onclose: ((ev?: unknown) => void) | null; onerror: ((ev?: unknown) => void) | null; send: (data: string) => void; close: () => void } | null> = { desktop: null, mobile: null }
  const open = (url: string) => {
    const role = new URL(url).searchParams.get('role') === 'mobile' ? 'mobile' : 'desktop'
    let closed = false
    const socket = {
      onopen: null as ((ev?: unknown) => void) | null,
      onmessage: null as ((ev: { data: string }) => void) | null,
      onclose: null as ((ev?: unknown) => void) | null,
      onerror: null as ((ev?: unknown) => void) | null,
      send(data: string) {
        if (!closed) sockets[role === 'desktop' ? 'mobile' : 'desktop']?.onmessage?.({ data })
      },
      close() { closed = true },
    }
    sockets[role] = socket
    return socket
  }
  return { open, sockets }
}

async function rejectedJoin(adminHome: string, meshId: string, codes: { code: string; adminCode: string }): Promise<Error> {
  const keys = newPairRoomKeys()
  const relay = fakePairRoom()
  const admitted = startMeshAdmit(adminHome, {
    relayUrl: 'http://127.0.0.1:9',
    channelId: keys.channelId,
    tempKeyHex: keys.tempKeyHex,
    code: codes.adminCode,
    meshId,
    openSocket: relay.open,
    timeoutMs: 2_000,
  })
  const joined = startMeshJoin(tempHome('superone-room-reject-'), {
    relayUrl: 'http://127.0.0.1:9',
    channelId: keys.channelId,
    tempKeyHex: keys.tempKeyHex,
    code: codes.code,
    meshId,
    openSocket: relay.open,
    timeoutMs: 2_000,
  })
  relay.sockets.desktop?.onopen?.()
  relay.sockets.mobile?.onopen?.()
  const error = await joined.done.then(() => new Error('join should have failed'), (err: unknown) => (err instanceof Error ? err : new Error(String(err))))
  await admitted.done.then(() => undefined, () => undefined)
  return error
}

async function forgedJoin(adminHome: string, meshId: string): Promise<Error> {
  const keys = newPairRoomKeys()
  const code = generatePairCode()
  const relay = fakePairRoom()
  const admitted = startMeshAdmit(adminHome, {
    relayUrl: 'http://127.0.0.1:9',
    channelId: keys.channelId,
    tempKeyHex: keys.tempKeyHex,
    code,
    meshId,
    openSocket: relay.open,
    timeoutMs: 2_000,
  })
  const joiner = generateEd25519KeyPair()
  const body: MeshJoinBody = {
    meshId,
    roomId: keys.channelId,
    code,
    key: joiner.fingerprint,
    publicKey: joiner.publicKeyRaw.toString('hex'),
    name: 'forged',
    kind: 'node',
    environmentId: 'env-forged',
    legacy: [],
  }
  const signature = signMeshJoin(joiner.privateKeyPem, body)
  const forged = signature.slice(0, 8) + (signature[8] === 'A' ? 'B' : 'A') + signature.slice(9)
  const mobile = joinPairRoom<never>({
    relayUrl: 'http://127.0.0.1:9',
    channelId: keys.channelId,
    tempKeyHex: keys.tempKeyHex,
    role: 'mobile',
    openSocket: relay.open,
    timeoutMs: 2_000,
    onOpen: (open) => { open.send('mesh_join', { ...body, signature: forged }) },
    onFrame: (frame, settle) => {
      if (frame.type !== 'mesh_join_rejected') return
      const message = typeof frame.body?.message === 'string' ? frame.body.message : 'join rejected'
      settle({ ok: false, error: new Error(message) })
    },
  })
  relay.sockets.desktop?.onopen?.()
  relay.sockets.mobile?.onopen?.()
  const error = await mobile.done.then(() => new Error('forged join should have failed'), (err: unknown) => (err instanceof Error ? err : new Error(String(err))))
  await admitted.done.then(() => undefined, () => undefined)
  return error
}

function idempotent(ctx: HostRpcContext, key: string): HostRpcContext {
  return {
    ...ctx,
    idempotencyKey: key,
    idempotency: {
      payloadHash: () => 'h',
      runExclusive: <T>(_c: string, _m: string, _k: string, _h: string, execute: () => Promise<T>) => execute(),
    },
  } as HostRpcContext
}

async function handshake(url: string, credential: ChannelCredential) {
  const ws = new WebSocket(url)
  sockets.push(ws)
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  try {
    return await establishSecureChannel(ws, credential, 5_000)
  } finally {
    ws.close()
  }
}

describe('mesh admission', () => {
  it('converts a legacy pairing in one commit and refuses the pairing secret afterwards', async () => {
    setCryptoBackend(nodeChannelCrypto())
    const homeA = tempHome('superone-admit-a-')
    const homeB = tempHome('superone-admit-b-')
    const identityA = loadOrCreateIdentity(homeA, 'owner-a')
    const identityB = loadOrCreateIdentity(homeB, 'owner-b')
    const authA = new AuthService(openNodeDatabase(join(homeA, 'state.sqlite')), identityA)
    const authB = new AuthService(openNodeDatabase(join(homeB, 'state.sqlite')), identityB)
    const rootA = loadOrCreateChannelRoot(homeA)
    const rootB = loadOrCreateChannelRoot(homeB)
    const device = generateEd25519KeyPair()
    const pairingA = authA.createPairingToken()
    const pairingB = authB.createPairingToken()
    const sessionA = authA.exchangePairingToken({ pairingToken: pairingA.token, devicePublicKeyPem: device.publicKeyPem, label: 'phone' })
    const sessionB = authB.exchangePairingToken({ pairingToken: pairingB.token, devicePublicKeyPem: device.publicKeyPem, label: 'phone' })
    const credentialA = issueChannelCredential(rootA, pairingA.tokenId)
    const credentialB = issueChannelCredential(rootB, pairingB.tokenId)
    let meshOnB = true
    const serverA = await startNodeServer({
      identity: identityA,
      auth: authA,
      bindHost: '127.0.0.1',
      bindPort: 0,
      dispatchRpc: async () => ({ result: { ok: true } }),
      createRpcContext: () => ({}) as never,
      onClientDisconnected: () => {},
      verifyDeviceProof: verifyPayload,
      secureChannel: {
        resolveSecret: (keyId) => deriveIssuedChannelSecret(rootA, keyId),
        mesh: createMeshChannelAccept({
          nodeHome: homeA,
          privateKeyPem: identityA.privateKeyPem,
          enabled: () => true,
        }),
      },
    })
    const serverB = await startNodeServer({
      identity: identityB,
      auth: authB,
      bindHost: '127.0.0.1',
      bindPort: 0,
      dispatchRpc: async () => ({ result: { ok: true } }),
      createRpcContext: () => ({}) as never,
      onClientDisconnected: () => {},
      verifyDeviceProof: verifyPayload,
      secureChannel: {
        resolveSecret: (keyId) => deriveIssuedChannelSecret(rootB, keyId),
        mesh: createMeshChannelAccept({
          nodeHome: homeB,
          privateKeyPem: identityB.privateKeyPem,
          enabled: () => meshOnB,
        }),
      },
    })
    servers.push(serverA, serverB)
    const urlA = `${serverA.url.replace(/^http/, 'ws')}/ws`
    const urlB = `${serverB.url.replace(/^http/, 'ws')}/ws`

    expect((await handshake(urlA, credentialA)).ready).toMatchObject({ type: 'channel_ready' })
    expect((await handshake(urlB, credentialB)).ready).toMatchObject({ type: 'channel_ready' })
    expect(deriveIssuedChannelSecret(rootA, pairingA.tokenId)).toBeTruthy()
    expect(deriveIssuedChannelSecret(rootB, pairingB.tokenId)).toBeTruthy()

    createMesh(homeA, { name: 'owner' })
    const db = openNodeDatabase(join(homeA, 'state.sqlite'))
    db.prepare(
      `INSERT INTO sessions (
        session_id, project_id, harness_id, provider_id, status, transcript_json, created_at, updated_at, controller_client_session_id
      ) VALUES ('s1', 'p1', 'codex', 'default', 'idle', '[]', ?, ?, ?)`,
    ).run(1, 1, sessionA.clientSessionId)
    db.prepare(
      `INSERT INTO control_leases (
        resource_key, lease_id, resource_json, holder_client_id, generation, expires_at, epoch
      ) VALUES ('env:s1', 'L', '{}', ?, 'g', ?, '1')`,
    ).run(sessionA.clientSessionId, Date.now() + 60_000)
    db.close()

    const conversion = {
      key: device.fingerprint,
      publicKey: device.publicKeyRaw.toString('hex'),
      environmentId: 'env-converted-phone',
      name: 'phone',
      kind: 'phone',
      legacy: [pairingA.tokenId, pairingB.tokenId, device.fingerprint],
      clientSessionId: sessionA.clientSessionId,
    }
    expect(convertLegacyPairing(homeA, conversion, { interruptBeforeCommit: true })).toEqual({ committed: false })
    expect(meshStatus(homeA).members).toHaveLength(1)
    expect(authA.isRevoked(sessionA.clientSessionId)).toBe(false)
    expect(legacyKeyRefused(homeA, pairingA.tokenId)).toBe(false)
    expect((await handshake(urlA, credentialA)).ready).toMatchObject({ type: 'channel_ready' })

    const converted = convertLegacyPairing(homeA, conversion)
    expect(converted.committed).toBe(true)
    if (!converted.committed) return
    const grants = listCapabilityGrants(homeA, device.fingerprint)
    expect(grants).toHaveLength(capabilitiesInEverything().length)
    expect(grants.map((grant) => grant.capability)).toContain('agent')
    expect(grants.map((grant) => grant.capability)).not.toContain('access')
    const check = openNodeDatabase(join(homeA, 'state.sqlite'))
    const movedSession = check.prepare(`SELECT controller_client_session_id FROM sessions WHERE session_id = 's1'`).get() as { controller_client_session_id: string }
    const movedLease = check.prepare(`SELECT holder_client_id FROM control_leases WHERE lease_id = 'L'`).get() as { holder_client_id: string }
    check.close()
    expect(movedSession.controller_client_session_id).toBe(converted.clientSessionId)
    expect(movedLease.holder_client_id).toBe(converted.clientSessionId)
    expect(authA.isRevoked(sessionA.clientSessionId)).toBe(true)
    expect(meshStatus(homeA).members?.some((member) => member.key === device.fingerprint)).toBe(true)
    await expect(handshake(urlA, credentialA)).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(handshake(urlA, credentialA)).rejects.toThrow(/channel_auth_failed/)
    expect(deriveIssuedChannelSecret(rootA, pairingA.tokenId)).toBeTruthy()

    expect((await handshake(urlB, credentialB)).ready).toMatchObject({ type: 'channel_ready' })
    const learned = readMeshDocument(homeA)
    expect(learned).toBeTruthy()
    installMeshDocument(homeB, learned!)
    expect(legacyKeyRefused(homeB, pairingB.tokenId)).toBe(true)
    expect(authB.isRevoked(sessionB.clientSessionId)).toBe(true)
    await expect(handshake(urlB, credentialB)).rejects.toThrow(/channel_auth_failed/)

    meshOnB = false
    expect((await handshake(urlB, credentialB)).ready).toMatchObject({ type: 'channel_ready' })
    meshOnB = true
    await expect(handshake(urlB, credentialB)).rejects.toThrow(/channel_auth_failed/)

    const before = readMeshDocument(homeA)!.records.length
    removeMeshMember(homeA, { key: device.fingerprint, epoch: 1 })
    const removal = readMeshDocument(homeA)!.records.slice(before)
    expect(removal.some((record) => record.typ === 'removal')).toBe(true)
    learnMeshRecords(homeB, removal)
    expect(legacyKeyRefused(homeA, pairingA.tokenId)).toBe(true)
    expect(legacyKeyRefused(homeB, pairingB.tokenId)).toBe(true)
    await expect(handshake(urlA, credentialA)).rejects.toThrow(/channel_auth_failed/)
    await expect(handshake(urlB, credentialB)).rejects.toThrow(/channel_auth_failed/)
  }, 30_000)

  it('admits a joiner from the pairing-room confirmation and grants the admin only access', () => {
    const adminHome = tempHome('superone-join-admin-')
    const joinerHome = tempHome('superone-join-device-')
    createMesh(adminHome, { name: 'owner' })
    const admin = loadOrCreateIdentity(adminHome)
    const joiner = generateEd25519KeyPair()
    const room = newPairRoomKeys()
    const code = generatePairCode()
    expect(code).toMatch(/^\d{6}$/)
    expect(room.channelId.length).toBeGreaterThan(0)
    expect(room.tempKeyHex.length).toBeGreaterThan(0)
    const body: MeshJoinBody = {
      meshId: meshStatus(adminHome).meshId!,
      roomId: room.channelId,
      code,
      key: joiner.fingerprint,
      publicKey: joiner.publicKeyRaw.toString('hex'),
      name: 'new-desktop',
      kind: 'desktop',
      environmentId: 'env-joined-desktop',
      legacy: [],
    }
    const signature = signMeshJoin(joiner.privateKeyPem, body)
    expect(() => acceptMeshJoin(adminHome, { ...body, code: '12', signature })).toThrow(/six digits/)
    const forged = signature.slice(0, 8) + (signature[8] === 'A' ? 'B' : 'A') + signature.slice(9)
    expect(() => acceptMeshJoin(adminHome, { ...body, signature: forged })).toThrow(/join signature failed/)
    expect(meshStatus(adminHome).members).toHaveLength(1)

    const accepted = acceptMeshJoin(adminHome, { ...body, signature })
    expect(accepted.entry.issuer).toBe(admin.publicKeyFingerprint)
    expect(accepted.status.members?.some((member) => member.key === joiner.fingerprint)).toBe(true)
    expect(listCapabilityGrants(adminHome, joiner.fingerprint)).toEqual([])
    expect(listCapabilityGrants(adminHome, admin.publicKeyFingerprint)).toEqual([])

    const document = readMeshDocument(adminHome)
    expect(document).toBeTruthy()
    applyAcceptedJoin(joinerHome, document!, accepted.entry.issuer)
    expect(listCapabilityGrants(joinerHome).map((grant) => grant.capability)).toEqual(['access'])
    expect(listCapabilityGrants(joinerHome, admin.publicKeyFingerprint)).toEqual([{ capability: 'access', scope: null }])
  })

  it('keeps the mesh a device is in until a join commits, then replaces it', async () => {
    const adminHome = tempHome('superone-switch-admin-')
    const joinerHome = tempHome('superone-switch-joiner-')
    createMesh(adminHome, { name: 'new-owner' })
    createMesh(joinerHome, { name: 'old-owner' })
    const oldMeshId = meshStatus(joinerHome).meshId!
    const newMeshId = meshStatus(adminHome).meshId!
    const rosterKey = join(joinerHome, 'secrets', 'roster.key')
    const rosterRows = () => {
      const db = openNodeDatabase(join(joinerHome, 'state.sqlite'))
      try {
        return (db.prepare(`SELECT mesh_id FROM mesh_roster`).all() as Array<{ mesh_id: string }>).map((row) => row.mesh_id)
      } finally {
        db.close()
      }
    }

    // Rejoining the mesh it owns keeps the owner's roster key.
    replaceMeshDocument(joinerHome, readMeshDocument(joinerHome)!)
    expect(meshStatus(joinerHome)).toMatchObject({ inMesh: true, meshId: oldMeshId })
    expect(existsSync(rosterKey)).toBe(true)
    expect(rosterRows()).toEqual([oldMeshId])

    const join_ = (code: string, adminCode: string) => {
      const keys = newPairRoomKeys()
      const relay = fakePairRoom()
      const admitted = startMeshAdmit(adminHome, {
        relayUrl: 'http://127.0.0.1:9', channelId: keys.channelId, tempKeyHex: keys.tempKeyHex,
        code: adminCode, meshId: newMeshId, openSocket: relay.open, timeoutMs: 2_000,
      })
      const joined = startMeshJoin(joinerHome, {
        relayUrl: 'http://127.0.0.1:9', channelId: keys.channelId, tempKeyHex: keys.tempKeyHex,
        code, meshId: newMeshId, openSocket: relay.open, timeoutMs: 2_000, name: 'joiner', kind: 'desktop',
      })
      relay.sockets.desktop?.onopen?.()
      relay.sockets.mobile?.onopen?.()
      return Promise.allSettled([joined.done, admitted.done])
    }

    const [refused] = await join_('111111', '222222')
    expect(refused.status).toBe('rejected')
    expect(meshStatus(joinerHome)).toMatchObject({ inMesh: true, meshId: oldMeshId })
    expect(existsSync(rosterKey)).toBe(true)

    const code = generatePairCode()
    const [joined] = await join_(code, code)
    expect(joined.status).toBe('fulfilled')
    expect(meshStatus(joinerHome)).toMatchObject({ inMesh: true, meshId: newMeshId })
    expect(existsSync(rosterKey)).toBe(false)
    expect(rosterRows()).toEqual([newMeshId])
  })

  it('repairs the roster file from sqlite when publication is interrupted', () => {
    const home = tempHome('superone-convert-crash-')
    createMesh(home, { name: 'owner' })
    const device = generateEd25519KeyPair()
    const legacy = 'legacy-crash-token'
    const crashed = convertLegacyPairing(home, {
      key: device.fingerprint,
      publicKey: device.publicKeyRaw.toString('hex'),
      environmentId: 'env-crash-phone',
      name: 'phone',
      kind: 'phone',
      legacy: [legacy],
      clientSessionId: 'old-session',
    }, { interruptBeforeRosterFile: true })
    expect(crashed).toMatchObject({ committed: true, published: false })
    const rosterPath = join(home, 'secrets', 'mesh-roster.json')
    expect(readFileSync(rosterPath, 'utf8')).not.toContain(device.fingerprint)
    const db = openNodeDatabase(join(home, 'state.sqlite'))
    const row = db.prepare(`SELECT records_json FROM mesh_roster`).get() as { records_json: string }
    db.close()
    expect(row.records_json).toContain(device.fingerprint)
    const grants = listCapabilityGrants(home, device.fingerprint).map((grant) => grant.capability)
    expect(grants).toHaveLength(capabilitiesInEverything().length)
    expect(grants).not.toContain('access')
    expect(legacyKeyRefused(home, legacy)).toBe(false)
    expect(readMeshDocument(home)?.records.some((record) => record.typ === 'entry' && record.key === device.fingerprint)).toBe(true)
    expect(readFileSync(rosterPath, 'utf8')).toContain(device.fingerprint)
    expect(legacyKeyRefused(home, legacy)).toBe(true)
    expect(meshStatus(home).members?.some((member) => member.key === device.fingerprint)).toBe(true)
  })

  it('joins through the pairing room and rejects a bad, expired, or forged code', async () => {
    const adminHome = tempHome('superone-room-admin-')
    const joinerHome = tempHome('superone-room-device-')
    createMesh(adminHome, { name: 'owner' })
    const meshId = meshStatus(adminHome).meshId!
    const keys = newPairRoomKeys()
    const code = generatePairCode()
    const relay = fakePairRoom()
    const admitted = startMeshAdmit(adminHome, {
      relayUrl: 'http://127.0.0.1:9',
      channelId: keys.channelId,
      tempKeyHex: keys.tempKeyHex,
      code,
      meshId,
      openSocket: relay.open,
      timeoutMs: 2_000,
    })
    const joined = startMeshJoin(joinerHome, {
      relayUrl: 'http://127.0.0.1:9',
      channelId: keys.channelId,
      tempKeyHex: keys.tempKeyHex,
      code,
      meshId,
      name: 'new-desktop',
      kind: 'desktop',
      openSocket: relay.open,
      timeoutMs: 2_000,
    })
    relay.sockets.desktop?.onopen?.()
    relay.sockets.mobile?.onopen?.()
    const result = await joined.done
    expect((await admitted.done).key).toBe(loadOrCreateIdentity(joinerHome).publicKeyFingerprint)
    expect(result.status.members?.some((member) => member.key === result.adminFingerprint)).toBe(true)
    expect(result.status.members?.some((member) => member.environmentId === loadOrCreateIdentity(joinerHome).environmentId)).toBe(true)
    expect(listCapabilityGrants(joinerHome).map((grant) => grant.capability)).toEqual(['access'])
    expect(listCapabilityGrants(adminHome, loadOrCreateIdentity(joinerHome).publicKeyFingerprint)).toEqual([])

    const wrong = await rejectedJoin(adminHome, meshId, { code: '111111', adminCode: '222222' })
    expect(wrong.message).toMatch(/does not match/)
    expect(meshStatus(adminHome).members).toHaveLength(2)

    const expired = await rejectedJoin(adminHome, meshId, { code: '12', adminCode: '333333' })
    expect(expired.message).toMatch(/expired/)
    expect(meshStatus(adminHome).members).toHaveLength(2)

    const forged = await forgedJoin(adminHome, meshId)
    expect(forged.message).toMatch(/join signature failed/)
    expect(meshStatus(adminHome).members).toHaveLength(2)

    const quiet = tempHome('superone-room-timeout-')
    createMesh(quiet, { name: 'owner' })
    const timed = fakePairRoom()
    const room = newPairRoomKeys()
    const pending = startMeshAdmit(quiet, {
      relayUrl: 'http://127.0.0.1:9',
      channelId: room.channelId,
      tempKeyHex: room.tempKeyHex,
      code: generatePairCode(),
      meshId: meshStatus(quiet).meshId!,
      openSocket: timed.open,
      timeoutMs: 30,
    })
    await expect(pending.done).rejects.toThrow(/pairing timeout/)
    expect(meshStatus(quiet).members).toHaveLength(1)
  })

  it('reports mesh members and the caller grants from environment.descriptor', async () => {
    const home = tempHome('superone-descriptor-members-')
    createMesh(home, { name: 'owner' })
    const owner = loadOrCreateIdentity(home)
    const other = generateEd25519KeyPair()
    addMeshMember(home, {
      key: other.fingerprint,
      publicKey: other.publicKeyRaw.toString('hex'),
      environmentId: 'env-other',
      name: 'Phone',
      kind: 'phone',
    })
    replaceCapabilityGrants(home, { memberFingerprint: owner.publicKeyFingerprint, grants: [{ capability: 'browser' }, { capability: 'ai.provider' }] })
    replaceCapabilityGrants(home, { memberFingerprint: other.fingerprint, grants: [{ capability: 'browser' }, { capability: 'agent' }] })
    const described = await dispatchRpc('environment.descriptor', {}, descriptorContext(home, owner.publicKeyFingerprint, owner.environmentId, owner.label))
    const members = (described.result as ExecutionEnvironmentDescriptor).members
    const phone = members?.find((member) => member.environmentId === 'env-other')
    expect(phone?.offered).toEqual(['agent', 'browser'])
    expect(phone?.callerGrants).toEqual(['browser'])
    expect(members?.find((member) => member.key === owner.publicKeyFingerprint)?.callerGrants).toEqual(['ai.provider', 'browser'])
    const hidden = await dispatchRpc('environment.descriptor', {}, {
      ...descriptorContext(home, owner.publicKeyFingerprint, owner.environmentId, owner.label),
      hooks: { experimentalMeshEnabled: () => false, resolveReleaseVersion: () => 'test' },
    } as HostRpcContext)
    expect((hidden.result as ExecutionEnvironmentDescriptor).members).toBeUndefined()
  })

  it('neither lists nor serves the methods the mesh added while the setting is off', async () => {
    const nodeHome = tempHome('superone-admit-off-')
    const legacy = { clientSessionId: 'legacy-desk', scopes: [...ALL_AUTH_SCOPES] } as AuthenticatedClient
    const off = {
      ...descriptorContext(nodeHome, 'node-fp', 'env-node', 'node'),
      client: legacy,
      hooks: { experimentalMeshEnabled: () => false, resolveReleaseVersion: () => 'test' },
    } as HostRpcContext
    const meshMethods = ['access.listGrants', 'access.setGrants', 'client.markSeen', 'client.markUnseen', 'client.appendLog',
      'speech.transcribe', 'invocation.wake', 'invocation.raiseInteraction', 'mesh.roster', 'mesh.sync', 'mesh.deliverRemoval']
    const listed = (await dispatchRpc('environment.descriptor', {}, off)).result as ExecutionEnvironmentDescriptor
    for (const method of meshMethods) {
      expect(listed.capabilities.methods, method).not.toContain(method)
      const served = await dispatchRpc(method, { sessionId: 's1' }, idempotent(off, `off-${method}`))
      expect(served.error, method).toMatchObject({ code: 'not_found', details: { unsupported: true } })
    }

    const on = { ...off, hooks: { experimentalMeshEnabled: () => true, resolveReleaseVersion: () => 'test' } } as HostRpcContext
    const onListed = (await dispatchRpc('environment.descriptor', {}, on)).result as ExecutionEnvironmentDescriptor
    expect(onListed.capabilities.methods).toEqual(expect.arrayContaining(meshMethods))
  })

  it('lets a phone create and take control without re-addressing host actions', async () => {
    const nodeHome = tempHome('superone-admit-control-')
    createMesh(nodeHome, { name: 'owner' })
    const phone = 'phone-fp'
    const created: Array<{ controllerClientSessionId: string | null }> = []
    const rebound: string[] = []
    const revoked: unknown[] = []
    const base = hostContext(nodeHome, meshClient(phone))
    base.mesh?.setGrants({ memberFingerprint: phone, grants: [{ capability: '*' }] })
    const sessions = {
      create: (input: { controllerClientSessionId: string | null }) => {
        created.push(input)
        return { sessionId: 's-new', ...input }
      },
      get: (sessionId: string) => sessionId === 's1'
        ? { sessionId, controllerClientSessionId: 'desktop-holder', harnessId: 'codex' }
        : null,
      rebindHostActionController: (_sessionId: string, holder: string) => { rebound.push(holder) },
    }
    const projects = { get: (id: string) => (id === 'p1' ? { projectId: 'p1', path: '/proj' } : null), list: () => [] }
    const harnesses = { isSessionHarnessRunnable: () => true, readySessionHarnessIds: () => ['claude'] }
    const leases = {
      acquire: () => ({ leaseId: 'L', generation: '1' }),
      revoke: (resource: unknown) => { revoked.push(resource) },
    }
    const ctx = {
      ...base,
      simulatedHarness: true,
      settingsConfigPath: join(nodeHome, 'missing-config.json'),
      identity: { environmentId: 'env-node' },
      sessions,
      projects,
      harnesses,
      leases,
    } as unknown as HostRpcContext

    const phoneCreate = await dispatchRpc('session.create', { projectId: 'p1', harnessId: 'claude' }, idempotent(ctx, 'create-phone'))
    expect(phoneCreate.error).toBeUndefined()
    expect(created.at(-1)?.controllerClientSessionId).toBeNull()
    expect(rebound).toEqual([])

    const explicit = {
      ...ctx,
      client: meshClient(phone, { hostActionConsumer: false, clientSessionId: 'phone-client' }),
    } as HostRpcContext
    const taken = await dispatchRpc('session.acquireControl', { sessionId: 's1' }, idempotent(explicit, 'acquire-phone'))
    expect(taken.error).toBeUndefined()
    expect(taken.result).toMatchObject({ leaseId: 'L' })
    expect(rebound).toEqual([])
    expect(revoked).toEqual([])

    const consumer = {
      ...ctx,
      client: meshClient(phone, { hostActionConsumer: true, clientSessionId: 'mesh-desk' }),
    } as HostRpcContext
    const unnamed = await dispatchRpc('session.acquireControl', { sessionId: 's1' }, idempotent(consumer, 'acquire-unnamed'))
    expect(unnamed.error).toMatchObject({ code: 'invalid_argument', message: 'takeover must name the holder' })
    expect(rebound).toEqual([])
    expect(revoked).toHaveLength(1)

    const named = await dispatchRpc(
      'session.acquireControl',
      { sessionId: 's1', takeoverHolder: 'mesh-desk' },
      idempotent(consumer, 'acquire-named'),
    )
    expect(named.error).toBeUndefined()
    expect(rebound).toEqual(['mesh-desk'])

    rebound.length = 0
    const legacy = {
      ...ctx,
      client: { ...meshClient(phone), mesh: false, hostActionConsumer: undefined, clientSessionId: 'legacy-client' },
    } as HostRpcContext
    const legacyTake = await dispatchRpc('session.acquireControl', { sessionId: 's1' }, idempotent(legacy, 'acquire-legacy'))
    expect(legacyTake.error).toBeUndefined()
    expect(rebound).toEqual(['legacy-client'])
  })

  it('fails a desktop tool at once when its executor is not live', async () => {
    const nodeHome = tempHome('superone-admit-ha-')
    const db = openNodeDatabase(join(nodeHome, 'state.sqlite'))
    const events = new EventLog(db as never, 'env-ha')
    const leases: LeaseGuard = { assertValid: () => {} }
    const hostActions = createSqliteHostActionStore(db as never)
    const runtime = new SessionRuntime(
      createSqliteSessionStore(db as never),
      events,
      leases,
      'env-ha',
      createSimulatedTurnRunner({ delayMs: 5, chunks: ['x'] }),
      { hostActions, runtimeReaperIntervalMs: 0 },
    )
    try {
      const session = runtime.create({ projectId: 'p1', harnessId: 'codex', controllerClientSessionId: 'desk' })
      runtime.noteHostActionConsumer('desk', false)
      for (const tool of [
        { toolName: 'browser_snapshot', toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead },
        { toolName: 'layout_act', toolGroup: HOST_ACTION_TOOL_GROUPS.superone },
      ]) {
        const started = Date.now()
        let caught: (Error & { code?: string }) | null = null
        try {
          await runtime.requestHostAction({
            sessionId: session.sessionId,
            toolName: tool.toolName,
            toolGroup: tool.toolGroup,
            args: {},
            deadlineMs: 60_000,
          })
        } catch (err) {
          caught = err as Error & { code?: string }
        }
        expect(Date.now() - started).toBeLessThan(1_000)
        expect(caught?.message).toBe('no live executor')
        expect(caught?.code).toBe('unavailable')
      }
      const snap = await runtime.pollHostActions({ controllerClientSessionId: 'desk' })
      expect(snap.outstanding ?? []).toEqual([])
      const count = db.prepare(`SELECT COUNT(*) AS n FROM host_actions`).get() as { n: number }
      expect(count.n).toBe(0)

      // A controller never noted (a legacy client) keeps waiting for its reconnect.
      const legacy = runtime.create({ projectId: 'p1', harnessId: 'codex', controllerClientSessionId: 'legacy-desk' })
      const queued = runtime.requestHostAction({
        sessionId: legacy.sessionId,
        toolName: 'browser_snapshot',
        toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
        args: {},
        deadlineMs: 60_000,
      }).catch((err: unknown) => err)
      const waiting = await runtime.pollHostActions({ controllerClientSessionId: 'legacy-desk' })
      expect((waiting.outstanding ?? []).map((row) => row.state)).toEqual(['pending'])
      await runtime.dispose()
      await queued
    } finally {
      await runtime.dispose()
      db.close()
    }
  })

  it('serves static and host-store tools on the session host and classifies every built-in', async () => {
    const nodeHome = tempHome('superone-admit-tools-')
    const requested: string[] = []
    const manual = await executeSessionHostTool({
      nodeHome,
      tool: 'read_manual',
      args: { domain: 'product', topic: 'debug' },
      requestHostAction: async (tool) => { requested.push(tool); return {} },
    })
    expect(manual.hostAction).toBe(false)
    expect(manual.ok).toBe(true)
    expect(JSON.stringify(manual.result)).toMatch(/SuperOne|debug/)
    expect(requested).toEqual([])

    const unrouted = await executeSessionHostTool({ nodeHome, tool: 'config_apply', args: { values: { theme: 'dark' } } })
    expect(unrouted).toMatchObject({ ok: false, code: 'unavailable', error: 'confirmation cannot be routed', hostAction: false })
    const denied = await executeSessionHostTool({
      nodeHome,
      tool: 'config_apply',
      args: { values: { theme: 'dark' } },
      answerInteraction: async () => 'deny',
    })
    expect(denied).toMatchObject({ ok: false, code: 'cancelled', error: 'confirmation denied' })
    const interactions: unknown[] = []
    const applied = await executeSessionHostTool({
      nodeHome,
      tool: 'config_apply',
      args: { values: { theme: 'dark' } },
      answerInteraction: async (interaction) => {
        interactions.push(interaction)
        return 'allow'
      },
    })
    expect(interactions).toEqual([{ type: 'session_interaction', kind: 'config_confirm', tool: 'config_apply', args: { values: { theme: 'dark' } } }])
    expect(applied.ok).toBe(true)
    const read = await executeSessionHostTool({ nodeHome, tool: 'config_read' })
    expect(read).toMatchObject({ ok: true, hostAction: false, result: { theme: 'dark' } })

    for (const tool of ['browser_snapshot', 'layout_act']) {
      const outcome = await executeSessionHostTool({
        nodeHome,
        tool,
        consumerLive: false,
        requestHostAction: async (name) => { requested.push(name); return {} },
      })
      expect(outcome).toMatchObject({ ok: false, code: 'unavailable', error: 'no live executor', hostAction: false })
    }
    expect(requested).toEqual([])

    const classes = new Set<BuiltinToolClass>(['static', 'host-store', 'desktop-resource', 'desktop-specific'])
    const seen = new Map<string, BuiltinToolClass>()
    for (const descriptor of HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS) {
      const toolClass = builtinToolClass(descriptor.name)
      expect(toolClass, descriptor.name).not.toBeNull()
      expect(classes.has(toolClass!)).toBe(true)
      const prior = seen.get(descriptor.name)
      if (prior) expect(prior).toBe(toolClass)
      seen.set(descriptor.name, toolClass!)
    }
    expect(seen.size).toBeGreaterThan(50)
    for (const name of seen.keys()) {
      if (!name.endsWith('_read')) continue
      const stem = name.slice(0, -'_read'.length)
      for (const suffix of ['_apply', '_write']) {
        const write = `${stem}${suffix}`
        if (!seen.has(write)) continue
        expect(seen.get(write), write).toBe(seen.get(name))
      }
    }
    expect(seen.get('config_read')).toBe('host-store')
    expect(seen.get('config_apply')).toBe('host-store')
    expect(seen.get('browser_memory_read')).toBe(seen.get('browser_memory_write'))
  })

  it('lets a session viewer read a zone file, stores seen state, and keeps foreign paths remote', async () => {
    const nodeHome = tempHome('superone-admit-view-')
    const viewer = 'viewer-fp'
    const base = idempotent(hostContext(nodeHome, meshClient(viewer, { clientSessionId: 'viewer-session' })), 'seen-1')
    base.mesh?.setGrants({ memberFingerprint: viewer, grants: [{ capability: 'agent' }] })
    const putCalls: string[] = []
    const ctx = {
      ...base,
      identity: { environmentId: 'env-node' },
      sessions: {
        get: (sessionId: string) => sessionId === 's1'
          ? { sessionId, controllerClientSessionId: 'other-desktop', harnessId: 'codex' }
          : null,
      },
      artifacts: {
        stat: () => ({ exists: true, size: 4, mtimeMs: 1 }),
        get: () => ({ chunk: 'aGk=', total: 4, mtimeMs: 1, eof: true }),
        list: () => ({ entries: ['note.txt'] }),
        put: (sessionId: string) => { putCalls.push(sessionId); return { ok: true } },
      },
    } as unknown as HostRpcContext

    const stat = await dispatchRpc('artifact.stat', { sessionId: 's1', relativePath: 'note.txt' }, ctx)
    expect(stat.error).toBeUndefined()
    expect(stat.result).toMatchObject({ exists: true, size: 4 })
    const listed = await dispatchRpc('artifact.list', { sessionId: 's1', relativePath: '' }, ctx)
    expect(listed.error).toBeUndefined()
    const got = await dispatchRpc('artifact.get', { sessionId: 's1', relativePath: 'note.txt' }, ctx)
    expect(got.error).toBeUndefined()
    const wrote = await dispatchRpc('artifact.put', { sessionId: 's1', relativePath: 'note.txt' }, idempotent(ctx, 'put-1'))
    expect(wrote.error).toMatchObject({ code: 'forbidden', message: 'not the session controller' })
    expect(putCalls).toEqual([])

    const seen = await dispatchRpc('client.markSeen', { sessionId: 's1' }, idempotent(ctx, 'mark-1'))
    expect(seen).toEqual({ result: { ok: true } })
    expect(readSessionSeen(nodeHome, 's1')).toBe(true)
    const unseen = await dispatchRpc('client.markUnseen', { sessionId: 's1' }, idempotent(ctx, 'mark-2'))
    expect(unseen).toEqual({ result: { ok: true } })
    expect(readSessionSeen(nodeHome, 's1')).toBe(false)
    const log = await dispatchRpc('client.appendLog', { sessionId: 's1', entries: ['opened', 'closed'] }, idempotent(ctx, 'log-1'))
    expect(log).toEqual({ result: { written: 2 } })
    expect(readSessionLog(nodeHome, 's1')).toEqual(['opened', 'closed'])
    const missing = await dispatchRpc('client.markSeen', { sessionId: 'missing' }, idempotent(ctx, 'mark-missing'))
    expect(missing.error).toMatchObject({ code: 'not_found' })

    recordProducedPath(nodeHome, 's1', '/zone/s1/browser/shot.png', 'member-a')
    const producedBy = (sessionId: string, path: string) => producerOfPath(nodeHome, sessionId, path)
    expect(pathIsLocalToMember({ sessionId: 's1', path: '/zone/s1/browser/shot.png', memberFingerprint: 'member-a', producedBy })).toBe(true)
    expect(pathIsLocalToMember({ sessionId: 's1', path: '/zone/s1/browser/shot.png', memberFingerprint: 'member-b', producedBy })).toBe(false)
    expect(pathIsLocalToMember({ sessionId: 's1', path: '/zone/s1/browser/shot.png', memberFingerprint: undefined, producedBy })).toBe(false)
  })

  it('takes the phone surface from the entry kind and keeps a mesh listener without a controller', () => {
    const nodeHome = tempHome('superone-admit-surface-')
    const identity = loadOrCreateIdentity(nodeHome, 'surface')
    const auth = new AuthService(openNodeDatabase(join(nodeHome, 'state.sqlite')), identity)
    const phone = generateEd25519KeyPair()
    const desktop = generateEd25519KeyPair()
    const phoneSession = auth.upsertMeshSession({ fingerprint: phone.fingerprint, publicKeyPem: phone.publicKeyPem, kind: 'phone' })
    const desktopSession = auth.upsertMeshSession({ fingerprint: desktop.fingerprint, publicKeyPem: desktop.publicKeyPem, kind: 'desktop' })
    expect(auth.meshKind(phoneSession.clientSessionId)).toBe('phone')
    expect(auth.meshKind(desktopSession.clientSessionId)).toBe('desktop')
    const base = meshClient('fp')
    expect(rpcSurface({ ...base, clientSessionId: phoneSession.clientSessionId }, (id) => auth.meshKind(id))).toBe('phone')
    expect(rpcSurface({ ...base, clientSessionId: desktopSession.clientSessionId }, (id) => auth.meshKind(id))).toBe('desktop')
    expect(rpcSurface(base, () => null)).toBe('desktop')
    expect(rpcSurface({ ...base, meshKind: 'phone' })).toBe('phone')
    expect(rpcSurface({ ...base, meshKind: 'node' })).toBe('desktop')

    expect(meshMemberKeepsListener({ inMesh: true }, 'desktop')).toBe(true)
    expect(meshMemberKeepsListener({ inMesh: true }, 'node')).toBe(true)
    expect(meshMemberKeepsListener({ inMesh: true }, 'phone')).toBe(false)
    expect(meshMemberKeepsListener({ inMesh: false }, 'desktop')).toBe(false)
    expect(nodeHostStaysUp({ holdOpen: false, controllerCount: 0, livePairingToken: false, inMeshOffering: true })).toBe(true)
    expect(nodeHostStaysUp({ holdOpen: false, controllerCount: 0, livePairingToken: false, inMeshOffering: false })).toBe(false)
    expect(nodeHostStaysUp({ holdOpen: true, controllerCount: 0, livePairingToken: false, inMeshOffering: false })).toBe(true)
  })
})
