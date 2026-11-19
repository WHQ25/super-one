import { describe, expect, it } from 'vitest'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { computeRadialGraphLayout } from './mesh-graph-layout'
import { buildReachableDeviceTree } from './mesh-tree-model'

const SELF_KEY = 'aa'.repeat(32)
const STUDIO_KEY = 'bb'.repeat(32)
const PHONE_KEY = 'cc'.repeat(32)
const GPU_KEY = 'dd'.repeat(32)

describe('computeRadialGraphLayout', () => {
  it('places this device at the center, direct peers on ring 1, and multi-hop peers on ring 2', () => {
    const mesh: MeshDevicesSnapshot = {
      inMesh: true,
      meshId: SELF_KEY,
      selfKey: SELF_KEY,
      isOwner: true,
      isAdmin: true,
      roster: [
        { id: 'env-local', key: SELF_KEY, name: 'My Mac', kind: 'desktop', presence: 'online', entry: true, owner: true },
        { id: 'env-studio', key: STUDIO_KEY, name: 'Mac Studio', kind: 'desktop', presence: 'online', routePath: 'lan' },
        { id: 'env-phone', key: PHONE_KEY, name: 'iPhone', kind: 'phone', presence: 'suspended', suspended: true, routePath: 'relay' },
        { id: 'env-gpu', key: GPU_KEY, name: 'GPU Node', kind: 'node', presence: 'online', viaKey: STUDIO_KEY, viaName: 'Mac Studio', routePath: 'tailscale' },
      ],
      grants: [],
      dictation: [],
    }
    const tree = buildReachableDeviceTree({
      hostname: 'my-mac.local',
      platform: 'darwin',
      mesh,
      pairedDevices: [
        { id: 'legacy-1', name: 'Old iPhone', pairedAt: '2026-01-01', lastSeenAt: '2026-01-02', online: true, transport: 'relay', enabled: true },
      ],
      controllers: [],
      environments: [],
    })

    const layout = computeRadialGraphLayout(tree)
    const center = layout.nodes.find((n) => n.node.id === 'self')!
    const studio = layout.nodes.find((n) => n.node.id === `mesh:${STUDIO_KEY}`)!
    const gpu = layout.nodes.find((n) => n.node.id === `mesh:${GPU_KEY}`)!

    expect(center.x).toBe(0)
    expect(center.y).toBe(0)
    expect(center.ring).toBe(0)

    expect(studio.ring).toBe(1)
    expect(Math.round(Math.hypot(studio.x, studio.y))).toBe(layout.ring1Radius)

    expect(layout.hasRing2).toBe(true)
    expect(gpu.ring).toBe(2)
    expect(gpu.parentId).toBe(studio.node.id)
    expect(Math.round(Math.hypot(gpu.x, gpu.y))).toBe(layout.ring2Radius)

    const edgeKinds = new Map(layout.edges.map((e) => [e.toId, e.kind]))
    expect(edgeKinds.get(`mesh:${STUDIO_KEY}`)).toBe('mesh-online')
    expect(edgeKinds.get(`mesh:${PHONE_KEY}`)).toBe('mesh-suspended')
    expect(edgeKinds.get('legacy-phone:legacy-1')).toBe('legacy-online')

    const edgeMap = new Map(layout.edges.map((e) => [e.toId, e]))
    expect(edgeMap.get(`mesh:${STUDIO_KEY}`)).toMatchObject({ arrowFrom: false, arrowTo: true })
    expect(edgeMap.get('legacy-phone:legacy-1')).toMatchObject({ arrowFrom: true, arrowTo: false })
  })

  it('lays out 50+ multi-hop nodes with zero card overlaps', () => {
    const roster: MeshDevicesSnapshot['roster'] = [
      { id: 'env-local', key: SELF_KEY, name: 'My Mac', kind: 'desktop', presence: 'online', entry: true, owner: true },
    ]
    const ring1Keys: string[] = []
    for (let i = 0; i < 54; i += 1) {
      const key = (i + 16).toString(16).padStart(2, '0').repeat(32)
      const parentKey = i >= 12 ? (i < 36 ? ring1Keys[i % 12] : roster[1 + 12 + (i % 12)]?.key) : undefined
      if (i < 12) ring1Keys.push(key)
      roster.push({
        id: `env-${i}`,
        key,
        name: `Node ${i}`,
        kind: 'node',
        presence: 'online',
        routePath: 'lan',
        ...(parentKey ? { viaKey: parentKey } : {}),
      })
    }

    const tree = buildReachableDeviceTree({
      hostname: 'my-mac.local',
      platform: 'darwin',
      mesh: { inMesh: true, meshId: SELF_KEY, selfKey: SELF_KEY, isOwner: true, roster, grants: [], dictation: [] },
      pairedDevices: [],
      controllers: [],
      environments: [],
    })

    const layout = computeRadialGraphLayout(tree)
    expect(layout.layoutMode).toBe('topology')
    expect(layout.nodes.length).toBe(55)
    expect(layout.groups.length).toBeGreaterThan(0)
    expect(layout.edges.length).toBe(layout.groups.length)

    for (let i = 0; i < layout.nodes.length; i += 1) {
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        const a = layout.nodes[i]!
        const b = layout.nodes[j]!
        const overlaps = Math.abs(a.x - b.x) < 204 && Math.abs(a.y - b.y) < 78
        expect(overlaps).toBe(false)
      }
    }

    const radialLayout = computeRadialGraphLayout(tree, 'radial')
    expect(radialLayout.layoutMode).toBe('radial')
    for (let i = 0; i < radialLayout.nodes.length; i += 1) {
      for (let j = i + 1; j < radialLayout.nodes.length; j += 1) {
        const a = radialLayout.nodes[i]!
        const b = radialLayout.nodes[j]!
        const aw = a.node.nodeKind === 'self' ? 252 : 204
        const ah = a.node.nodeKind === 'self' ? 104 : 78
        const bw = b.node.nodeKind === 'self' ? 252 : 204
        const bh = b.node.nodeKind === 'self' ? 104 : 78
        const overlaps = Math.abs(a.x - b.x) < (aw + bw) / 2 && Math.abs(a.y - b.y) < (ah + bh) / 2
        expect(overlaps).toBe(false)
      }
    }
  })
})
