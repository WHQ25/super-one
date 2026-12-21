export interface CachedMiniAppAsset {
  etag: string
  contentType: string
  csp?: string
  body: Uint8Array
}

export const DEFAULT_MINIAPP_ASSET_CACHE_BYTES = 64 * 1024 * 1024

export class MiniAppAssetCache {
  private readonly entries = new Map<string, CachedMiniAppAsset>()
  private totalBytes = 0

  constructor(private readonly maxBytes: number = DEFAULT_MINIAPP_ASSET_CACHE_BYTES) {}

  static key(environmentId: string, projectId: string | null, appId: string, assetPath: string): string {
    return `${environmentId}\0${projectId ?? '_'}\0${appId}\0${assetPath}`
  }

  get(key: string): CachedMiniAppAsset | null {
    const hit = this.entries.get(key)
    if (!hit) return null
    this.entries.delete(key)
    this.entries.set(key, hit)
    return hit
  }

  set(key: string, value: CachedMiniAppAsset): void {
    const existing = this.entries.get(key)
    if (existing) {
      this.totalBytes -= existing.body.byteLength
      this.entries.delete(key)
    }
    if (value.body.byteLength > this.maxBytes) return
    this.entries.set(key, value)
    this.totalBytes += value.body.byteLength
    while (this.totalBytes > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.entries.get(oldestKey)
      this.entries.delete(oldestKey)
      if (oldest) this.totalBytes -= oldest.body.byteLength
    }
  }

  deletePrefix(environmentId: string, projectId: string | null, appId: string): void {
    const prefix = `${environmentId}\0${projectId ?? '_'}\0${appId}\0`
    for (const [key, entry] of this.entries) {
      if (key.startsWith(prefix)) {
        this.totalBytes -= entry.body.byteLength
        this.entries.delete(key)
      }
    }
  }

  clear(): void {
    this.entries.clear()
    this.totalBytes = 0
  }

  get bytesUsed(): number {
    return this.totalBytes
  }

  get size(): number {
    return this.entries.size
  }
}

export const sharedMiniAppAssetCache = new MiniAppAssetCache()
