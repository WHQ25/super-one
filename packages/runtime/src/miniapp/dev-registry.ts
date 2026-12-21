import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DevRegistryEntry } from '@superone/shared/miniapp-types'
import { parseDevRegistryFile, type DevRegistryFile } from './schema'

export interface DevRegistryUpsertInput {
  appId: string
  sourceDir: string
  distDir: string
  name: string
}

export interface DevRegistryLogger {
  warn(message: string): void
}

const EMPTY_FILE: DevRegistryFile = { version: 1, apps: [] }

export class MiniAppDevRegistry {
  private readonly filePath: string
  private readonly logger?: DevRegistryLogger
  private cache: DevRegistryFile | null = null
  private cacheStamp: string | null = null

  constructor(superoneHome: string, logger?: DevRegistryLogger) {
    this.filePath = join(superoneHome, 'dev-registry.json')
    this.logger = logger
  }

  path(): string {
    return this.filePath
  }

  resetCache(): void {
    this.cache = null
    this.cacheStamp = null
  }

  private async fileStamp(): Promise<string | null> {
    try {
      const info = await stat(this.filePath)
      return `${info.mtimeMs}:${info.size}`
    } catch {
      return null
    }
  }

  private async readRaw(): Promise<DevRegistryFile> {
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf-8')
    } catch {
      return { ...EMPTY_FILE, apps: [] }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      this.logger?.warn(`[dev-registry] invalid JSON in ${this.filePath}, treating as empty`)
      return { ...EMPTY_FILE, apps: [] }
    }
    const result = parseDevRegistryFile(parsed)
    if (!result.ok) {
      this.logger?.warn(`[dev-registry] schema error in ${this.filePath}: ${result.errors.join('; ')}`)
      return { ...EMPTY_FILE, apps: [] }
    }
    return result.file
  }

  private async load(): Promise<DevRegistryFile> {
    const stamp = await this.fileStamp()
    if (this.cache && stamp === this.cacheStamp) return this.cache
    this.cache = await this.readRaw()
    this.cacheStamp = stamp
    return this.cache
  }

  private async persist(file: DevRegistryFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    await writeFile(tmp, JSON.stringify(file, null, 2), 'utf-8')
    await rename(tmp, this.filePath)
    this.cache = file
    this.cacheStamp = await this.fileStamp()
  }

  async listEntries(): Promise<DevRegistryEntry[]> {
    const file = await this.load()
    return [...file.apps]
  }

  async lookupByAppId(appId: string): Promise<DevRegistryEntry | undefined> {
    const file = await this.load()
    return file.apps.find((entry) => entry.appId === appId)
  }

  async upsertEntry(input: DevRegistryUpsertInput): Promise<DevRegistryEntry> {
    const file = await this.load()
    const apps = [...file.apps]
    const now = Date.now()
    const idx = apps.findIndex((entry) => entry.appId === input.appId)
    let entry: DevRegistryEntry
    if (idx >= 0) {
      entry = {
        ...apps[idx],
        sourceDir: input.sourceDir,
        distDir: input.distDir,
        name: input.name,
        lastSeenAt: now,
      }
      apps[idx] = entry
    } else {
      entry = {
        appId: input.appId,
        sourceDir: input.sourceDir,
        distDir: input.distDir,
        name: input.name,
        registeredAt: now,
        lastSeenAt: now,
      }
      apps.push(entry)
    }
    await this.persist({ version: 1, apps })
    return entry
  }

  async removeEntry(appId: string): Promise<boolean> {
    const file = await this.load()
    const idx = file.apps.findIndex((entry) => entry.appId === appId)
    if (idx < 0) return false
    const apps = [...file.apps]
    apps.splice(idx, 1)
    await this.persist({ version: 1, apps })
    return true
  }

  async touchLastSeen(appId: string): Promise<void> {
    const file = await this.load()
    const idx = file.apps.findIndex((entry) => entry.appId === appId)
    if (idx < 0) return
    const apps = [...file.apps]
    apps[idx] = { ...apps[idx], lastSeenAt: Date.now() }
    await this.persist({ version: 1, apps })
  }

  async sourceDirExists(sourceDir: string): Promise<boolean> {
    try {
      await stat(sourceDir)
      return true
    } catch {
      return false
    }
  }
}
