import { describe, expect, it } from 'vitest'
import type { EnvironmentListItem } from '@superone/shared/environment'
import { remoteSessionKey } from '@superone/shared/remote-resource-key'
import { defaultLoopbackTarget, loopbackTargetOptions } from './browser-loopback-target'

function item(partial: Partial<EnvironmentListItem> & Pick<EnvironmentListItem, 'connectionId'>): EnvironmentListItem {
  return {
    environmentId: `env-${partial.connectionId}`,
    label: partial.connectionId,
    kind: 'remote',
    state: 'connected',
    endpointProfiles: [],
    ...partial,
  } as EnvironmentListItem
}

const tunnel = { loopbackTunnelV1: true } as EnvironmentListItem['capabilities']
const ITEMS = [
  item({ connectionId: 'local', kind: 'local', capabilities: tunnel }),
  item({ connectionId: 'node-1', label: 'gcp-dev', capabilities: tunnel }),
  item({ connectionId: 'node-2', label: 'offline box', state: 'disconnected', capabilities: tunnel }),
  item({ connectionId: 'node-old', label: 'old node', capabilities: {} as EnvironmentListItem['capabilities'] }),
  item({ connectionId: 'node-unknown', label: 'never connected' }),
]

describe('loopbackTargetOptions', () => {
  it('offers remote nodes that advertise the tunnel, connected or not', () => {
    expect(loopbackTargetOptions(ITEMS)).toEqual([
      { connectionId: 'node-1', label: 'gcp-dev', connected: true },
      { connectionId: 'node-2', label: 'offline box', connected: false },
    ])
  })
})

describe('defaultLoopbackTarget', () => {
  const remote = remoteSessionKey('node-1', 'sess-9')

  it('points a loopback URL from a remote session at that session\'s node', () => {
    for (const url of ['http://localhost:3000', 'http://127.0.0.1:8080/x', 'http://[::1]:5173/', 'http://0.0.0.0:3000/']) {
      expect(defaultLoopbackTarget(url, remote, ITEMS)).toBe('node-1')
    }
  })

  it('stays on this desktop for other URLs, desktop sessions and ownerless tabs', () => {
    expect(defaultLoopbackTarget('https://github.com', remote, ITEMS)).toBeNull()
    expect(defaultLoopbackTarget('about:blank', remote, ITEMS)).toBeNull()
    expect(defaultLoopbackTarget('http://localhost:3000', 'sess-local', ITEMS)).toBeNull()
    expect(defaultLoopbackTarget('http://localhost:3000', null, ITEMS)).toBeNull()
  })

  it('stays on this desktop when the node has no tunnel or the list is not known yet', () => {
    expect(defaultLoopbackTarget('http://localhost:3000', remoteSessionKey('node-old', 's'), ITEMS)).toBeNull()
    expect(defaultLoopbackTarget('http://localhost:3000', remoteSessionKey('node-unknown', 's'), ITEMS)).toBeNull()
    expect(defaultLoopbackTarget('http://localhost:3000', remote, null)).toBeNull()
  })
})
