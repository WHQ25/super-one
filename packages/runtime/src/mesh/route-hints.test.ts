import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir, type networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadOrCreateIdentity } from '../server/identity'
import { notifyMeshOffersChanged, resetMeshOfferNoticesForTests, watchMeshOffers } from './grant-watch'
import { memberRoutesOf } from './member-links'
import {
  acceptMeshRouteHints,
  exchangeMeshRouteHints,
  keepMeshRouteHints,
  knownMeshRouteHints,
  listenerMeshRoutes,
  meshRouteAddressesOf,
  ownMeshRouteHintsIssuedAt,
  publishMeshRouteHints,
  readMeshRouteAddress,
  resetMeshRouteHintsForTests,
  type MeshRouteAddress,
  type MeshRouteHints,
} from './route-hints'
import { rawPublicKeyFromPem, signMeshRecord } from './sign'
import { addMeshMember, createMesh, installMeshDocument, meshStatus, readMeshDocument, removeMeshMember } from './store'

const dirs: string[] = []
const closers: Array<() => void> = []
afterEach(() => {
  vi.useRealTimers()
  for (const close of closers.splice(0)) close()
  resetMeshRouteHintsForTests()
  resetMeshOfferNoticesForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function home(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `superone-hints-${name}-`))
  dirs.push(dir)
  const identity = loadOrCreateIdentity(dir)
  return { name, home: dir, identity, key: identity.publicKeyFingerprint }
}

/** One mesh across node homes: the first name creates it, every home holds the same roster. */
function mesh<const Names extends readonly string[]>(names: Names, routes: Partial<Record<Names[number], string>> = {}) {
  const homes = names.map(home)
  const [owner, ...rest] = homes
  createMesh(owner!.home, { name: owner!.name })
  for (const member of rest) {
    const relay = routes[member.name as Names[number]]
    addMeshMember(owner!.home, {
      key: member.key,
      publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
      environmentId: member.identity.environmentId,
      name: member.name,
      kind: member.name === 'phone' ? 'phone' : 'node',
      ...(relay ? { routes: [{ url: relay }] } : {}),
    })
  }
  for (const member of rest) installMeshDocument(member.home, readMeshDocument(owner!.home)!)
  return Object.fromEntries(homes.map((member) => [member.name, member])) as { [K in Names[number]]: (typeof homes)[number] }
}

const LAN: MeshRouteAddress = { kind: 'lan', url: 'ws://192.168.1.20:4870' }
const TAILNET: MeshRouteAddress = { kind: 'tailscale', url: 'ws://100.101.102.103:4870' }
const RELAY: MeshRouteAddress = { kind: 'relay', url: 'wss://relay.example' }

/** Hints signed by `signer` that say they are `issuer`'s. */
function signed(signer: { identity: { privateKeyPem: string } }, issuer: { key: string; home: string }, routes: unknown[], issuedAt = Date.now()): MeshRouteHints {
  return signMeshRecord(signer.identity.privateKeyPem, { typ: 'routes' as const, meshId: meshStatus(issuer.home).meshId!, issuer: issuer.key, issuedAt, routes }) as MeshRouteHints
}

describe('route addresses', () => {
  it('takes a listener only at a private or Tailscale address literal of the kind it claims', () => {
    expect(readMeshRouteAddress(LAN)).toEqual(LAN)
    expect(readMeshRouteAddress(TAILNET)).toEqual(TAILNET)
    expect(readMeshRouteAddress({ kind: 'lan', url: 'ws://[fd12:3456::1]:4870/' })).toEqual({ kind: 'lan', url: 'ws://[fd12:3456::1]:4870' })
    for (const refused of [
      { kind: 'lan', url: 'ws://8.8.8.8:4870' },
      { kind: 'lan', url: 'ws://127.0.0.1:4870' },
      { kind: 'lan', url: 'ws://[::1]:4870' },
      { kind: 'lan', url: 'ws://169.254.169.254:80' },
      { kind: 'lan', url: 'ws://studio.local:4870' },
      { kind: 'lan', url: 'ws://100.101.102.103:4870' },
      { kind: 'tailscale', url: 'ws://192.168.1.20:4870' },
      { kind: 'lan', url: 'ws://192.168.1.20' },
      { kind: 'lan', url: 'wss://192.168.1.20:4870' },
      { kind: 'lan', url: 'ws://192.168.1.20:4870/admin' },
      { kind: 'lan', url: 'ws://192.168.1.20:4870?x=1' },
      { kind: 'lan', url: 'ws://user@192.168.1.20:4870' },
      { kind: 'ssh', url: 'ws://192.168.1.20:4870' },
      { kind: 'lan', url: 4870 },
      null,
    ]) expect(readMeshRouteAddress(refused), JSON.stringify(refused)).toBeNull()
  })

  it('names a relay one way, whatever scheme or trailing slash it was written with', () => {
    expect(readMeshRouteAddress({ kind: 'relay', url: 'https://relay.example/' })).toEqual(RELAY)
    expect(readMeshRouteAddress({ kind: 'relay', url: 'wss://relay.example' })).toEqual(RELAY)
    expect(readMeshRouteAddress({ kind: 'relay', url: 'http://10.0.0.5:8787/base/' })).toEqual({ kind: 'relay', url: 'ws://10.0.0.5:8787/base' })
    expect(readMeshRouteAddress({ kind: 'relay', url: 'file:///etc/passwd' })).toBeNull()
    expect(readMeshRouteAddress({ kind: 'relay', url: 'wss://token@relay.example' })).toBeNull()
  })

  it('names a listener by the private addresses of the interfaces it is bound to', () => {
    const interfaces = {
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      en0: [
        { address: '192.168.1.20', family: 'IPv4', internal: false },
        { address: 'fe80::1', family: 'IPv6', internal: false },
        { address: 'fd12:3456::1', family: 'IPv6', internal: false },
      ],
      utun4: [{ address: '100.101.102.103', family: 'IPv4', internal: false }],
      en1: [{ address: '203.0.113.9', family: 'IPv4', internal: false }],
      docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
      'br-0f3a9c21d4e7': [{ address: '172.18.0.1', family: 'IPv4', internal: false }],
      veth1a2b3c: [{ address: '172.19.0.1', family: 'IPv4', internal: false }],
    } as unknown as ReturnType<typeof networkInterfaces>
    expect(listenerMeshRoutes('0.0.0.0', 4870, interfaces)).toEqual([LAN, TAILNET])
    expect(listenerMeshRoutes('::', 4870, interfaces)).toEqual([LAN, { kind: 'lan', url: 'ws://[fd12:3456::1]:4870' }, TAILNET])
    expect(listenerMeshRoutes('192.168.1.20', 4870, interfaces)).toEqual([LAN])
    expect(listenerMeshRoutes('127.0.0.1', 4870, interfaces)).toEqual([])
    expect(listenerMeshRoutes('0.0.0.0', 0, interfaces)).toEqual([])
  })
})

describe('route hints', () => {
  it('are signed by the member they are about and handed on by any member that holds them', () => {
    const { O, A, B } = mesh(['O', 'A', 'B'])
    expect(publishMeshRouteHints(A.home, [LAN, TAILNET, LAN, { kind: 'lan', url: 'ws://8.8.8.8:1' }])).toBe(true)
    expect(meshRouteAddressesOf(A.home, A.key)).toEqual([TAILNET, LAN])
    // A tells B; B tells O, which never talked to A.
    expect(acceptMeshRouteHints(B.home, A.key, knownMeshRouteHints(A.home))).toBe(1)
    expect(acceptMeshRouteHints(O.home, B.key, JSON.parse(JSON.stringify(knownMeshRouteHints(B.home))))).toBe(1)
    expect(meshRouteAddressesOf(O.home, A.key)).toEqual([TAILNET, LAN])
    // Heard again, nothing is new.
    expect(acceptMeshRouteHints(O.home, A.key, knownMeshRouteHints(A.home))).toBe(0)
  })

  it('keep the relay and the Tailscale address when a device has more addresses than fit, in one order however they were read', () => {
    const { A } = mesh(['O', 'A'])
    const lans = Array.from({ length: 9 }, (_, index): MeshRouteAddress => ({ kind: 'lan', url: `ws://10.0.${index}.1:4870` }))
    publishMeshRouteHints(A.home, [...lans, TAILNET, { kind: 'relay', url: 'https://relay.example/' }])
    expect(meshRouteAddressesOf(A.home, A.key)).toEqual([RELAY, TAILNET, ...lans.slice(0, 6)])
    expect(publishMeshRouteHints(A.home, [RELAY, ...[...lans].reverse(), TAILNET])).toBe(false)
  })

  it('are signed again only when the addresses change, and the newer ones win', () => {
    const { A, B } = mesh(['O', 'A', 'B'])
    publishMeshRouteHints(A.home, [LAN])
    const first = knownMeshRouteHints(A.home)
    expect(publishMeshRouteHints(A.home, [LAN])).toBe(false)
    expect(knownMeshRouteHints(A.home)).toEqual(first)
    expect(publishMeshRouteHints(A.home, [TAILNET])).toBe(true)
    expect(ownMeshRouteHintsIssuedAt(A.home)).toBeGreaterThan(first[0]!.issuedAt)

    acceptMeshRouteHints(B.home, A.key, knownMeshRouteHints(A.home))
    // An older statement, replayed by anyone, does not bring the old address back.
    expect(acceptMeshRouteHints(B.home, A.key, first)).toBe(0)
    expect(meshRouteAddressesOf(B.home, A.key)).toEqual([TAILNET])
    // A member that names nothing any more says so.
    expect(publishMeshRouteHints(A.home, [])).toBe(true)
    acceptMeshRouteHints(B.home, A.key, knownMeshRouteHints(A.home))
    expect(meshRouteAddressesOf(B.home, A.key)).toEqual([])
    // A device that never published has nothing to withdraw.
    expect(publishMeshRouteHints(B.home, [])).toBe(false)
  })

  it('takes nothing that the member it is about did not sign as it stands', () => {
    const { O, A, B } = mesh(['O', 'A', 'B'])
    const other = mesh(['X', 'Y'])
    const good = signed(A, A, [LAN])
    const taken = (value: unknown) => {
      const count = acceptMeshRouteHints(B.home, O.key, value)
      resetMeshRouteHintsForTests()
      return count
    }
    expect(taken([good])).toBe(1)
    for (const [why, hints] of Object.entries({
      'signed by another member': signed(O, A, [LAN]),
      'changed after signing': { ...good, routes: [TAILNET] },
      'dated after signing': { ...good, issuedAt: good.issuedAt + 1 },
      'no signature': { ...good, sig: '' },
      'about this device': signed(B, B, [LAN]),
      'from a device outside the mesh': signed(other.Y, { key: other.Y.key, home: A.home }, [LAN]),
      'for another mesh': signed(A, { key: A.key, home: other.X.home }, [LAN]),
      'dated far ahead': signed(A, A, [LAN], Date.now() + 60 * 60_000),
      'a public address': signed(A, A, [{ kind: 'lan', url: 'ws://8.8.8.8:4870' }]),
      'an address not in its one form': signed(A, A, [{ kind: 'lan', url: 'ws://192.168.1.20:4870/' }]),
      'more than an address': signed(A, A, [{ ...LAN, via: 'ws://8.8.8.8:1' }]),
      'too many addresses': signed(A, A, Array.from({ length: 9 }, (_, index) => ({ kind: 'lan', url: `ws://192.168.1.${index + 1}:4870` }))),
      'another type': { ...signed(A, A, [LAN]), typ: 'entry' },
    })) expect(taken([hints]), why).toBe(0)
    expect(taken('nothing')).toBe(0)
    expect(taken([null, 7, 'x'])).toBe(0)
  })

  it('forgets a member that left the mesh', () => {
    const { O, A, B } = mesh(['O', 'A', 'B'])
    publishMeshRouteHints(A.home, [LAN])
    acceptMeshRouteHints(O.home, A.key, knownMeshRouteHints(A.home))
    expect(knownMeshRouteHints(O.home).map((hints) => hints.issuer)).toEqual([A.key])
    removeMeshMember(O.home, { key: A.key, epoch: 1 })
    expect(knownMeshRouteHints(O.home)).toEqual([])
    // And takes nothing more about it.
    expect(acceptMeshRouteHints(O.home, B.key, knownMeshRouteHints(A.home))).toBe(0)
  })

  it('tells the members this device talks to, but not the one the hints came from', () => {
    const { A, B } = mesh(['O', 'A', 'B'])
    const told: Array<string | undefined> = []
    closers.push(watchMeshOffers(B.home, (except) => { told.push(except) }))
    vi.useFakeTimers()
    publishMeshRouteHints(A.home, [LAN])
    publishMeshRouteHints(B.home, [TAILNET])
    expect(told).toEqual([undefined])
    vi.advanceTimersByTime(1_000)
    acceptMeshRouteHints(B.home, A.key, knownMeshRouteHints(A.home))
    expect(told).toEqual([undefined, A.key])
    acceptMeshRouteHints(B.home, A.key, knownMeshRouteHints(A.home))
    vi.advanceTimersByTime(60_000)
    expect(told).toHaveLength(2)
  })

  it('tells nobody of the same addresses signed anew, keeps the newest, and tells one member\'s changes on at a pace', () => {
    vi.useFakeTimers()
    const { A, B } = mesh(['O', 'A', 'B'])
    const told: Array<string | undefined> = []
    closers.push(watchMeshOffers(B.home, (except) => { told.push(except) }))
    const meshId = meshStatus(A.home).meshId!
    const signed = (routes: MeshRouteAddress[], issuedAt: number) =>
      signMeshRecord(A.identity.privateKeyPem, { typ: 'routes' as const, meshId, issuer: A.key, issuedAt, routes })
    const start = Date.now()
    expect(acceptMeshRouteHints(B.home, A.key, [signed([LAN], start)])).toBe(1)
    // The same addresses under a later date, as often as A cares to sign them.
    for (let index = 1; index <= 20; index += 1) expect(acceptMeshRouteHints(B.home, A.key, [signed([LAN], start + index)])).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(told).toEqual([A.key])
    expect(knownMeshRouteHints(B.home).map((hints) => hints.issuedAt)).toEqual([start + 20])

    // Other addresses are told at once, and further changes when A's time is up: once, with what it says last.
    expect(acceptMeshRouteHints(B.home, A.key, [signed([TAILNET], start + 21)])).toBe(1)
    for (let index = 22; index <= 40; index += 1) expect(acceptMeshRouteHints(B.home, A.key, [signed([index % 2 ? TAILNET : LAN], start + index)])).toBe(0)
    expect(told).toEqual([A.key, A.key])
    expect(knownMeshRouteHints(B.home)[0]).toMatchObject({ issuedAt: start + 40, routes: [LAN] })
    vi.advanceTimersByTime(9_000)
    expect(told).toHaveLength(2)
    vi.advanceTimersByTime(2_000)
    expect(told).toEqual([A.key, A.key, undefined])
    vi.advanceTimersByTime(60_000)
    expect(told).toHaveLength(3)
  })

  it('tells a burst of changes as the first and one more, leaving a member out only when every change does', () => {
    vi.useFakeTimers()
    const { A, B } = mesh(['O', 'A', 'B'])
    const told: Array<string | undefined> = []
    closers.push(watchMeshOffers(B.home, (except) => { told.push(except) }))
    for (let index = 0; index < 10; index += 1) notifyMeshOffersChanged(B.home, A.key)
    expect(told).toEqual([A.key])
    vi.advanceTimersByTime(600)
    expect(told).toEqual([A.key, A.key])
    // Changes that leave out different members are told to all.
    vi.advanceTimersByTime(5_000)
    notifyMeshOffersChanged(B.home, A.key)
    notifyMeshOffersChanged(B.home, A.key)
    notifyMeshOffersChanged(B.home)
    vi.advanceTimersByTime(600)
    expect(told).toEqual([A.key, A.key, A.key, undefined])
    vi.advanceTimersByTime(60_000)
    expect(told).toHaveLength(4)
  })

  it('hands a member every hint it holds in an exchange, and a phone none', () => {
    const { O, A, phone } = mesh(['O', 'A', 'phone'])
    publishMeshRouteHints(O.home, [LAN])
    publishMeshRouteHints(A.home, [TAILNET])
    const handed = exchangeMeshRouteHints(O.home, A.key, knownMeshRouteHints(A.home))
    expect(handed.map((hints) => hints.issuer).sort()).toEqual([A.key, O.key].sort())
    expect(exchangeMeshRouteHints(O.home, phone.key, [])).toEqual([])
  })

  it('keeps its own hints in step with where it listens, and names nothing once stopped or switched off', () => {
    const { A } = mesh(['O', 'A'])
    let routes = [LAN]
    let enabled = true
    const kept = keepMeshRouteHints({ nodeHome: A.home, enabled: () => enabled, routes: () => routes, intervalMs: 60_000 })
    closers.push(() => kept.stop())
    expect(meshRouteAddressesOf(A.home, A.key)).toEqual([LAN])
    routes = [TAILNET]
    kept.refresh()
    expect(meshRouteAddressesOf(A.home, A.key)).toEqual([TAILNET])
    enabled = false
    kept.refresh()
    expect(meshRouteAddressesOf(A.home, A.key)).toEqual([])
    enabled = true
    kept.refresh()
    kept.stop()
    expect(meshRouteAddressesOf(A.home, A.key)).toEqual([])
  })
})

describe('the ways to a member', () => {
  it('are its listener addresses, then its room on the relays its roster entry and its hints name', () => {
    const { O, A, B } = mesh(['O', 'A', 'B'], { A: 'https://relay.example/', B: 'wss://relay.example' })
    acceptMeshRouteHints(O.home, A.key, [signed(A, A, [LAN, TAILNET, RELAY, { kind: 'relay', url: 'wss://elsewhere.example' }])])
    // A hint is dialed in the order its member signed it; listeners still come before relays.
    const members = meshStatus(O.home).members!
    const opened: string[] = []
    const routes = memberRoutesOf(O.home, members.find((member) => member.key === A.key)!, members, (url) => { opened.push(url); return {} as never })
    expect(routes.map((route) => [route.id, route.relayLegs])).toEqual([
      ['lan:ws://192.168.1.20:4870', 0],
      ['tailscale:ws://100.101.102.103:4870', 0],
      // The relay its entry names, once, though its hint names it another way; the relay nobody here knows is not dialed.
      ['relay:wss://relay.example', 1],
    ])
    routes[0]!.open()
    expect(opened).toEqual(['ws://192.168.1.20:4870'])
    // A member that says nothing is reached where its roster entry says.
    expect(memberRoutesOf(O.home, members.find((member) => member.key === B.key)!, members).map((route) => route.id)).toEqual(['relay:wss://relay.example'])
  })

  it('include a relay only a hint names when it is this device\'s own, or one another entry names', () => {
    const { O, A } = mesh(['O', 'A', 'B'], { B: 'wss://relay.example' })
    const members = meshStatus(O.home).members!
    const toA = () => memberRoutesOf(O.home, members.find((member) => member.key === A.key)!, members).map((route) => route.id)
    acceptMeshRouteHints(O.home, A.key, [signed(A, A, [RELAY, { kind: 'relay', url: 'wss://own.example' }])])
    expect(toA()).toEqual(['relay:wss://relay.example'])
    publishMeshRouteHints(O.home, [{ kind: 'relay', url: 'https://own.example' }])
    expect(toA()).toEqual(['relay:wss://relay.example', 'relay:wss://own.example'])
  })

  it('falls back to known relays for a desktop member with no roster routes or hints', () => {
    const [owner, desktop, node] = [home('owner'), home('desktop'), home('node')]
    createMesh(owner.home, { name: owner.name, kind: 'desktop' })
    for (const [member, kind] of [[desktop, 'desktop'], [node, 'node']] as const) {
      addMeshMember(owner.home, {
        key: member.key,
        publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
        environmentId: member.identity.environmentId,
        name: member.name,
        kind,
      })
    }
    installMeshDocument(desktop.home, readMeshDocument(owner.home)!)
    const members = meshStatus(owner.home).members!
    const desktopMember = members.find((member) => member.key === desktop.key)!
    const nodeMember = members.find((member) => member.key === node.key)!
    expect(memberRoutesOf(owner.home, desktopMember, members)).toEqual([])
    publishMeshRouteHints(owner.home, [{ kind: 'relay', url: 'https://own.example/' }])
    expect(memberRoutesOf(owner.home, desktopMember, members).map((route) => route.id)).toEqual(['relay:wss://own.example'])
    expect(memberRoutesOf(owner.home, nodeMember, members)).toEqual([])
    acceptMeshRouteHints(owner.home, desktop.key, [signed(desktop, desktop, [LAN])])
    expect(memberRoutesOf(owner.home, desktopMember, members).map((route) => route.id)).toEqual([`lan:${LAN.url}`])
  })
})
