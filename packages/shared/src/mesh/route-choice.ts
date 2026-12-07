/**
 * Route choice between mesh members: fewest relay legs, then fewest hops,
 * then lowest latency. Contract: docs/proposals/device-mesh.md §9.
 */

export type MeshLinkKind = 'lan' | 'tailscale' | 'ssh' | 'relay'

/** A link between two members; links are symmetric. */
export interface MeshLink {
  a: string
  b: string
  kind: MeshLinkKind
  latencyMs?: number
}

export interface MeshRoute {
  /** Members from the start to the target, both included. */
  path: string[]
  relayLegs: number
  hops: number
  kindCost: number
  latencyMs: number
}

const LINK_KIND_COST: Record<MeshLinkKind, number> = {
  lan: 0,
  tailscale: 1,
  ssh: 1,
  relay: 2,
}

interface Cost {
  relayLegs: number
  hops: number
  kindCost: number
  latencyMs: number
}

function compareCost(left: Cost, right: Cost): number {
  return (
    left.relayLegs - right.relayLegs
    || left.hops - right.hops
    || left.kindCost - right.kindCost
    || left.latencyMs - right.latencyMs
  )
}

export function compareMeshRoutes(left: MeshRoute, right: MeshRoute): number {
  return compareCost(left, right)
}

/**
 * Whether a member that holds a capability through other members calls the
 * provider itself. While the route from member to member crosses no relay
 * it stays there, where every member of the chain sees what passes. Once it
 * crosses one, that cost is paid anyway: the provider is called directly
 * when it is reached with at most one relay leg. `directRelayLegs` is null
 * while the provider cannot be reached directly.
 */
export function callsProviderDirectly(input: { chainRelayLegs: number; directRelayLegs: number | null }): boolean {
  return input.directRelayLegs !== null && input.chainRelayLegs >= 1 && input.directRelayLegs <= 1
}

/**
 * Relay links a mesh offers: two members with relay access meet through the
 * relay when at least one of them owns a room there (a phone owns none).
 */
export function relayLinks(members: ReadonlyArray<{ key: string; relayRoom: boolean; relayAccess: boolean }>): MeshLink[] {
  const links: MeshLink[] = []
  for (let i = 0; i < members.length; i += 1) {
    for (let j = i + 1; j < members.length; j += 1) {
      const left = members[i]!
      const right = members[j]!
      if (left.relayAccess && right.relayAccess && (left.relayRoom || right.relayRoom)) {
        links.push({ a: left.key, b: right.key, kind: 'relay' })
      }
    }
  }
  return links
}

function adjacency(links: readonly MeshLink[], avoid?: string): Map<string, MeshLink[]> {
  const out = new Map<string, MeshLink[]>()
  for (const link of links) {
    if (link.a === link.b || link.a === avoid || link.b === avoid) continue
    for (const [from, to] of [[link.a, link.b], [link.b, link.a]] as const) {
      const list = out.get(from) ?? []
      list.push({ ...link, a: from, b: to })
      out.set(from, list)
    }
  }
  return out
}

/** The best route from one member to another, or null when none exists (optionally avoiding one member). */
export function chooseMeshRoute(links: readonly MeshLink[], from: string, to: string, options: { avoid?: string } = {}): MeshRoute | null {
  if (from === to) return { path: [from], relayLegs: 0, hops: 0, kindCost: 0, latencyMs: 0 }
  const graph = adjacency(links, options.avoid)
  const best = new Map<string, MeshRoute>([[from, { path: [from], relayLegs: 0, hops: 0, kindCost: 0, latencyMs: 0 }]])
  const done = new Set<string>()
  // Few members per mesh: a linear scan for the next node keeps this simple.
  for (;;) {
    let current: MeshRoute | null = null
    for (const [key, route] of best) {
      if (!done.has(key) && (!current || compareCost(route, current) < 0)) current = route
    }
    if (!current) return null
    const at = current.path[current.path.length - 1]!
    if (at === to) return current
    done.add(at)
    for (const link of graph.get(at) ?? []) {
      if (done.has(link.b)) continue
      const next: MeshRoute = {
        path: [...current.path, link.b],
        relayLegs: current.relayLegs + (link.kind === 'relay' ? 1 : 0),
        hops: current.hops + 1,
        kindCost: current.kindCost + LINK_KIND_COST[link.kind],
        latencyMs: current.latencyMs + (link.latencyMs ?? 0),
      }
      const known = best.get(link.b)
      if (!known || compareCost(next, known) < 0) best.set(link.b, next)
    }
  }
}

/**
 * Members the rest of the mesh reaches only through `via`: reachable from
 * another member with `via` in place, and from none of them without it.
 */
export function reachableOnlyThrough(links: readonly MeshLink[], members: readonly string[], via: string): string[] {
  const others = members.filter((key) => key !== via)
  return others.filter((target) => {
    const sources = others.filter((key) => key !== target)
    if (sources.length === 0) return false
    const withVia = sources.some((source) => chooseMeshRoute(links, source, target) !== null)
    return withVia && !sources.some((source) => chooseMeshRoute(links, source, target, { avoid: via }) !== null)
  })
}
