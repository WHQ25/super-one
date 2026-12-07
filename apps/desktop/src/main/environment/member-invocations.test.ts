import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import type { ClaimHostActionResult } from '@superone/shared/environment'
import { verifyPayload } from '@superone/runtime/crypto/crypto-util'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { addMeshMember, createMesh, createMeshChannelAccept, meshStatus, pemFromRawPublicKey, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { AuthService } from '@superone/runtime/server/auth-service'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { startNodeServer } from '@superone/runtime/server/node-server'
import type { HostRpcContext } from '@superone/runtime/server/rpc-context'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { MemberInvocations } from './member-invocations'

vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

beforeAll(() => { setCryptoBackend(nodeChannelCrypto()) })

const dirs: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  setActiveMeshDomain(null)
  for (const close of closers.splice(0).reverse()) await close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function home(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `superone-invocation-${name}-`))
  dirs.push(dir)
  const identity = loadOrCreateIdentity(dir)
  return { home: dir, identity, key: identity.publicKeyFingerprint, environmentId: identity.environmentId }
}

const ACTION = { actionId: 'a1', sessionId: 's1', state: 'pending', version: 1, replayPolicy: 'safe', deadline: Date.now() + 60_000, createdAt: Date.now() }
const CLAIM = { actionId: 'a1', version: 1, claimToken: 'token', claimExpiresAt: Date.now() + 60_000, toolName: 'browser_snapshot', toolGroup: 'browser', args: {}, replayPolicy: 'safe', sessionId: 's1', turnId: null }

/**
 * This desktop and a session host in one mesh. The host is a real listener
 * that takes mesh channels and answers the Host Action calls with one
 * action for whoever polls.
 */
async function setup() {
  const desktop = home('desktop')
  const host = home('host')
  createMesh(desktop.home, { name: 'desktop', kind: 'desktop' })
  addMeshMember(desktop.home, {
    key: host.key, publicKey: Buffer.from(rawPublicKeyFromPem(host.identity.publicKeyPem)).toString('hex'),
    environmentId: host.environmentId, name: 'node', kind: 'node',
  })
  installMeshDocument(host.home, readMeshDocument(desktop.home)!)
  setActiveMeshDomain({ nodeHome: desktop.home, memberFingerprint: desktop.key, experimentalMeshEnabled: () => true, inMesh: () => true })

  const auth = new AuthService(openNodeDatabase(join(host.home, 'state.sqlite')), host.identity)
  const calls: Array<{ method: string; payload: unknown; caller: string | undefined; mesh: boolean }> = []
  let handedOut = false
  const server = await startNodeServer<HostRpcContext>({
    identity: host.identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    verifyDeviceProof: verifyPayload,
    dispatchRpc: async (method, payload, ctx) => {
      calls.push({ method, payload, caller: ctx.client.meshFingerprint, mesh: ctx.client.mesh === true })
      if (method === 'environment.descriptor') {
        return { result: { environmentId: host.environmentId, syncRoot: '/sync', platform: { os: 'linux' }, capabilities: { methods: ['artifact.put'] } } }
      }
      if (method === 'session.hostActionsPoll') {
        if ((payload as { afterSequence?: string }).afterSequence === undefined && !handedOut) {
          handedOut = true
          return { result: { outstanding: [ACTION], changes: [], cursor: '1' } }
        }
        await new Promise((resolve) => setTimeout(resolve, 30))
        return { result: { outstanding: [], changes: [], cursor: '1' } }
      }
      if (method === 'session.claimHostAction') return { result: CLAIM }
      if (method === 'session.renewHostActionClaim') return { result: { claimExpiresAt: Date.now() + 60_000, version: 1 } }
      return { result: { ok: true } }
    },
    createRpcContext: () => ({ hooks: { experimentalMeshEnabled: () => true }, identity: host.identity }) as never,
    onClientDisconnected: () => {},
    meshChannel: createMeshChannelAccept({
      nodeHome: host.home,
      privateKeyPem: host.identity.privateKeyPem,
      enabled: () => true,
      hold: (fingerprint) => auth.meshSessionHold(fingerprint),
      onAccepted: (decision) => {
        const found = meshStatus(host.home).members?.find((row) => row.key === decision.fingerprint)
        if (found) auth.upsertMeshSession({ fingerprint: found.key, publicKeyPem: pemFromRawPublicKey(Buffer.from(found.publicKey, 'hex')), kind: found.kind })
      },
    }),
  })
  closers.push(() => server.close())

  let opens = 0
  const executor = vi.fn(async (_claimed: ClaimHostActionResult, _signal: AbortSignal, _connectionId: string) => ({ outcome: 'succeeded' as const, result: { ok: true } }))
  const transfers = { start: vi.fn(), stop: vi.fn() }
  const reachable = { value: true }
  const owed = { value: false }
  let dials = 0
  const invocations = new MemberInvocations({
    executor,
    pollWaitMs: 50,
    transfers: () => transfers,
    owes: () => owed.value,
    redialDelaysMs: [20, 20],
    routesOf: () => (dials += 1, reachable.value)
      ? [{ id: 'listener', relayLegs: 0, open: () => { opens += 1; return new WebSocket(`${server.url.replace(/^http/, 'ws')}/ws`) } }]
      : [],
  })
  closers.push(() => invocations.stopAll())
  return { desktop, host, server, calls, executor, transfers, invocations, reachable, owed, opens: () => opens, dials: () => dials }
}

describe('a session host that asked this desktop to run tools', () => {
  it('is dialed with this desktop\'s member key, and its actions are claimed, run and answered on that connection', async () => {
    const { desktop, host, server, calls, executor, transfers, invocations, opens } = await setup()
    const connectionId = `member:${host.environmentId}`

    await invocations.connect(host.key)
    await vi.waitFor(() => expect(calls.some((call) => call.method === 'session.respondHostAction')).toBe(true), { timeout: 10_000 })

    // The host knows its caller from the channel: this desktop, as a member.
    expect(new Set(calls.map((call) => `${call.caller}:${call.mesh}`))).toEqual(new Set([`${desktop.key}:true`]))
    expect(executor).toHaveBeenCalledTimes(1)
    expect(executor.mock.calls[0]![0]).toMatchObject({ actionId: 'a1', toolName: 'browser_snapshot' })
    expect(executor.mock.calls[0]![2]).toBe(connectionId)
    expect(calls.find((call) => call.method === 'session.respondHostAction')!.payload).toMatchObject({ actionId: 'a1', claimToken: 'token', outcome: 'succeeded' })
    expect(transfers.start).toHaveBeenCalledWith(connectionId)

    // The connection is what the executor's file and confirmation calls go over.
    expect(invocations.resolve(connectionId)).toMatchObject({ environmentId: host.environmentId })
    expect(invocations.resolve(connectionId)!.gateway.syncZone()).toEqual({ syncRoot: '/sync', os: 'linux' })
    await invocations.link(host.environmentId)!.rpc('invocation.raiseInteraction', { actionId: 'a1', question: 'Run?' })
    expect(calls.at(-1)).toMatchObject({ method: 'invocation.raiseInteraction', caller: desktop.key })

    // Asked again while the host answers on the connection, it opens nothing more.
    await invocations.connect(host.key)
    expect(opens()).toBe(1)
    expect(server.connectedClients()).toHaveLength(1)
    expect(calls.at(-1)).toMatchObject({ method: 'environment.health' })
  }, 30_000)

  it('stops serving when the connection closes, and connects again when asked again', async () => {
    const { host, server, transfers, invocations, opens } = await setup()
    const connectionId = `member:${host.environmentId}`
    await invocations.connect(host.key)
    for (const client of server.connectedClients()) server.closeSocketsForClient(client.clientSessionId)
    await vi.waitFor(() => expect(invocations.resolve(connectionId)).toBeNull(), { timeout: 10_000 })
    expect(invocations.link(host.environmentId)).toBeNull()
    expect(transfers.stop).toHaveBeenCalledWith(connectionId)

    await invocations.connect(host.key)
    expect(opens()).toBe(2)
    expect(invocations.resolve(connectionId)).not.toBeNull()
  }, 30_000)

  it('is dialed again unasked while this desktop still owes it a file, a few times and no more', async () => {
    const { host, server, invocations, owed, reachable, opens, dials } = await setup()
    const connectionId = `member:${host.environmentId}`
    const drop = async () => {
      for (const client of server.connectedClients()) server.closeSocketsForClient(client.clientSessionId)
      await vi.waitFor(() => expect(server.connectedClients()).toHaveLength(0), { timeout: 10_000 })
    }
    await invocations.connect(host.key)
    // Nothing owed: the connection stays closed until the host asks again.
    await drop()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(opens()).toBe(1)
    expect(invocations.resolve(connectionId)).toBeNull()

    // A file is owed when the connection closes: this desktop opens it again for the file.
    await invocations.connect(host.key)
    owed.value = true
    await drop()
    await vi.waitFor(() => expect(opens()).toBe(3), { timeout: 10_000 })
    await vi.waitFor(() => expect(invocations.resolve(connectionId)).not.toBeNull(), { timeout: 10_000 })

    // The host cannot be reached: the tries are counted across closes, and end.
    reachable.value = false
    const asked = dials()
    await drop()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(dials()).toBe(asked + 1)
    expect(invocations.resolve(connectionId)).toBeNull()
  }, 30_000)

  it('is dialed for another member that asks only so often, and for itself whenever it asks', async () => {
    const { host, invocations, reachable, dials } = await setup()
    reachable.value = false
    const dialed = (askedBy?: string) => invocations.connect(host.key, askedBy).then(() => null, (error: { message?: string }) => error.message)
    // Six dials for one member within a minute, each tried; the seventh is not.
    for (let index = 0; index < 6; index += 1) expect(await dialed('Between-Key')).toBe('the member names no way to reach it')
    expect(dials()).toBe(6)
    expect(await dialed('between-key')).toBe('asked to connect to session hosts too often')
    expect(dials()).toBe(6)
    // Another member's requests, and the session host's own, are counted apart.
    expect(await dialed('elsewhere-key')).toBe('the member names no way to reach it')
    expect(await dialed(host.key)).toBe('the member names no way to reach it')
    expect(await dialed()).toBe('the member names no way to reach it')
    expect(dials()).toBe(9)
  })

  it('is refused when it is no member of this desktop\'s mesh, cannot be reached, or this desktop is in no mesh', async () => {
    const { desktop, host, executor, invocations, reachable, opens } = await setup()
    await expect(invocations.connect('ab'.repeat(32))).rejects.toMatchObject({ code: 'unavailable', message: 'the session host is no member of this mesh' })
    // This desktop is not its own session host.
    await expect(invocations.connect(desktop.key)).rejects.toMatchObject({ code: 'unavailable' })
    reachable.value = false
    await expect(invocations.connect(host.key)).rejects.toMatchObject({ code: 'unavailable', message: 'the member names no way to reach it' })
    setActiveMeshDomain(null)
    await expect(invocations.connect(host.key)).rejects.toMatchObject({ code: 'unavailable', message: 'this device is in no mesh' })
    expect(opens()).toBe(0)
    expect(executor).not.toHaveBeenCalled()
  }, 30_000)
})
