import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { verifyPayload } from '@superone/runtime/crypto/crypto-util'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { addMeshMember, createMesh, createMeshChannelAccept, meshStatus, pemFromRawPublicKey, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { meshOfferChains, writeMeshGrants } from '@superone/runtime/mesh/delegations'
import { recordMeshPeerReport, resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { AuthService } from '@superone/runtime/server/auth-service'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { startNodeServer } from '@superone/runtime/server/node-server'
import type { HostRpcContext } from '@superone/runtime/server/rpc-context'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { DesktopMemberLinks } from './desktop-member-links'

beforeAll(() => { setCryptoBackend(nodeChannelCrypto()) })

const dirs: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  setActiveMeshDomain(null)
  for (const close of closers.splice(0).reverse()) await close()
  resetMeshPeerLinksForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function home(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `superone-desktop-links-${name}-`))
  dirs.push(dir)
  const identity = loadOrCreateIdentity(dir)
  return { home: dir, identity, key: identity.publicKeyFingerprint, environmentId: identity.environmentId }
}

/**
 * This desktop and another desktop in one mesh, with no pairing between
 * them. The other is a real listener that takes mesh channels and records
 * who called what.
 */
async function setup(options: { paired?: boolean; grants?: boolean } = {}) {
  const desktop = home('desktop')
  const studio = home('studio')
  createMesh(desktop.home, { name: 'desktop', kind: 'desktop' })
  addMeshMember(desktop.home, {
    key: studio.key, publicKey: Buffer.from(rawPublicKeyFromPem(studio.identity.publicKeyPem)).toString('hex'),
    environmentId: studio.environmentId, name: 'studio', kind: 'desktop',
  })
  installMeshDocument(studio.home, readMeshDocument(desktop.home)!)
  if (options.grants) writeMeshGrants(studio.home, { memberFingerprint: desktop.key, grants: [{ capability: 'browser' }] })
  let enabled = true
  setActiveMeshDomain({ nodeHome: desktop.home, memberFingerprint: desktop.key, experimentalMeshEnabled: () => enabled, inMesh: () => true, offered: () => ['agent'] })

  const auth = new AuthService(openNodeDatabase(join(studio.home, 'state.sqlite')), studio.identity)
  const calls: Array<{ method: string; payload: unknown; caller: string | undefined; mesh: boolean }> = []
  const server = await startNodeServer<HostRpcContext>({
    identity: studio.identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    verifyDeviceProof: verifyPayload,
    dispatchRpc: async (method, payload, ctx) => {
      calls.push({ method, payload, caller: ctx.client.meshFingerprint, mesh: ctx.client.mesh === true })
      if (method === 'mesh.offers') {
        const granted = options.grants ? ['browser'] : []
        return { result: { offered: granted, granted, accepted: 0, host: { chains: options.grants ? meshOfferChains(studio.home, desktop.key) : [], routes: [] } } }
      }
      if (method === 'environment.descriptor') return { result: { environmentId: studio.environmentId, members: [] } }
      return { result: { connected: true } }
    },
    createRpcContext: () => ({ hooks: { experimentalMeshEnabled: () => true }, identity: studio.identity }) as never,
    onClientDisconnected: () => {},
    meshChannel: createMeshChannelAccept({
      nodeHome: studio.home,
      privateKeyPem: studio.identity.privateKeyPem,
      enabled: () => true,
      hold: (fingerprint) => auth.meshSessionHold(fingerprint),
      onAccepted: (decision) => {
        const found = meshStatus(studio.home).members?.find((row) => row.key === decision.fingerprint)
        if (found) auth.upsertMeshSession({ fingerprint: found.key, publicKeyPem: pemFromRawPublicKey(Buffer.from(found.publicKey, 'hex')), kind: found.kind })
      },
    }),
  })
  closers.push(() => server.close())

  let opens = 0
  const links = new DesktopMemberLinks({
    paired: () => options.paired === true,
    pairing: () => null,
    routesOf: () => [{ id: 'listener', relayLegs: 0, open: () => { opens += 1; return new WebSocket(`${server.url.replace(/^http/, 'ws')}/ws`) } }],
  })
  closers.push(() => links.stop())
  return { desktop, studio, server, calls, links, opens: () => opens, disable: () => { enabled = false } }
}

describe('a desktop\'s own links to members of its mesh', () => {
  it('dial a member it has no pairing with as itself, to tell it what it offers and to ask it to run a session\'s tools', async () => {
    const { desktop, studio, calls, links, server, opens } = await setup({ grants: true })
    // Started on first use, the links tell the member what this desktop offers, as a node's do.
    await links.current()!.sync()
    expect(calls.map((call) => call.method)).toContain('mesh.offers')
    expect(new Set(calls.map((call) => `${call.caller}:${call.mesh}`))).toEqual(new Set([`${desktop.key}:true`]))
    // The member grants this desktop a capability, so the link is kept, and is this desktop's way to that member.
    expect(server.connectedClients()).toHaveLength(1)
    const before = opens()
    await links.wake({ key: studio.key, environmentId: studio.environmentId }, 'browser', { connected: false, actionId: 'action-1' })
    expect(calls.at(-1)).toMatchObject({ method: 'invocation.wake', payload: { capability: 'browser' }, caller: desktop.key, mesh: true })
    expect(opens()).toBe(before)
  })

  it('keep no link to a member this desktop holds nothing from, and ask nothing of it', async () => {
    const { studio, calls, links, server } = await setup()
    await links.current()!.sync()
    expect(calls.map((call) => call.method)).toContain('mesh.offers')
    await vi.waitFor(() => expect(server.connectedClients()).toHaveLength(0))
    await expect(links.wake({ key: studio.key, environmentId: studio.environmentId }, 'browser', { connected: false, actionId: 'action-1' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(calls.map((call) => call.method)).not.toContain('invocation.wake')
  })

  it('ask a provider held through a paired node over that pairing, for the action named, and dial nobody for it', async () => {
    const [desktop, node, studio] = [home('desktop'), home('node'), home('studio')]
    createMesh(desktop.home, { name: 'desktop', kind: 'desktop' })
    for (const [member, name, kind] of [[node, 'node', 'node'], [studio, 'studio', 'desktop']] as const) {
      addMeshMember(desktop.home, {
        key: member.key, publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
        environmentId: member.environmentId, name, kind,
      })
    }
    for (const member of [node, studio]) installMeshDocument(member.home, readMeshDocument(desktop.home)!)
    setActiveMeshDomain({ nodeHome: desktop.home, memberFingerprint: desktop.key, experimentalMeshEnabled: () => true, inMesh: () => true, offered: () => [] })
    // The studio grants the node its browser, and the node passes it on to this desktop: told over the pairing.
    expect(writeMeshGrants(studio.home, { memberFingerprint: node.key, grants: [{ capability: 'browser' }] })).toEqual({ ok: true })
    recordMeshPeerReport(node.home, studio.key, { offered: ['browser'], granted: ['browser'], chains: meshOfferChains(studio.home, node.key) })
    expect(writeMeshGrants(node.home, { memberFingerprint: desktop.key, grants: [{ capability: 'browser' }], originMember: studio.key })).toEqual({ ok: true })
    recordMeshPeerReport(desktop.home, node.key, { offered: [], granted: [], chains: meshOfferChains(node.home, desktop.key) })

    const sent = vi.fn(async (_method: string, _payload?: unknown, _environmentId?: string) => ({ connected: true }))
    let connected = true
    let opens = 0
    const links = new DesktopMemberLinks({
      paired: (environmentId) => environmentId === node.environmentId,
      pairing: (environmentId) => (environmentId === node.environmentId && connected ? { client: { rpc: sent } } : null),
      // The studio names no way to it: nothing here can reach it but the node.
      routesOf: (member) => (member.key === studio.key ? [] : [{ id: 'closed', relayLegs: 0, open: () => { opens += 1; return new WebSocket('ws://127.0.0.1:1/ws') } }]),
    })
    closers.push(() => links.stop())
    const target = { key: studio.key, environmentId: studio.environmentId }

    // Sent to the node, addressed to the studio, with the id the action will get.
    await links.wake(target, 'browser', { connected: false, actionId: 'action-1' })
    expect(sent).toHaveBeenLastCalledWith('invocation.wake', { capability: 'browser', actionId: 'action-1', connect: true }, studio.environmentId)
    // Asked for every action, and told not to connect once its consumer is here.
    await links.wake(target, 'browser', { connected: true, actionId: 'action-2' })
    expect(sent).toHaveBeenLastCalledWith('invocation.wake', { capability: 'browser', actionId: 'action-2', connect: false }, studio.environmentId)
    expect(opens).toBe(0)

    // With the pairing down there is no way to the node: the paired node is never dialed instead.
    connected = false
    await expect(links.wake(target, 'browser', { connected: true, actionId: 'action-3' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(sent).toHaveBeenCalledTimes(2)
    expect(opens).toBe(0)
  })

  it('never dial a member this desktop is paired with, and close with the mesh setting', async () => {
    const paired = await setup({ paired: true, grants: true })
    await paired.links.current()!.sync()
    expect(paired.opens()).toBe(0)
    expect(paired.calls).toEqual([])

    const { links, studio, server, disable } = await setup({ grants: true })
    await links.current()!.sync()
    expect(server.connectedClients()).toHaveLength(1)
    disable()
    expect(links.current()).toBeNull()
    await vi.waitFor(() => expect(server.connectedClients()).toHaveLength(0))
    await expect(links.wake({ key: studio.key, environmentId: studio.environmentId }, 'browser', { connected: false, actionId: 'action-1' })).rejects.toMatchObject({ code: 'unavailable' })
  })
})
