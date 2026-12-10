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

  describe('host-pushed row changes', () => {
    it('patches a stored list without staling it, and tells a mounted list', () => {
      const cache = new WorkspaceListCache()
      cache.store('/a', list(cache.revisionOf('/a')))
      const heard: unknown[] = []
      const stop = cache.onDelta('/a', (delta) => heard.push(delta))
      cache.applyDelta('/a', { upsert: { sessionId: 's2', title: 'New', lastActiveAt: '2026-12-10T00:00:00.000Z' } })
      expect(cache.get('/a')?.rows.map((row) => row.sessionId)).toEqual(['s2', 's1'])
      expect(cache.get('/a')?.revision).toBe(cache.revisionOf('/a'))
      expect(heard).toHaveLength(1)
      stop()
      cache.applyDelta('/a', { remove: 's2' })
      expect(heard).toHaveLength(1)
      expect(cache.get('/a')?.rows.map((row) => row.sessionId)).toEqual(['s1'])
    })

    it('counts deltas per list, so a read in flight can tell it missed one', () => {
      const cache = new WorkspaceListCache()
      cache.applyDelta('/repo', { remove: 'x' }, 'node-1')
      expect(cache.deltaCount('/repo', 'node-1')).toBe(1)
      expect(cache.deltaCount('remote:node-1:/repo')).toBe(1)
      expect(cache.deltaCount('/repo')).toBe(0)
    })

    it('re-reads Pinned only for a row that is or becomes pinned', () => {
      const cache = new WorkspaceListCache()
      cache.pinned = { rows: [{ sessionId: 'pinned', title: 'Pinned' }], revision: cache.pinnedRevision }
      const start = cache.pinnedRevision
      cache.applyDelta('/a', { upsert: { sessionId: 'plain', title: 'Plain' } })
      expect(cache.pinnedRevision).toBe(start)
      cache.applyDelta('/a', { upsert: { sessionId: 'plain', title: 'Plain', isPinned: true } })
      cache.applyDelta('/a', { upsert: { sessionId: 'pinned', title: 'Renamed' } })
      expect(cache.pinnedRevision).toBe(start + 2)
    })

    it('re-reads Settled only for a row that can move in or out of it', () => {
      const cache = new WorkspaceListCache()
      cache.storeSettled('/a', list(cache.settledRevisionOf('/a'), 'settled'))
      const start = cache.settledRevisionOf('/a')
      cache.applyDelta('/a', { upsert: { sessionId: 'plain', title: 'Plain' } })
      expect(cache.settledRevisionOf('/a')).toBe(start)
      cache.applyDelta('/a', { upsert: { sessionId: 'settled', title: 'Back in the list' } })
      cache.applyDelta('/a', { remove: 'plain' })
      expect(cache.settledRevisionOf('/a')).toBe(start + 2)
      expect(cache.revisionOf('/a')).toBe(0)
    })
  })
})
