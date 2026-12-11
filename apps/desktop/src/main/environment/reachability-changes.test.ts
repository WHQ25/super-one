import { describe, expect, it, vi } from 'vitest'
import type { SupervisorSnapshot } from '@superone/shared/environment'
import { reachabilityChanges } from './reachability-changes'

const status = (connectionId: string, state: SupervisorSnapshot['state']): SupervisorSnapshot =>
  ({ connectionId, environmentId: `env-${connectionId}`, state, attempt: 0, generation: 0 })

describe('reachabilityChanges', () => {
  it('fires when a machine comes up or goes away, not on every retry or resync', () => {
    const changed = vi.fn()
    const onStatus = reachabilityChanges(changed)
    onStatus(status('a', 'connecting'))
    onStatus(status('a', 'synchronizing'))
    expect(changed).not.toHaveBeenCalled()
    onStatus(status('a', 'connected'))
    onStatus(status('a', 'connected'))
    expect(changed).toHaveBeenCalledTimes(1)
    onStatus(status('b', 'connected'))
    expect(changed).toHaveBeenCalledTimes(2)
    onStatus(status('a', 'connecting'))
    onStatus(status('a', 'available'))
    expect(changed).toHaveBeenCalledTimes(3)
  })
})
