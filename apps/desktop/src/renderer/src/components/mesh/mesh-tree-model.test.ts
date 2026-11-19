import { describe, expect, it } from 'vitest'
import type { EnvironmentListItem } from '@superone/shared/environment'
import type { NodeHostController, PairedDevice } from '@superone/shared/agent-types'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { buildReachableDeviceTree } from './mesh-tree-model'

const SELF_KEY = 'aa'.repeat(32)
const STUDIO_KEY = 'bb'.repeat(32)
const GPU_KEY = 'cc'.repeat(32)

describe('buildReachableDeviceTree', () => {
  it('centers on this device, nests multi-hop members, deduplicates matched environments, and surfaces online legacy upgrade candidates', () => {
    const mesh: MeshDevicesSnapshot = {
      inMesh: true,
      meshId: SELF_KEY,
      selfKey: SELF_KEY,
      isOwner: true,
      isAdmin: true,
      roster: [
        { id: 'env-local', key: SELF_KEY, name: 'My Mac', kind: 'desktop', presence: 'online', entry: true, owner: true, admin: true },
        { id: 'env-studio', key: STUDIO_KEY, name: 'Mac Studio', kind: 'desktop', presence: 'online', admin: true, routePath: 'lan' },
        { id: 'env-gpu', key: GPU_KEY, name: 'GPU Node', kind: 'node', presence: 'online', viaKey: STUDIO_KEY, viaName: 'Mac Studio' },
      ],
      grants: [
        { member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: 'browser', scope: null, writtenBy: 'My Mac' },
        { member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: 'speech.transcribe', scope: null, writtenBy: 'My Mac', passedOn: { origin: 'Whisper Box', originKey: 'dd'.repeat(32), path: 'Whisper Box → Mac Studio → My Mac' } },
      ],
      dictation: [],
    }
    const pairedDevices: PairedDevice[] = [
      { id: 'phone-1', name: 'iPhone Online', pairedAt: '2026-01-01', lastSeenAt: '2026-01-02', online: true, transport: 'relay', enabled: true },
      { id: 'phone-2', name: 'iPad Offline', pairedAt: '2026-01-01', lastSeenAt: null, online: false, enabled: true },
    ]
    const controllers: NodeHostController[] = [
      { id: 'ctrl-1', label: 'Desk Controller', pairedAt: 1, lastUsedAt: 2, enabled: true, platform: 'darwin', path: 'lan' },
    ]
    const environments: EnvironmentListItem[] = [
      {
        connectionId: 'local',
        environmentId: 'env-local',
        label: 'My Mac',
        kind: 'local',
        state: 'connected',
        endpointProfiles: [],
      } as unknown as EnvironmentListItem,
      {
        connectionId: 'conn-studio',
        environmentId: 'env-studio',
        label: 'Mac Studio Live',
        kind: 'remote',
        state: 'connected',
        activePath: 'lan',
        endpointProfiles: [{ endpointId: 'e1', kind: 'direct-wss', target: 'wss://studio.local:7791' }],
      } as unknown as EnvironmentListItem,
      {
        connectionId: 'conn-ssh',
        environmentId: 'env-ssh',
        label: 'Build Box',
        kind: 'remote',
        state: 'disconnected',
        endpointProfiles: [{ endpointId: 'e2', kind: 'ssh-forward', target: 'ssh://build' }],
      } as unknown as EnvironmentListItem,
    ]

    const tree = buildReachableDeviceTree({
      hostname: 'my-mac.local',
      platform: 'darwin',
      mesh,
      pairedDevices,
      controllers,
      environments,
    })

    expect(tree.root.id).toBe('self')
    expect(tree.root.name).toBe('My Mac')
    expect(tree.root.owner).toBe(true)

    const directIds = tree.root.children.map((c) => c.id)
    expect(directIds).toContain(`mesh:${STUDIO_KEY}`)
    expect(directIds).not.toContain(`mesh:${GPU_KEY}`)
    expect(directIds).not.toContain('legacy-env:conn-studio')
    expect(directIds).toContain('legacy-env:conn-ssh')
    expect(directIds).toContain('legacy-phone:phone-1')
    expect(directIds).toContain('legacy-controller:ctrl-1')

    const studioNode = tree.allNodes.get(`mesh:${STUDIO_KEY}`)!
    expect(studioNode.name).toBe('Mac Studio Live')
    expect(studioNode.children.map((c) => c.name)).toEqual(['GPU Node', 'Whisper Box'])

    expect(tree.onlineLegacyUpgradeCandidates.map((c) => c.id)).toEqual(['phone-1', 'ctrl-1'])
  })
})
