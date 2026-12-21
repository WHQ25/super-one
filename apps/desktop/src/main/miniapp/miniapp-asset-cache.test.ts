import { describe, expect, it } from 'vitest'
import { MiniAppAssetCache } from './miniapp-asset-cache'

describe('MiniAppAssetCache', () => {
  it('evicts least-recently-used entries when exceeding maxBytes', () => {
    const cache = new MiniAppAssetCache(10)
    const k1 = MiniAppAssetCache.key('env', 'p1', 'app', '/a')
    const k2 = MiniAppAssetCache.key('env', 'p1', 'app', '/b')
    const k3 = MiniAppAssetCache.key('env', 'p1', 'app', '/c')
    cache.set(k1, { etag: '1', contentType: 'text/plain', body: new Uint8Array(4) })
    cache.set(k2, { etag: '2', contentType: 'text/plain', body: new Uint8Array(4) })
    expect(cache.get(k1)?.etag).toBe('1')
    cache.set(k3, { etag: '3', contentType: 'text/plain', body: new Uint8Array(4) })
    expect(cache.get(k2)).toBeNull()
    expect(cache.get(k1)?.etag).toBe('1')
    expect(cache.get(k3)?.etag).toBe('3')
    expect(cache.bytesUsed).toBe(8)
  })

  it('skips entries larger than maxBytes and supports prefix invalidation', () => {
    const cache = new MiniAppAssetCache(8)
    const k1 = MiniAppAssetCache.key('env', 'p1', 'app', '/a')
    const k2 = MiniAppAssetCache.key('env', 'p1', 'other', '/a')
    cache.set(k1, { etag: '1', contentType: 'text/plain', body: new Uint8Array(4) })
    cache.set(k2, { etag: '2', contentType: 'text/plain', body: new Uint8Array(4) })
    cache.set(MiniAppAssetCache.key('env', 'p1', 'app', '/big'), { etag: '3', contentType: 'text/plain', body: new Uint8Array(16) })
    expect(cache.size).toBe(2)
    cache.deletePrefix('env', 'p1', 'app')
    expect(cache.get(k1)).toBeNull()
    expect(cache.get(k2)?.etag).toBe('2')
  })
})
