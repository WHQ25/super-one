import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearMiniAppOriginsForEnvironment,
  registerMiniAppOrigin,
  resetMiniAppOriginRegistry,
  resolveMiniAppOrigin,
  resolveMiniAppOriginByPartition,
  unregisterMiniAppOrigin,
} from './miniapp-origin-registry'

beforeEach(() => {
  resetMiniAppOriginRegistry()
})

describe('miniapp-origin-registry', () => {
  it('registers and resolves scoped origins per environment and project', () => {
    const a = registerMiniAppOrigin({ environmentId: 'env-a', projectId: 'p1', appId: 'notes' })
    const b = registerMiniAppOrigin({ environmentId: 'env-b', projectId: 'p1', appId: 'notes' })
    expect(a.originHost).not.toBe(b.originHost)
    expect(a.partition).not.toBe(b.partition)
    expect(resolveMiniAppOrigin(a.originHost)).toEqual(a)
    expect(resolveMiniAppOrigin(b.originHost)).toEqual(b)
    expect(resolveMiniAppOriginByPartition(a.partition)).toEqual([a])
  })

  it('clears origins by app or environment', () => {
    const a = registerMiniAppOrigin({ environmentId: 'env-a', projectId: 'p1', appId: 'notes' })
    const b = registerMiniAppOrigin({ environmentId: 'env-a', projectId: 'p2', appId: 'tasks' })
    const c = registerMiniAppOrigin({ environmentId: 'env-b', projectId: 'p1', appId: 'notes' })
    unregisterMiniAppOrigin('env-a', 'p1', 'notes')
    expect(resolveMiniAppOrigin(a.originHost)).toBeNull()
    expect(resolveMiniAppOrigin(b.originHost)).toEqual(b)
    clearMiniAppOriginsForEnvironment('env-a')
    expect(resolveMiniAppOrigin(b.originHost)).toBeNull()
    expect(resolveMiniAppOrigin(c.originHost)).toEqual(c)
  })
})
