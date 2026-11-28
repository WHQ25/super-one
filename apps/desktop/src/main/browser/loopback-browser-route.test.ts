import { describe, expect, it } from 'vitest'
import { browserPartitionForProfile, parseBrowserPartition } from '@superone/shared/agent-types'

describe('browser partitions with a loopback target', () => {
  it('keeps the profile partitions unchanged and adds the node to a targeted one', () => {
    expect(browserPartitionForProfile()).toBe('persist:browser')
    expect(browserPartitionForProfile('work')).toBe('persist:browser-work')
    expect(browserPartitionForProfile('default', 'c0ffee-1')).toBe('persist:browser@c0ffee-1')
    expect(browserPartitionForProfile('work', 'c0ffee-1')).toBe('persist:browser-work@c0ffee-1')
  })

  it('parses back what it built and rejects everything else', () => {
    expect(parseBrowserPartition('persist:browser')).toEqual({ profileId: 'default', loopbackConnectionId: null })
    expect(parseBrowserPartition('persist:browser-work@c0ffee-1')).toEqual({ profileId: 'work', loopbackConnectionId: 'c0ffee-1' })
    expect(parseBrowserPartition('persist:browser@c0ffee-1')).toEqual({ profileId: 'default', loopbackConnectionId: 'c0ffee-1' })
    for (const bad of ['persist:miniapp', 'persist:browser-', 'persist:browser@', 'persist:browser-a@b@c', 'persist:browser-a/../b', 'browser']) {
      expect(parseBrowserPartition(bad)).toBeNull()
    }
  })
})
