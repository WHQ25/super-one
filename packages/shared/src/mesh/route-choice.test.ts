import { describe, expect, it } from 'vitest'
import { callsProviderDirectly, chooseMeshRoute, reachableOnlyThrough, relayLinks, type MeshLink } from './route-choice'

describe('calling a provider held through other members', () => {
  it('stays with the chain while it crosses no relay, and goes direct with at most one relay leg once it does', () => {
    const direct = (chainRelayLegs: number, directRelayLegs: number | null) => callsProviderDirectly({ chainRelayLegs, directRelayLegs })
    expect(direct(0, 0)).toBe(false)
    expect(direct(0, 1)).toBe(false)
    expect(direct(1, 0)).toBe(true)
    // The relay is paid either way; the direct route has fewer members on it.
    expect(direct(1, 1)).toBe(true)
    expect(direct(3, 1)).toBe(true)
    expect(direct(2, 2)).toBe(false)
    expect(direct(1, null)).toBe(false)
  })
})

describe('mesh route choice', () => {
  // A reaches node B over public SSH and desktop C through the relay; A and D meet through the relay.
  const relay = relayLinks([
    { key: 'A', relayRoom: true, relayAccess: true },
    { key: 'B', relayRoom: true, relayAccess: true },
    { key: 'C', relayRoom: true, relayAccess: true },
    { key: 'D', relayRoom: true, relayAccess: true },
  ])
  const ssh: MeshLink = { a: 'A', b: 'B', kind: 'ssh' }

  it('takes one relay leg to a member with its own room instead of forwarding', () => {
    expect(chooseMeshRoute([...relay, ssh], 'D', 'C')).toMatchObject({ path: ['D', 'C'], relayLegs: 1 })
    expect(chooseMeshRoute([...relay, ssh], 'D', 'B')).toMatchObject({ path: ['D', 'B'], relayLegs: 1 })
  })

  it('forwards through the member that reaches a roomless node over Tailscale', () => {
    const links: MeshLink[] = [
      ...relayLinks([
        { key: 'A', relayRoom: true, relayAccess: true },
        { key: 'C', relayRoom: true, relayAccess: true },
        { key: 'D', relayRoom: true, relayAccess: true },
      ]),
      { a: 'A', b: 'B', kind: 'tailscale' },
    ]
    expect(chooseMeshRoute(links, 'D', 'B')).toMatchObject({ path: ['D', 'A', 'B'], relayLegs: 1, hops: 2 })
    expect(reachableOnlyThrough(links, ['A', 'B', 'C', 'D'], 'A')).toEqual(['B'])
  })

  it('prefers fewer relay legs over fewer hops, then lower latency', () => {
    const links: MeshLink[] = [
      { a: 'P', b: 'Q', kind: 'relay' },
      { a: 'P', b: 'X', kind: 'lan', latencyMs: 5 },
      { a: 'X', b: 'Q', kind: 'tailscale', latencyMs: 30 },
      { a: 'P', b: 'Y', kind: 'lan', latencyMs: 1 },
      { a: 'Y', b: 'Q', kind: 'tailscale', latencyMs: 10 },
    ]
    expect(chooseMeshRoute(links, 'P', 'Q')).toMatchObject({ path: ['P', 'Y', 'Q'], relayLegs: 0, latencyMs: 11 })
  })

  it('lets a phone meet members through their rooms but not another phone', () => {
    const links = relayLinks([
      { key: 'phone', relayRoom: false, relayAccess: true },
      { key: 'tablet', relayRoom: false, relayAccess: true },
      { key: 'desk', relayRoom: true, relayAccess: true },
    ])
    expect(links).toEqual([
      { a: 'phone', b: 'desk', kind: 'relay' },
      { a: 'tablet', b: 'desk', kind: 'relay' },
    ])
    expect(chooseMeshRoute(links, 'phone', 'tablet')).toMatchObject({ path: ['phone', 'desk', 'tablet'], relayLegs: 2 })
  })

  it('prefers lan over tailscale and ssh, and breaks ties between tailscale and ssh by latency', () => {
    const links: MeshLink[] = [
      { a: 'A', b: 'B', kind: 'relay' },
      { a: 'A', b: 'B', kind: 'tailscale' },
      { a: 'A', b: 'B', kind: 'ssh' },
      { a: 'A', b: 'B', kind: 'lan' },
    ]
    expect(chooseMeshRoute(links, 'A', 'B')).toMatchObject({ kindCost: 0, relayLegs: 0 })

    const noLan: MeshLink[] = [
      { a: 'A', b: 'B', kind: 'relay' },
      { a: 'A', b: 'B', kind: 'tailscale', latencyMs: 25 },
      { a: 'A', b: 'B', kind: 'ssh', latencyMs: 10 },
    ]
    expect(chooseMeshRoute(noLan, 'A', 'B')).toMatchObject({ kindCost: 1, latencyMs: 10 })
  })
})
