import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generatePairCode, joinPairRoom, newPairRoomKeys } from '@superone/relay-client/pair-room'
import {
  ALL_AUTH_SCOPES,
  builtinToolClass,
  HOST_ACTION_TOOL_GROUPS,
  type BuiltinToolClass,
  type ExecutionEnvironmentDescriptor,
} from '@superone/shared/environment'
import { HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS } from '@superone/shared/environment/host-action-superone-descriptors'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import {
  acceptMeshJoin,
  applyAcceptedJoin,
  signMeshJoin,
  type MeshJoinBody,
} from '../mesh/admission'
import { startMeshAdmit, startMeshJoin } from '../mesh/join'
import { leaveMesh, listMeshProfiles, replaceMeshDocument, writeActiveMeshMeta } from '../mesh/store'
import { setMeshMemberBlocks } from '../mesh/local-limits'
import { meshRpcPort } from '../mesh/index'
import { applyMovedLeave, commitMovedJoin, prepareMovedJoin, signMoveJoins, signMoveLeaves, verifyMoveInstruction } from '../mesh/move'
import { rawPublicKeyFromPem } from '../mesh/sign'
import { readSessionLog, readSessionSeen } from '../mesh/client-state'
import { listCapabilityGrants, replaceCapabilityGrants } from '../mesh/grants'
import { executeSessionHostTool } from '../mesh/host-tools'
import { meshMemberKeepsListener, nodeHostStaysUp } from '../mesh/listener'
import { pathIsLocalToMember, producerOfPath, recordProducedPath } from '../mesh/produced-path'
import {
  addMeshMember,
  createMesh,
  meshStatus,
  readMeshDocument,
} from '../mesh/store'
import { EventLog } from '../session/event-log'
import { loadNodeAgentSettings } from '../settings/node-agent-settings'
import { createSqliteHostActionStore } from '../session/host-action-store'
import { createSimulatedTurnRunner, SessionRuntime, type LeaseGuard } from '../session/session-runtime'
import { createSqliteSessionStore } from '../session/sqlite-session-store'
import { AuthService, type AuthenticatedClient } from './auth-service'
import { loadOrCreateIdentity } from './identity'
import { dispatchRpc } from './rpc-dispatch'
import type { HostRpcContext } from './rpc-context'
import { rpcSurface } from './node-server'

const dirs: string[] = []

afterEach(() => {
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

describe('mesh admission', () => {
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
    }
    const signature = signMeshJoin(joiner.privateKeyPem, body)
    expect(() => acceptMeshJoin(adminHome, { ...body, code: '12', signature })).toThrow(/invalid/)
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
    expect(loadNodeAgentSettings(join(joinerHome, 'config.json')).experimentalMeshEnabled).toBe(true)
    expect(listCapabilityGrants(joinerHome).map((grant) => grant.capability)).toEqual(['access'])
    expect(listCapabilityGrants(joinerHome, admin.publicKeyFingerprint)).toEqual([{ capability: 'access', scope: null }])
  })

  it('keeps the mesh a device is in until a join commits, then archives it as a profile', async () => {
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
    expect(listMeshProfiles(joinerHome).map((profile) => profile.meshId)).toEqual([oldMeshId])
    expect(existsSync(join(joinerHome, 'secrets', 'mesh-profiles', oldMeshId, 'secrets', 'roster.key'))).toBe(true)

    // Leaving returns to the archived mesh with its roster key, and keeps the left mesh as a profile.
    expect(leaveMesh(joinerHome)).toMatchObject({ inMesh: true, meshId: oldMeshId })
    expect(existsSync(rosterKey)).toBe(true)
    expect(rosterRows()).toEqual([oldMeshId])
    expect(listMeshProfiles(joinerHome).map((profile) => profile.meshId)).toEqual([newMeshId])
  })

  it('repairs a stale roster file from sqlite', () => {
    const home = tempHome('superone-roster-repair-')
    createMesh(home, { name: 'owner' })
    const rosterPath = join(home, 'secrets', 'mesh-roster.json')
    const stale = readFileSync(rosterPath, 'utf8')
    const device = generateEd25519KeyPair()
    addMeshMember(home, {
      key: device.fingerprint,
      publicKey: device.publicKeyRaw.toString('hex'),
      environmentId: 'env-repaired-phone',
      name: 'phone',
      kind: 'phone',
    })
    writeFileSync(rosterPath, stale)
    utimesSync(rosterPath, new Date(0), new Date(0))
    expect(readFileSync(rosterPath, 'utf8')).not.toContain(device.fingerprint)
    expect(readMeshDocument(home)?.records.some((record) => record.typ === 'entry' && record.key === device.fingerprint)).toBe(true)
    expect(readFileSync(rosterPath, 'utf8')).toContain(device.fingerprint)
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
    // What this host grants the phone is not what the phone offers: unreported, it offers nothing.
    const phone = members?.find((member) => member.environmentId === 'env-other')
    expect(phone?.offered).toEqual([])
    expect(phone?.callerGrants).toEqual([])
    expect(members?.find((member) => member.key === owner.publicKeyFingerprint)?.callerGrants).toEqual(['ai.provider', 'browser'])

    // It offers what it reported, the view routing uses; the caller holds none of it here.
    const port = meshRpcPort(home)
    port.recordPeerReport(other.fingerprint, { offered: ['ai.provider'] })
    const reported = await dispatchRpc('environment.descriptor', {}, { ...descriptorContext(home, owner.publicKeyFingerprint, owner.environmentId, owner.label), mesh: port })
    const reportedPhone = (reported.result as ExecutionEnvironmentDescriptor).members?.find((member) => member.environmentId === 'env-other')
    expect(reportedPhone?.offered).toEqual(['ai.provider'])
    expect(reportedPhone?.callerGrants).toEqual([])

    // What the caller holds is what this host enforces: a step it passes on and its role's `access` count, a capability it blocks does not.
    replaceCapabilityGrants(home, { memberFingerprint: owner.publicKeyFingerprint, originMember: other.fingerprint, grants: [{ capability: 'agent' }] })
    setMeshMemberBlocks(home, owner.publicKeyFingerprint, ['browser'])
    const limited = await dispatchRpc('environment.descriptor', {}, { ...descriptorContext(home, owner.publicKeyFingerprint, owner.environmentId, owner.label), mesh: port })
    const limitedMembers = (limited.result as ExecutionEnvironmentDescriptor).members
    expect(limitedMembers?.find((member) => member.environmentId === 'env-other')?.offered).toEqual(['ai.provider', 'agent'])
    expect(limitedMembers?.find((member) => member.environmentId === 'env-other')?.callerGrants).toEqual(['agent'])
    expect(limitedMembers?.find((member) => member.key === owner.publicKeyFingerprint)?.callerGrants).toEqual(['ai.provider', 'access'])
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
      // A member that is connected runs a consumer once it asks for its actions, not before.
      runtime.noteHostActionConsumer('member', true)
      expect(runtime.hostActionConsumerConnected('member')).toBe(false)
      await runtime.pollHostActions({ controllerClientSessionId: 'member' })
      expect(runtime.hostActionConsumerConnected('member')).toBe(true)
      runtime.noteHostActionConsumer('member', false)
      expect(runtime.hostActionConsumerConnected('member')).toBe(false)
      // What was kept of its polling went with the connection: back again, it is a consumer only once it asks again.
      runtime.noteHostActionConsumer('member', true)
      expect(runtime.hostActionConsumerConnected('member')).toBe(false)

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

  it('fails every desktop tool at once when its controller is connected and asks for none', async () => {
    const nodeHome = tempHome('superone-admit-missing-')
    const db = openNodeDatabase(join(nodeHome, 'state.sqlite'))
    const runtime = new SessionRuntime(
      createSqliteSessionStore(db as never),
      new EventLog(db as never, 'env-ha'),
      { assertValid: () => {} },
      'env-ha',
      createSimulatedTurnRunner({ delayMs: 5, chunks: ['x'] }),
      { hostActions: createSqliteHostActionStore(db as never), runtimeReaperIntervalMs: 0 },
    )
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const calls: Promise<unknown>[] = []
    try {
      const session = runtime.create({ projectId: 'p1', harnessId: 'codex', controllerClientSessionId: 'desk' })
      const rename = () => {
        const call = runtime.requestHostAction({
          sessionId: session.sessionId, toolName: 'session_rename', toolGroup: HOST_ACTION_TOOL_GROUPS.superone, args: {}, deadlineMs: 120_000,
        })
        calls.push(call.catch(() => undefined))
        return call
      }
      const pending = async () => (await runtime.pollHostActions({ controllerClientSessionId: 'desk' })).outstanding?.length
      const queued = () => (db.prepare(`SELECT COUNT(*) AS n FROM host_actions`).get() as { n: number }).n

      // It just connected: its consumer may still be starting.
      runtime.noteHostActionConsumer('desk', true)
      void rename()
      expect(queued()).toBe(1)
      now += 20_000
      await expect(rename()).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('does not run its tools') })
      expect(queued()).toBe(1)
      // It asks: the call is queued, until it stops asking.
      expect(await pending()).toBe(1)
      void rename()
      expect(queued()).toBe(2)
      now += 20_000
      await expect(rename()).rejects.toMatchObject({ code: 'unavailable' })
      // Away, it may come back with its consumer: a tool that needs no desktop resource waits for it.
      runtime.noteHostActionConsumer('desk', false)
      void rename()
      expect(queued()).toBe(3)
    } finally {
      clock.mockRestore()
      await runtime.dispose()
      await Promise.all(calls)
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

describe('moving members between meshes', () => {
  function joinAsMember(ownerHome: string, memberHome: string, name: string): string {
    const identity = loadOrCreateIdentity(memberHome)
    addMeshMember(ownerHome, {
      key: identity.publicKeyFingerprint,
      publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
      environmentId: identity.environmentId,
      name,
      kind: 'node',
    })
    replaceMeshDocument(memberHome, readMeshDocument(ownerHome)!)
    return identity.publicKeyFingerprint
  }

  it('carries a member into another mesh and takes it back on leave', async () => {
    const aHome = tempHome('superone-move-a-')
    const bHome = tempHome('superone-move-b-')
    const dHome = tempHome('superone-move-d-')
    const aMesh = createMesh(aHome, { name: 'A' }).meshId!
    const dMesh = createMesh(dHome, { name: 'D' }).meshId!
    const bKey = joinAsMember(aHome, bHome, 'B')
    const keys = newPairRoomKeys()
    const code = generatePairCode()

    const [instruction] = signMoveJoins(aHome, [bKey], { meshId: dMesh, roomId: keys.channelId, code })
    const carried = prepareMovedJoin(bHome, instruction)
    expect(carried).toMatchObject({ key: bKey, name: 'B', kind: 'node', roomId: keys.channelId })

    const relay = fakePairRoom()
    const room = { relayUrl: 'http://127.0.0.1:9', channelId: keys.channelId, tempKeyHex: keys.tempKeyHex, code, meshId: dMesh, openSocket: relay.open, timeoutMs: 2_000 }
    const admitted = startMeshAdmit(dHome, room)
    const joined = startMeshJoin(aHome, {
      ...room,
      carried: [carried],
      // The carried member switches while A's mesh still answers it.
      beforeApply: async (value) => { commitMovedJoin(bHome, instruction, value.document, value.adminFingerprint) },
    })
    relay.sockets.desktop?.onopen?.()
    relay.sockets.mobile?.onopen?.()
    const [admit] = await Promise.all([admitted.done, joined.done])
    expect(admit.carried).toEqual([bKey])
    writeActiveMeshMeta(aHome, { brought: [bKey] })

    expect(meshStatus(aHome).meshId).toBe(dMesh)
    expect(meshStatus(bHome).meshId).toBe(dMesh)
    expect(meshStatus(dHome).members?.map((member) => member.key)).toContain(bKey)
    expect(listMeshProfiles(bHome).map((profile) => profile.meshId)).toEqual([aMesh])

    const [back] = signMoveLeaves(aHome, aMesh)
    expect(applyMovedLeave(bHome, back)).toMatchObject({ inMesh: true, meshId: aMesh })
    expect(leaveMesh(aHome)).toMatchObject({ inMesh: true, meshId: aMesh })
  })

  it('refuses instructions from plain members, stale ones, and movers whose access is blocked', () => {
    const aHome = tempHome('superone-move-a-')
    const bHome = tempHome('superone-move-b-')
    const cHome = tempHome('superone-move-c-')
    createMesh(aHome, { name: 'A' })
    const bKey = joinAsMember(aHome, bHome, 'B')
    joinAsMember(aHome, cHome, 'C')
    const join = { meshId: 'ef'.repeat(32), roomId: 'room', code: '123456' }
    const [instruction] = signMoveJoins(aHome, [bKey], join)

    expect(() => verifyMoveInstruction(bHome, instruction, instruction.issuedAt + 11 * 60_000)).toThrow('expired')
    expect(() => verifyMoveInstruction(bHome, { ...instruction, member: 'ab'.repeat(32) })).toThrow('another device')
    expect(() => verifyMoveInstruction(bHome, { ...instruction, join: { ...join, code: '654321' } })).toThrow('signature failed')
    // C holds no roster key in A's mesh.
    replaceMeshDocument(cHome, readMeshDocument(aHome)!)
    expect(() => signMoveJoins(cHome, [bKey], join)).toThrow('only an owner or admin')

    setMeshMemberBlocks(bHome, instruction.issuer, ['access'])
    expect(() => verifyMoveInstruction(bHome, instruction)).toThrow('blocks access')
  })
})

})
