import { describe, expect, it } from 'vitest'
import { resolveWorkspaceCacheKey, WorkspaceListCache } from './workspace-list-cache'

const list = (revision: number, sessionId = 's1') => ({ rows: [{ sessionId, title: sessionId }], total: 1, revision })

describe('WorkspaceListCache', () => {
  it('holds a stored list at the revision it was read', () => {
    const cache = new WorkspaceListCache()
    expect(cache.get('/a')).toBeUndefined()
    cache.store('/a', list(cache.revisionOf('/a')))
    expect(cache.get('/a')?.revision).toBe(cache.revisionOf('/a'))
  })

  it('stales only the project the host named', () => {
    const cache = new WorkspaceListCache()
    cache.store('/a', list(cache.revisionOf('/a')))
    cache.store('/b', list(cache.revisionOf('/b')))
    cache.invalidate('/a')
    expect(cache.get('/a')?.revision).not.toBe(cache.revisionOf('/a'))
    expect(cache.get('/b')?.revision).toBe(cache.revisionOf('/b'))
  })

  it('stales every project on a reconnect, including ones never invalidated by name', () => {
    const cache = new WorkspaceListCache()
    cache.store('/a', list(cache.revisionOf('/a')))
    cache.store('/b', list(cache.revisionOf('/b')))
    cache.invalidateAll()
    expect(cache.get('/a')?.revision).not.toBe(cache.revisionOf('/a'))
    expect(cache.get('/b')?.revision).not.toBe(cache.revisionOf('/b'))
  })

  it('keeps per-project and reconnect bumps from cancelling out', () => {
    const cache = new WorkspaceListCache()
    cache.invalidate('/a')
    cache.store('/a', list(cache.revisionOf('/a')))
    cache.invalidateAll()
    expect(cache.get('/a')?.revision).toBeLessThan(cache.revisionOf('/a'))
  })

  it('stales the pinned section on any change, since it spans every project', () => {
    const cache = new WorkspaceListCache()
    cache.pinned = { rows: [], revision: cache.pinnedRevision }
    cache.invalidate('/anywhere')
    expect(cache.pinned.revision).not.toBe(cache.pinnedRevision)
    const after = cache.pinnedRevision
    cache.invalidateAll()
    expect(cache.pinnedRevision).toBeGreaterThan(after)
  })

  it('isolates same filesystem paths across different environments without colliding', () => {
    const cache = new WorkspaceListCache()
    expect(resolveWorkspaceCacheKey('/repo')).toBe('/repo')
    expect(resolveWorkspaceCacheKey('/repo', 'local')).toBe('/repo')
    expect(resolveWorkspaceCacheKey('/repo', 'node-1')).toBe('remote:node-1:/repo')
    expect(resolveWorkspaceCacheKey('remote:node-1:/repo', 'node-1')).toBe('remote:node-1:/repo')

    cache.store('/repo', list(cache.revisionOf('/repo'), 'local-s1'))
    cache.store('/repo', list(cache.revisionOf('/repo', 'node-1'), 'remote-s1'), 'node-1')
    cache.storeSettled('/repo', list(0, 'local-settled'))
    cache.storeSettled('/repo', list(0, 'remote-settled'), 'node-1')

    expect(cache.get('/repo')?.rows[0]?.sessionId).toBe('local-s1')
    expect(cache.get('/repo', 'node-1')?.rows[0]?.sessionId).toBe('remote-s1')
    expect(cache.get('remote:node-1:/repo')?.rows[0]?.sessionId).toBe('remote-s1')
    expect(cache.getSettled('/repo')?.rows[0]?.sessionId).toBe('local-settled')
    expect(cache.getSettled('/repo', 'node-1')?.rows[0]?.sessionId).toBe('remote-settled')

    cache.invalidate('/repo', 'node-1')
    expect(cache.get('/repo')?.revision).toBe(cache.revisionOf('/repo'))
    expect(cache.get('/repo', 'node-1')?.revision).not.toBe(cache.revisionOf('/repo', 'node-1'))
  })

  it('invalidates all projects for one environment scope without staling others', () => {
    const cache = new WorkspaceListCache()
    cache.store('/repo', list(cache.revisionOf('/repo'), 'local-s1'))
    cache.store('remote:node-1:/repo', list(cache.revisionOf('remote:node-1:/repo'), 'remote-s1'))
    cache.store('remote:node-2:/repo', list(cache.revisionOf('remote:node-2:/repo'), 'remote-s2'))

    cache.invalidateEnvironment('node-1')
    expect(cache.get('/repo')?.revision).toBe(cache.revisionOf('/repo'))
    expect(cache.get('remote:node-1:/repo')?.revision).not.toBe(cache.revisionOf('remote:node-1:/repo'))
    expect(cache.get('remote:node-2:/repo')?.revision).toBe(cache.revisionOf('remote:node-2:/repo'))
  })
})
