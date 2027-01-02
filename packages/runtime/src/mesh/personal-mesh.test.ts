import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ALL_AUTH_SCOPES, DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION } from '@superone/shared/environment'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { generateEd25519KeyPair, verifyPayload } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import { AuthService } from '../server/auth-service'
import { createConnectionRpc } from '../server/connection-rpc'
import { loadOrCreateIdentity } from '../server/identity'
import { nodeIdentityPaths } from '../server/node-paths'
import { dispatchRpc } from '../server/rpc-dispatch'
import { startNodeServer } from '../server/node-server'
import { acceptMeshJoin, applyAcceptedJoin, signMeshJoin } from './admission'
import { createMeshChannelAccept } from './channel-accept'
import { meshOfferChains, writeMeshGrants } from './delegations'
import { watchDeviceMeshOffers, watchMeshGrants } from './grant-watch'
import { onlineMeshHomes, personalMeshHome, readPersonalMeshSettings, writePersonalMeshSettings } from './homes'
import { meshRpcPort } from './index'
import { admitMeshJoinFrame, MESH_JOIN_REJECTED, MESH_JOIN_REQUEST, MESH_JOIN_ROSTER } from './join'
import { effectiveCapabilityGrants, setMeshMemberBlocks, writeMeshDisabledCapabilities } from './local-limits'
import { connectMeshMember } from './member-client'
import { createMeshMemberLinks, exchangeMeshOffers } from './member-links'
import { runInstructedJoin } from './move'
import { createOnlineMeshLinks } from './online-meshes'
import { admittedCapabilityGrants, recordPassedOnSteps } from './passed-on-grants'
import { createMemberRpcRouter } from './member-router'
import { meshMemberConnected, recordMeshPeerReport, resetMeshPeerLinksForTests, signMeshBind, watchDeviceMeshPresence } from './peer-links'
import { exchangeMeshRouteHints, meshMemberIsWorker, publishMeshRouteHints, republishMeshRouteHints, resetMeshRouteHintsForTests } from './route-hints'
import { rawPublicKeyFromPem, signMeshRecord } from './sign'
import {
  createMesh,
  createPersonalMesh,
  forgetPersonalMesh,
  leavePersonalMesh,
  listMeshes,
  meshHomeById,
  meshStatus,
  readMeshDocument,
  removeMeshMember,
  returnToPersonalMesh,
  setMeshMemberController,
  setPersonalMeshWorker,
  settlePersonalMeshWorker,
  syncMeshRecords,
} from './store'

beforeAll(() => setCryptoBackend(nodeChannelCrypto()))

const dirs: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  resetMeshRouteHintsForTests()
  resetMeshPeerLinksForTests()
  for (const close of closers.splice(0).reverse()) await close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function device(label: string) {
  const nodeHome = mkdtempSync(join(tmpdir(), `superone-personal-${label}-`))
  dirs.push(nodeHome)
  const identity = loadOrCreateIdentity(nodeHome, label)
  return { nodeHome, identity, key: identity.publicKeyFingerprint, label }
}
type Device = ReturnType<typeof device>

/** `joining` joins the personal mesh at `home`; returns its own home of that mesh. */
function join_(home: string, joining: Device, options: { kind?: string; controller?: boolean; worker?: boolean } = {}): string {
  const roster = options.kind === 'node' ? null : generateEd25519KeyPair()
  const meshId = meshStatus(home).meshId!
  const body = {
    meshId,
    roomId: 'room',
    code: '123456',
    key: joining.key,
    publicKey: Buffer.from(rawPublicKeyFromPem(joining.identity.publicKeyPem)).toString('hex'),
    environmentId: joining.identity.environmentId,
    name: joining.label,
    kind: options.kind ?? 'desktop',
    ...(roster ? { rosterKey: Buffer.from(roster.publicKeyRaw).toString('hex') } : {}),
  }
  const { entry } = acceptMeshJoin(home, { ...body, signature: signMeshJoin(joining.identity.privateKeyPem, body) }, options.controller)
  applyAcceptedJoin(joining.nodeHome, readMeshDocument(home)!, entry.issuer, {
    ...(roster ? { rosterPem: roster.privateKeyPem } : {}),
    ...(options.worker === undefined ? {} : { worker: options.worker }),
  })
  return personalMeshHome(joining.nodeHome, meshId)
}

const capabilities = (home: string, member: Device) => effectiveCapabilityGrants(home, member.key).map((grant) => grant.capability).sort()
const sync = (from: string, to: string) => syncMeshRecords(to, readMeshDocument(from)!.records)

/** Serve `host` to the members of its meshes; returns how one dials it from its own home of a mesh. */
async function serve(host: Device) {
  const db = openNodeDatabase(join(host.nodeHome, 'state.sqlite'))
  const auth = new AuthService(db, host.identity)
  const server = await startNodeServer({
    identity: host.identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    dispatchRpc,
    verifyDeviceProof: verifyPayload,
    createRpcContext: () => ({
      hooks: { experimentalMeshEnabled: () => true },
      mesh: meshRpcPort(host.nodeHome),
      identity: host.identity,
      idempotency: { payloadHash: () => 'hash', runExclusive: (_c: string, _m: string, _k: string, _h: string, run: () => Promise<unknown>) => run() },
    }) as never,
    onClientDisconnected: () => {},
    meshChannel: createMeshChannelAccept({
      nodeHome: host.nodeHome,
      privateKeyPem: host.identity.privateKeyPem,
      enabled: () => true,
      hold: (fingerprint, home) => auth.meshSessionHold(fingerprint, home),
      sessions: auth,
    }),
  })
  closers.push(async () => { await server.close().catch(() => {}); db.close() })
  const url = `${server.url.replace(/^http/, 'ws')}/ws`
  const dial = async (home: string) => {
    const connection = await connectMeshMember({ nodeHome: home, member: meshStatus(home).members!.find((row) => row.key === host.key)!, open: () => new WebSocket(url) as never, relayLegs: 0 })
    closers.push(() => connection.close())
    return connection
  }
  return { dial, auth, url, server }
}

describe('a personal mesh', () => {
  it('lets controllers use workers in full, and nothing else', () => {
    const mac = device('mac')
    const vps = device('vps')
    const laptop = device('laptop')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home', name: 'mac' })
    const onLaptop = join_(home, laptop)
    const onVps = join_(home, vps, { kind: 'node' })
    sync(home, onLaptop)

    expect(meshStatus(home)).toMatchObject({ type: 'personal', name: 'Home' })
    expect(capabilities(home, laptop)).toEqual(['*', 'access'])
    expect(capabilities(onVps, mac)).toEqual(['*', 'access'])
    // A machine that only works for the others can use none of them.
    expect(capabilities(home, vps)).toEqual([])
    expect(capabilities(onLaptop, vps)).toEqual([])
    // Roles decide: a grant cannot add to them.
    expect(writeMeshGrants(home, { memberFingerprint: vps.key, grants: [{ capability: 'agent' }] }, mac.key)).toMatchObject({ ok: false })
    expect(capabilities(home, vps)).toEqual([])
  })

  it('changes the controller role from another managing device, and the worker role only on the device', () => {
    const mac = device('mac')
    const vps = device('vps')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const onVps = join_(home, vps, { kind: 'node' })
    // A node manages nothing, so it cannot make itself a controller.
    expect(() => setMeshMemberController(onVps, vps.key, true)).toThrow()

    setMeshMemberController(home, vps.key, true)
    sync(home, onVps)
    expect(capabilities(home, vps)).toEqual(['*', 'access'])
    expect(() => removeMeshMember(onVps, { key: mac.key, epoch: 1 })).toThrow()

    setPersonalMeshWorker(home, false)
    expect(capabilities(home, vps)).toEqual([])
    setPersonalMeshWorker(home, true)
    setMeshMemberController(home, vps.key, false)
    sync(home, onVps)
    expect(capabilities(home, vps)).toEqual([])
    expect(() => setPersonalMeshWorker(onVps, false)).toThrow('at least one role')
  })

  it('lets a device give up its controller role, which only another one gives back', () => {
    const mac = device('mac')
    const desk = device('desk')
    const vps = device('vps')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    join_(home, vps, { kind: 'node', controller: true })
    // A node manages nothing, so the mesh would be left without a manager.
    expect(() => setMeshMemberController(home, mac.key, false)).toThrow('another controller')
    const onDesk = join_(home, desk)
    setPersonalMeshWorker(onDesk, false)
    expect(() => setMeshMemberController(onDesk, desk.key, false)).toThrow('at least one role')
    setPersonalMeshWorker(onDesk, true)
    const phone = device('phone')
    join_(onDesk, phone, { kind: 'phone' })

    setMeshMemberController(onDesk, desk.key, false)
    sync(onDesk, home)
    expect(capabilities(home, desk)).toEqual([])
    expect(capabilities(onDesk, mac)).toEqual(['*', 'access'])
    expect(() => setMeshMemberController(onDesk, desk.key, true)).toThrow('only another controller')
    expect(() => removeMeshMember(onDesk, { key: mac.key, epoch: 1 })).toThrow('cannot change the roster')

    // Given back, it manages the mesh with its new key.
    setMeshMemberController(home, desk.key, true)
    sync(home, onDesk)
    removeMeshMember(onDesk, { key: vps.key, epoch: 1 })
    sync(onDesk, home)
    expect(meshStatus(home).members!.map((row) => row.key).sort()).toEqual([mac.key, desk.key, phone.key].sort())

    // Removed after giving up again: what it admitted stays.
    setMeshMemberController(onDesk, desk.key, false)
    sync(onDesk, home)
    removeMeshMember(home, { key: desk.key, epoch: meshStatus(home).members!.find((row) => row.key === desk.key)!.epoch })
    expect(meshStatus(home).members!.map((row) => row.key).sort()).toEqual([mac.key, phone.key].sort())
  })

  it('keeps one role when neither end chose any', () => {
    const mac = device('mac')
    const desk = device('desk')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    expect(readPersonalMeshSettings(join_(home, desk, { controller: false, worker: false })).worker).toBe(true)
  })

  it('removes a device that then can use and restore nothing', () => {
    const mac = device('mac')
    const laptop = device('laptop')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const onLaptop = join_(home, laptop)
    removeMeshMember(home, { key: laptop.key, epoch: meshStatus(home).members!.find((row) => row.key === laptop.key)!.epoch })
    expect(capabilities(home, laptop)).toEqual([])
    // It still holds its roster key, and tries to come back with it.
    try { setMeshMemberController(onLaptop, laptop.key, true) } catch { /* refused on its side already */ }
    const sent = readMeshDocument(onLaptop)?.records ?? []
    syncMeshRecords(home, sent)
    expect(meshStatus(home).members!.map((row) => row.key)).toEqual([mac.key])
    sync(home, onLaptop)
    expect(listMeshes(laptop.nodeHome)).toEqual([])
  })

  it('tells every member whether a device is a worker', () => {
    const mac = device('mac')
    const laptop = device('laptop')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const onLaptop = join_(home, laptop)
    publishMeshRouteHints(home, [])
    expect(meshMemberIsWorker(onLaptop, mac.key)).toBeUndefined()
    exchangeMeshRouteHints(onLaptop, mac.key, exchangeMeshRouteHints(home, laptop.key, []))
    expect(meshMemberIsWorker(onLaptop, mac.key)).toBe(true)
    setPersonalMeshWorker(home, false)
    republishMeshRouteHints(home)
    exchangeMeshRouteHints(onLaptop, mac.key, exchangeMeshRouteHints(home, laptop.key, []))
    expect(meshMemberIsWorker(onLaptop, mac.key)).toBe(false)
  })

  it('lets its members in by role alone, whatever the switch over paired devices says', async () => {
    const mac = device('mac')
    const laptop = device('laptop')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const onLaptop = join_(home, laptop)
    const { dial, auth } = await serve(mac)
    const open = await dial(onLaptop)
    auth.setAccessPaused(true)
    await expect(open.rpc('access.listGrants')).resolves.toBeTruthy()
    const again = await dial(onLaptop)
    await expect(again.rpc('access.listGrants')).resolves.toBeTruthy()
    // The managed slot next to it is closed.
    expect(auth.meshSessionHold(laptop.key, mac.nodeHome)).toMatchObject({ paused: true })
    setPersonalMeshWorker(home, false)
    const after = await dial(onLaptop)
    await expect(after.rpc('access.listGrants')).rejects.toThrow()
  })

  it('takes the worker role once from a device that let nobody control it before the role decided that', () => {
    const mac = device('mac')
    const friend = device('friend')
    const { home: own } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const workerOnly = join_(createPersonalMesh(friend.nodeHome, { meshName: 'Farm' }).home, mac, { controller: false })
    const written = (home: string, settings: object) => writeFileSync(join(home, 'mesh-settings.json'), JSON.stringify(settings))
    const settings = () => [own, workerOnly].map((home) => { const { worker, left } = readPersonalMeshSettings(home); return { worker, left } })
    for (const home of [own, workerOnly]) written(home, { worker: true, left: false })

    settlePersonalMeshWorker(mac.nodeHome, false)
    // It keeps a role where it has another one, and leaves where it has none.
    expect(settings()).toEqual([{ worker: false, left: false }, { worker: true, left: true }])

    // What the user chooses from then on stays.
    setPersonalMeshWorker(own, true)
    returnToPersonalMesh(workerOnly)
    settlePersonalMeshWorker(mac.nodeHome, false)
    expect(settings()).toEqual([{ worker: true, left: false }, { worker: true, left: false }])
  })

  it('keeps the worker role of a device that could be controlled', () => {
    const mac = device('mac')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    writeFileSync(join(home, 'mesh-settings.json'), JSON.stringify({ worker: true, left: false }))
    settlePersonalMeshWorker(mac.nodeHome, true)
    settlePersonalMeshWorker(mac.nodeHome, false)
    expect(readPersonalMeshSettings(home)).toMatchObject({ worker: true, left: false })
  })

  it('turns away a device too old to know personal meshes', () => {
    const mac = device('mac')
    const { home, status } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const old = device('old')
    const body = {
      meshId: status.meshId!, roomId: 'room', code: '123456', key: old.key,
      publicKey: Buffer.from(rawPublicKeyFromPem(old.identity.publicKeyPem)).toString('hex'),
      environmentId: old.identity.environmentId, name: 'old', kind: 'desktop',
    }
    const signed = { ...body, signature: signMeshJoin(old.identity.privateKeyPem, body) }
    const replies: Array<{ type: string; body?: Record<string, unknown> }> = []
    const room = { channelId: 'room', meshId: status.meshId!, code: '123456' }
    const reply = (type: string, sent?: Record<string, unknown>) => { replies.push({ type, body: sent }) }
    expect(admitMeshJoinFrame(home, room, { type: MESH_JOIN_REQUEST, body: signed }, reply)).toMatchObject({ ok: false })
    expect(replies.at(-1)).toMatchObject({ type: MESH_JOIN_REJECTED, body: { message: expect.stringContaining('update SuperOne') } })
    expect(admitMeshJoinFrame(home, room, { type: MESH_JOIN_REQUEST, body: { ...signed, meshTypes: ['managed', 'personal'] } }, reply)).toMatchObject({ ok: true })
    expect(replies.at(-1)?.type).toBe(MESH_JOIN_ROSTER)
  })
})

describe('several meshes at once', () => {
  it('keeps them online together, and what a device may do in one is not read in another', () => {
    const shared = device('shared')
    const friend = device('friend')
    const own = createPersonalMesh(shared.nodeHome, { meshName: 'Mine' })
    const theirs = createPersonalMesh(friend.nodeHome, { meshName: 'Ours' })
    createMesh(shared.nodeHome, { name: 'shared', kind: 'desktop' })
    const inTheirs = join_(theirs.home, shared)

    expect(onlineMeshHomes(shared.nodeHome)).toHaveLength(3)
    expect(listMeshes(shared.nodeHome).map((mesh) => [mesh.type, mesh.left])).toEqual([['managed', false], ['personal', false], ['personal', false]])
    expect(capabilities(inTheirs, friend)).toEqual(['*', 'access'])
    expect(capabilities(own.home, friend)).toEqual([])
    expect(capabilities(shared.nodeHome, friend)).toEqual([])

    leavePersonalMesh(inTheirs)
    expect(capabilities(inTheirs, friend)).toEqual([])
    expect(meshHomeById(shared.nodeHome, theirs.status.meshId)).toBeNull()
    expect(onlineMeshHomes(shared.nodeHome)).toHaveLength(2)
    returnToPersonalMesh(inTheirs)
    expect(capabilities(inTheirs, friend)).toEqual(['*', 'access'])
    forgetPersonalMesh(inTheirs)
    expect(listMeshes(shared.nodeHome)).toHaveLength(2)
    // The device stays the same one in the meshes that are left.
    expect(loadOrCreateIdentity(own.home).publicKeyFingerprint).toBe(shared.key)
  })

  it('serves each member in the mesh it came in by', async () => {
    const shared = device('shared')
    const friend = device('friend')
    const phone = device('laptop')
    const own = createPersonalMesh(shared.nodeHome, { meshName: 'Mine' })
    const theirs = createPersonalMesh(friend.nodeHome, { meshName: 'Ours' })
    const inTheirs = join_(theirs.home, shared)
    const inOwn = join_(own.home, phone)

    const { dial } = await serve(shared)
    const roster = async (home: string) =>
      (await (await dial(home)).rpc('mesh.roster', {}) as { members: Array<{ key: string }> }).members.map((row) => row.key).sort()

    expect(await roster(theirs.home)).toEqual([friend.key, shared.key].sort())
    expect(await roster(inOwn)).toEqual([phone.key, shared.key].sort())
    // In the friend's mesh this device stops being a worker; its own mesh is untouched.
    setPersonalMeshWorker(inTheirs, false)
    await expect((await dial(theirs.home)).rpc('access.listGrants', {})).rejects.toThrow()
    await expect((await dial(inOwn)).rpc('access.listGrants', {})).resolves.toBeTruthy()
  })

  it('tells a connected device at once that a controller role was given up, or taken away', async () => {
    const mac = device('mac')
    const desk = device('desk')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const onDesk = join_(home, desk)
    const { dial } = await serve(mac)
    const exchange = async () => {
      const connection = await dial(onDesk)
      await connection.rpc('mesh.roster', {})
      return () => exchangeMeshOffers({
        nodeHome: onDesk, memberKey: mac.key, offered: [], rpc: (method, payload) => connection.rpc(method, payload), descriptor: async () => ({ members: [] }),
      })
    }
    const afterGivingUp = await exchange()
    expect(capabilities(home, desk)).toEqual(['*', 'access'])
    setMeshMemberController(onDesk, desk.key, false)
    // The host ends the connection that held the role, so the exchange itself may not finish.
    await afterGivingUp().catch(() => {})
    expect(capabilities(home, desk)).toEqual([])

    const afterRestoring = await exchange()
    setMeshMemberController(home, desk.key, true)
    await afterRestoring().catch(() => {})
    expect(meshStatus(onDesk).members!.find((row) => row.key === desk.key)).toMatchObject({ controller: true, admin: true })
  })

  it('exchanges rosters with a member only when they differ', async () => {
    const mac = device('mac')
    const desk = device('desk')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const onDesk = join_(home, desk)
    const connection = await (await serve(mac)).dial(onDesk)
    const sent: string[] = []
    const exchange = () => exchangeMeshOffers({
      nodeHome: onDesk, memberKey: mac.key, offered: [], descriptor: async () => ({ members: [] }),
      rpc: (method, payload) => { sent.push(method); return connection.rpc(method, payload) },
    })
    await exchange()
    expect(sent).toEqual(['mesh.offers'])
    const phone = device('phone')
    join_(home, phone, { kind: 'phone' })
    await exchange()
    expect(sent.slice(1)).toEqual(['mesh.offers', 'mesh.sync', 'mesh.offers'])
    expect(meshStatus(onDesk).rosterHash).toBe(meshStatus(home).rosterHash)
    expect(meshStatus(onDesk).members!.map((row) => row.key)).toContain(phone.key)
  })

  it('refuses a call over a mesh channel that names another mesh', async () => {
    const shared = device('shared')
    const desk = device('desk')
    const own = createPersonalMesh(shared.nodeHome, { meshName: 'Mine' })
    const other = createPersonalMesh(shared.nodeHome, { meshName: 'Other' })
    const inOwn = join_(own.home, desk)
    join_(other.home, desk)
    const connection = await (await serve(shared)).dial(inOwn)
    const rosterIn = (meshId?: string) => connection.rpc<{ meshId?: string }>('mesh.roster', {}, undefined, undefined, undefined, meshId)
    expect((await rosterIn()).meshId).toBe(own.status.meshId)
    expect((await rosterIn(own.status.meshId)).meshId).toBe(own.status.meshId)
    await expect(rosterIn(other.status.meshId)).rejects.toMatchObject({ code: 'failed_precondition' })
  })

  it('routes a call in the mesh it names, not the one its client bound last', async () => {
    const shared = device('shared')
    const worker = device('worker')
    const desk = device('desk')
    const { home } = createPersonalMesh(shared.nodeHome, { meshName: 'Mine' })
    const other = createPersonalMesh(shared.nodeHome, { meshName: 'Other' })
    const onWorker = join_(home, worker)
    join_(home, desk)
    join_(other.home, desk)
    recordMeshPeerReport(home, worker.key, { offered: [], granted: [], chains: meshOfferChains(onWorker, shared.key) })
    const rpc = vi.fn(async () => ({ ok: true }))
    const router = createMemberRpcRouter((environmentId) => ({ environmentId, client: { rpc } as never, follow: vi.fn() }), {
      meshHome: (meshId) => meshHomeById(shared.nodeHome, meshId),
    })
    closers.push(() => router.close())
    const route = router.open({ clientSessionId: 'paired', scopes: [...ALL_AUTH_SCOPES], meshFingerprint: desk.key, meshId: other.status.meshId } as never)
    const meshId = meshStatus(home).meshId!
    const ask = (named?: string) => route.dispatch(worker.identity.environmentId, 'environment.systemInfo', {}, named ? { meshId: named } : {})
    expect((await ask()).error?.code).toBe('forbidden')
    expect(rpc).not.toHaveBeenCalled()
    expect(await ask(meshId)).toEqual({ result: { ok: true } })
    // Sent on in the same mesh.
    expect(rpc).toHaveBeenCalledWith('environment.systemInfo', {}, worker.identity.environmentId, undefined, [desk.key], meshId)
  })

  it('keeps what a device admitted when it gave up its role and joins again only to work', () => {
    const mac = device('mac')
    const desk = device('desk')
    const phone = device('phone')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const onDesk = join_(home, desk)
    join_(onDesk, phone, { kind: 'phone' })
    const keys = (at: string) => meshStatus(at).members!.map((row) => row.key).sort()
    setMeshMemberController(onDesk, desk.key, false)
    sync(onDesk, home)
    join_(home, desk, { controller: false })
    expect(keys(home)).toEqual([mac.key, desk.key, phone.key].sort())
    setMeshMemberController(home, desk.key, true)

    // The creator too, whose first entry every other one leads back to.
    const back = personalMeshHome(desk.nodeHome, meshStatus(home).meshId!)
    sync(home, back)
    setMeshMemberController(home, mac.key, false)
    sync(home, back)
    join_(back, mac, { controller: false })
    expect(keys(back)).toEqual([mac.key, desk.key, phone.key].sort())
    expect(meshStatus(back).members!.find((row) => row.key === mac.key)).toMatchObject({ controller: false, admin: false })
  })

  it('applies what the device itself limits in every mesh, and tells each of them', () => {
    const mac = device('mac')
    const laptop = device('laptop')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    join_(home, laptop)
    const told = vi.fn()
    const ended = vi.fn()
    const stops = [watchDeviceMeshOffers(mac.nodeHome, told), watchMeshGrants(home, laptop.key, ended)]
    writeMeshDisabledCapabilities(mac.nodeHome, ['agent', 'access'])
    for (const stop of stops) stop()
    expect(capabilities(home, laptop)).toContain('browser')
    expect(capabilities(home, laptop)).not.toEqual(expect.arrayContaining(['agent']))
    expect(capabilities(home, laptop)).not.toContain('access')
    expect(capabilities(home, laptop)).not.toContain('*')
    expect(ended).toHaveBeenCalled()
    expect(told).toHaveBeenCalled()
    // A limit of one mesh adds to it.
    writeMeshDisabledCapabilities(home, ['browser'])
    expect(capabilities(home, laptop)).not.toContain('browser')
    expect(capabilities(home, laptop)).not.toContain('agent')
  })

  it('withholds what it blocks for a member also when another controller passes it on', () => {
    const server = device('server')
    const middle = device('middle')
    const viewer = device('viewer')
    const { home } = createPersonalMesh(server.nodeHome, { meshName: 'Home' })
    join_(home, middle)
    join_(home, viewer)
    // No app signs such a step in a personal mesh, and a changed one could.
    const step = (capability: string) => signMeshRecord(middle.identity.privateKeyPem, {
      typ: 'delegation' as const, meshId: meshStatus(home).meshId!, issuer: middle.key, issuedAt: Date.now(), from: middle.key, to: viewer.key, capability,
    })
    recordPassedOnSteps(home, middle.key, [step('agent'), step('browser')])
    setMeshMemberBlocks(server.nodeHome, viewer.key, ['agent'])
    const admitted = admittedCapabilityGrants(home, viewer.key).map((grant) => grant.capability)
    // Once by its own role, and once through the other controller.
    expect(admitted.filter((capability) => capability === 'browser')).toHaveLength(2)
    expect(admitted).not.toContain('agent')
    expect(admitted).not.toContain('*')
  })

  it('reads a roster once until its file changes', () => {
    const mac = device('mac')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const file = nodeIdentityPaths(home).meshRoster
    utimesSync(file, 1_000, 1_000)
    const document = readMeshDocument(home)
    expect(readMeshDocument(home)).toBe(document)
    // As another process would: the file alone tells.
    writeFileSync(file, readFileSync(file))
    expect(readMeshDocument(home)).not.toBe(document)
    expect(readMeshDocument(home)).toEqual(document)
    rmSync(home, { recursive: true })
    expect(meshStatus(home).inMesh).toBe(false)
  })

  it('runs a join a manager phone asks for while the device is in personal meshes only', async () => {
    const mac = device('mac')
    const { status } = createPersonalMesh(mac.nodeHome, { meshName: 'Home' })
    const openSocket = vi.fn(() => { throw new Error('dialed') })
    await expect((async () => runInstructedJoin(mac.nodeHome, {
      typ: 'move', action: 'join', trustMeshId: status.meshId!, issuer: mac.key, member: mac.key, issuedAt: Date.now(), sig: '',
      join: { meshId: 'ab'.repeat(32), roomId: 'room', code: '123456', relayUrl: 'wss://relay.example', tempKeyHex: 'cd'.repeat(32) },
    }, { openSocket }))()).rejects.toThrow('dialed')
  })

  it('answers a paired client in the mesh its call names', async () => {
    const shared = device('shared')
    const desk = device('desk')
    const own = createPersonalMesh(shared.nodeHome, { meshName: 'Mine' })
    const other = createPersonalMesh(shared.nodeHome, { meshName: 'Other' })
    join_(own.home, desk)
    join_(other.home, desk)
    const replies: Array<{ requestId: string; result?: { meshId?: string }; error?: { code: string } }> = []
    const client = { clientSessionId: 'paired', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'd', devicePublicKeyPem: 'p' }
    const rpc = createConnectionRpc({
      identity: shared.identity, client: client as never, route: 'lan', surface: 'desktop', dispatch: dispatchRpc,
      wire: {
        reply: (frame: unknown) => { replies.push(frame as never) }, push() {}, startFraming() {}, tunnel() {}, read: () => undefined,
        flow: { congested: () => false, onDrain: () => () => {}, budgetBytes: 1024 }, close() {},
      },
      context: { hooks: { experimentalMeshEnabled: () => true }, mesh: meshRpcPort(shared.nodeHome), identity: shared.identity, client } as never,
      isRevoked: () => false, close: () => {},
    })
    closers.push(() => rpc.dispose())
    let id = 0
    const call = async (method: string, payload: unknown, meshId?: string) => {
      const requestId = `r${++id}`
      await rpc(() => ({ type: 'rpc', requestId, environmentId: shared.identity.environmentId, protocolVersion: PROTOCOL_GENERATION.current, method, payload, ...(meshId ? { meshId } : {}) }))
      return replies.find((row) => row.requestId === requestId)
    }
    await rpc(() => ({ type: 'handshake', requestId: 'hello', payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } } }))
    const bind = (meshId: string) => call('mesh.bind', { proof: signMeshBind(desk.identity.privateKeyPem, { member: desk.key, host: shared.key, client: 'paired', meshId }) })
    const meshOf = async (meshId?: string) => {
      const reply = await call('mesh.roster', {}, meshId)
      return reply?.error?.code ?? reply?.result?.meshId
    }
    await bind(own.status.meshId!)
    // Bound in one mesh only, a call in another is refused and not served in the one it is bound in.
    expect(await meshOf(other.status.meshId)).toBe('failed_precondition')
    await bind(other.status.meshId!)
    expect(await meshOf()).toBe(other.status.meshId)
    expect(await meshOf(own.status.meshId)).toBe(own.status.meshId)
    // The payload names no mesh.
    expect((await call('mesh.roster', { meshId: own.status.meshId }))?.result?.meshId).toBe(other.status.meshId)
    // Left meanwhile, by another process say: no other mesh answers for it.
    createMesh(shared.nodeHome, { name: 'shared' })
    writePersonalMeshSettings(other.home, { left: true })
    expect(await meshOf()).toBe('not_found')
    expect(await meshOf(other.status.meshId)).toBe('failed_precondition')
    expect(await meshOf(own.status.meshId)).toBe(own.status.meshId)
  })

  it('records relay routes on the genesis entry of a personal mesh', () => {
    const mac = device('mac')
    const { home, status } = createPersonalMesh(mac.nodeHome, {
      meshName: 'Home',
      name: 'mac',
      routes: [{ url: 'wss://relay.example' }],
    })
    expect(status.members?.[0]?.routes).toEqual([{ url: 'wss://relay.example' }])
    expect(meshStatus(home).members?.[0]?.routes).toEqual([{ url: 'wss://relay.example' }])
  })

  it('keeps links between controller-only devices, tracks presence, and syncs roster changes', async () => {
    const mac = device('mac')
    const desk = device('desk')
    const worker = device('worker')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home', name: 'mac' })
    const onDesk = join_(home, desk, { controller: true, worker: false })
    setPersonalMeshWorker(home, false)

    const deskServer = await serve(desk)
    const presenceEvents: number[] = []
    const stopPresence = watchDeviceMeshPresence(mac.nodeHome, () => presenceEvents.push(Date.now()))
    closers.push(stopPresence)
    const links = createMeshMemberLinks({
      nodeHome: home,
      enabled: () => true,
      offered: () => ['agent'],
      routesOf: (member) => member.key === desk.key
        ? [{ id: 'listener', relayLegs: 0, open: () => new WebSocket(deskServer.url) as never }]
        : [],
      intervalMs: 60_000,
    })
    closers.push(() => links.stop())

    await links.sync()
    expect(meshMemberConnected(home, desk.key)).toBe(true)
    expect(meshMemberConnected(onDesk, mac.key)).toBe(true)
    expect(presenceEvents.length).toBeGreaterThanOrEqual(1)
    expect(await links.refresh(desk.key)).toEqual([{ key: desk.key, name: 'desk', status: 'connected' }])

    join_(onDesk, worker, { kind: 'node', controller: false })
    await vi.waitFor(() => expect(meshStatus(home).members?.map((member) => member.key)).toContain(worker.key), { timeout: 5_000 })

    setPersonalMeshWorker(home, true)
    setMeshMemberController(home, mac.key, false)
    await vi.waitFor(() => expect(meshMemberConnected(home, desk.key)).toBe(false), { timeout: 5_000 })
  }, 15_000)

  it('marks a controller-only peer offline once its link closes', async () => {
    const mac = device('mac')
    const desk = device('desk')
    const { home } = createPersonalMesh(mac.nodeHome, { meshName: 'Home', name: 'mac' })
    join_(home, desk, { controller: true, worker: false })
    setPersonalMeshWorker(home, false)

    const deskServer = await serve(desk)
    const links = createMeshMemberLinks({
      nodeHome: home,
      enabled: () => true,
      offered: () => ['agent'],
      routesOf: (member) => member.key === desk.key
        ? [{ id: 'listener', relayLegs: 0, open: () => new WebSocket(deskServer.url) as never }]
        : [],
      intervalMs: 60_000,
    })
    closers.push(() => links.stop())

    await links.sync()
    expect(meshMemberConnected(home, desk.key)).toBe(true)
    await deskServer.server.close()
    await vi.waitFor(() => expect(meshMemberConnected(home, desk.key)).toBe(false), { timeout: 5_000 })
  }, 15_000)

  it('starts the links of the managed slot again when its mesh changes', () => {
    const mac = device('mac')
    const observed: Array<string | undefined> = []
    const stop = vi.fn()
    const links = createOnlineMeshLinks({
      nodeHome: mac.nodeHome, enabled: () => true, offered: () => [],
      observe: (home) => { observed.push(meshStatus(home).meshId); return { stop } },
    })
    closers.push(() => links.stop())
    expect(links.knows('none')).toBe(false)
    const meshId = createMesh(mac.nodeHome, { name: 'mac' }).meshId
    expect(links.knows('none')).toBe(false)
    expect(links.knows('none')).toBe(false)
    expect(observed).toEqual([undefined, meshId])
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
