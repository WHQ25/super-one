import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type {
  DevAppInstallation,
  DevRegistryEntry,
  DevRegistryView,
  MiniAppEntry,
  MiniAppManifest,
} from '@superone/shared/miniapp-types'
import { MiniAppDevRegistry } from './dev-registry'
import { APP_ID_RE, parseDevLink, parseManifest } from './schema'
import { generateReactFiles, generateVanillaFiles, slugify, type GeneratedFile } from './templates'

export const DEV_LINK_FILE = '.s1-dev.json'

/** Resolve symlink aliases such as macOS `/var` → `/private/var` before a prefix check. */
function canonicalPath(path: string): string {
  const abs = resolve(path)
  const missing: string[] = []
  let current = abs
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return abs
    missing.push(basename(current))
    current = parent
  }
  let real = current
  try {
    real = realpathSync(current)
  } catch {
    real = current
  }
  return missing.length === 0 ? real : join(real, ...missing.reverse())
}

export type MiniAppScope = 'project' | 'user'
export type MiniAppTemplateKind = 'vanilla' | 'react'

export interface MiniAppServiceLogger {
  warn(message: string): void
}

export interface SetupDevMiniAppInput {
  projectDir: string | null
  name: string
  template?: MiniAppTemplateKind
  targetDir?: string
  description?: string
  appId?: string
}

export interface SetupDevMiniAppResult {
  appId: string
  sourceDir: string
  distDir: string
  files: string[]
  entry: MiniAppEntry
}

export function assertValidAppId(appId: string): string {
  if (!APP_ID_RE.test(appId)) {
    throw new Error(`Invalid appId: ${appId}`)
  }
  return appId
}

export class MiniAppService {
  readonly superoneHome: string
  readonly devRegistry: MiniAppDevRegistry
  private readonly sharedDtsDir?: string
  private readonly logger?: MiniAppServiceLogger

  constructor(opts: {
    superoneHome: string
    devRegistry?: MiniAppDevRegistry
    sharedDtsDir?: string
    logger?: MiniAppServiceLogger
  }) {
    this.superoneHome = opts.superoneHome
    this.devRegistry = opts.devRegistry ?? new MiniAppDevRegistry(opts.superoneHome, opts.logger)
    this.sharedDtsDir = opts.sharedDtsDir
    this.logger = opts.logger
  }

  userAppsDir(): string {
    return join(this.superoneHome, 'apps')
  }

  projectAppsDir(projectDir: string): string {
    return join(projectDir, '.superone', 'apps')
  }

  userAppDir(appId: string): string {
    return join(this.userAppsDir(), assertValidAppId(appId))
  }

  async readManifest(appDir: string): Promise<MiniAppManifest | null> {
    try {
      const raw = await readFile(join(appDir, 'manifest.json'), 'utf-8')
      const result = parseManifest(JSON.parse(raw))
      if (!result.ok) {
        this.logger?.warn(`[miniapp] invalid manifest in ${appDir}: ${result.errors.join('; ')}`)
        return null
      }
      return result.manifest
    } catch {
      return null
    }
  }

  private async readDevLink(installDir: string): Promise<{ enabled: boolean } | null> {
    let raw: string
    try {
      raw = await readFile(join(installDir, DEV_LINK_FILE), 'utf-8')
    } catch {
      return null
    }
    try {
      const result = parseDevLink(JSON.parse(raw))
      if (!result.ok) {
        this.logger?.warn(`[miniapp] invalid ${DEV_LINK_FILE} in ${installDir}: ${result.errors.join('; ')}`)
        return null
      }
      return result.devLink
    } catch {
      this.logger?.warn(`[miniapp] malformed ${DEV_LINK_FILE} in ${installDir}`)
      return null
    }
  }

  async resolveAppEntry(installDir: string): Promise<MiniAppEntry | null> {
    const devLink = await this.readDevLink(installDir)
    if (devLink) {
      if (!devLink.enabled) {
        const prodManifest = await this.readManifest(installDir)
        if (!prodManifest) return null
        return { id: prodManifest.appId, manifest: prodManifest, installDir }
      }
      const appId = basename(installDir)
      const reg = await this.devRegistry.lookupByAppId(appId)
      if (!reg) {
        return {
          id: appId,
          manifest: { appId, name: appId, main: 'node.js', isDev: true },
          installDir,
          orphan: true,
        }
      }
      const manifest = await this.readManifest(reg.distDir)
      if (!manifest) {
        return {
          id: appId,
          manifest: { appId, name: reg.name, main: 'node.js', isDev: true },
          installDir,
          orphan: true,
        }
      }
      return { id: appId, manifest, installDir, distDir: reg.distDir }
    }
    const manifest = await this.readManifest(installDir)
    if (!manifest) return null
    return { id: manifest.appId, manifest, installDir }
  }

  private async scanDir(base: string): Promise<MiniAppEntry[]> {
    let dirs: string[]
    try {
      dirs = await readdir(base)
    } catch {
      return []
    }
    const results = await Promise.all(dirs.map((name) => this.resolveAppEntry(join(base, name))))
    return results.filter((entry): entry is MiniAppEntry => entry !== null)
  }

  async discoverUserApps(): Promise<MiniAppEntry[]> {
    return this.scanDir(this.userAppsDir())
  }

  async discoverProjectApps(projectDir: string): Promise<MiniAppEntry[]> {
    return this.scanDir(this.projectAppsDir(projectDir))
  }

  async discoverAll(projectDir: string | null): Promise<MiniAppEntry[]> {
    const merged = new Map<string, MiniAppEntry>()
    for (const entry of await this.discoverUserApps()) {
      merged.set(entry.id, entry)
    }
    if (projectDir) {
      for (const entry of await this.discoverProjectApps(projectDir)) {
        merged.set(entry.id, entry)
      }
    }
    return [...merged.values()]
  }

  async findApp(projectDir: string | null, appId: string): Promise<MiniAppEntry | null> {
    assertValidAppId(appId)
    if (projectDir) {
      const projectEntry = await this.resolveAppEntry(join(this.projectAppsDir(projectDir), appId))
      if (projectEntry) return projectEntry
    }
    return this.resolveAppEntry(join(this.userAppsDir(), appId))
  }

  async detectStandaloneApp(projectDir: string): Promise<MiniAppEntry | null> {
    const rootManifest = await this.readManifest(projectDir)
    if (rootManifest) return { id: rootManifest.appId, manifest: rootManifest, installDir: projectDir }
    const distDir = join(projectDir, 'dist')
    const distManifest = await this.readManifest(distDir)
    if (distManifest) return { id: distManifest.appId, manifest: distManifest, installDir: projectDir, distDir }
    return null
  }

  devPointerInstallDir(appId: string, scope: MiniAppScope, projectDir?: string | null): string {
    assertValidAppId(appId)
    if (scope === 'project') {
      if (!projectDir) throw new Error('scope="project" requires projectDir')
      return join(this.projectAppsDir(projectDir), appId)
    }
    return join(this.userAppsDir(), appId)
  }

  async classifyInstallDir(installDir: string): Promise<'empty' | 'dev-pointer' | 'prod-install'> {
    let entries: string[]
    try {
      entries = await readdir(installDir)
    } catch {
      return 'empty'
    }
    const meaningful = entries.filter((entry) => entry !== '.DS_Store')
    if (meaningful.length === 0) return 'empty'
    if (meaningful.includes('manifest.json')) return 'prod-install'
    if (meaningful.includes(DEV_LINK_FILE)) return 'dev-pointer'
    return 'prod-install'
  }

  async writeDevPointer(opts: {
    appId: string
    scope: MiniAppScope
    projectDir?: string | null
    enabled?: boolean
  }): Promise<string> {
    const installDir = this.devPointerInstallDir(opts.appId, opts.scope, opts.projectDir)
    await mkdir(installDir, { recursive: true })
    await writeFile(join(installDir, DEV_LINK_FILE), JSON.stringify({ enabled: opts.enabled ?? true }, null, 2), 'utf-8')
    return installDir
  }

  async installDevPointer(opts: {
    appId: string
    scope: MiniAppScope
    projectDir?: string | null
    force?: boolean
  }): Promise<string> {
    const reg = await this.devRegistry.lookupByAppId(opts.appId)
    if (!reg) throw new Error(`dev-registry has no entry for appId=${opts.appId}; register it first`)
    const installDir = this.devPointerInstallDir(opts.appId, opts.scope, opts.projectDir)
    const kind = await this.classifyInstallDir(installDir)
    if (kind === 'prod-install' && !opts.force) {
      throw new Error(`refusing to overwrite prod install at ${installDir}`)
    }
    return this.writeDevPointer({ appId: opts.appId, scope: opts.scope, projectDir: opts.projectDir })
  }

  async removeDevPointer(opts: { appId: string; scope: MiniAppScope; projectDir?: string | null }): Promise<void> {
    const installDir = this.devPointerInstallDir(opts.appId, opts.scope, opts.projectDir)
    const kind = await this.classifyInstallDir(installDir)
    if (kind !== 'dev-pointer') return
    await rm(join(installDir, DEV_LINK_FILE), { force: true })
    try {
      await rmdir(installDir)
    } catch { /* directory is not empty */ }
  }

  async setDevPointerEnabled(opts: {
    appId: string
    scope: MiniAppScope
    projectDir?: string | null
    enabled: boolean
  }): Promise<void> {
    const installDir = this.devPointerInstallDir(opts.appId, opts.scope, opts.projectDir)
    const kind = await this.classifyInstallDir(installDir)
    if (kind !== 'dev-pointer') {
      throw new Error(`no dev pointer at ${installDir}`)
    }
    await writeFile(join(installDir, DEV_LINK_FILE), JSON.stringify({ enabled: opts.enabled }, null, 2), 'utf-8')
  }

  private async listInstallationsInScope(
    scopeRoot: string,
    scope: MiniAppScope,
    projectDir?: string,
  ): Promise<DevAppInstallation[]> {
    let names: string[]
    try {
      names = await readdir(scopeRoot)
    } catch {
      return []
    }
    const out: DevAppInstallation[] = []
    for (const appId of names) {
      const installDir = join(scopeRoot, appId)
      const devLink = await this.readDevLink(installDir)
      if (!devLink) continue
      out.push({
        scope,
        installDir,
        enabled: devLink.enabled,
        ...(scope === 'project' && projectDir ? { projectDir } : {}),
      })
    }
    return out
  }

  async listAllInstallations(knownProjects: readonly string[]): Promise<Map<string, DevAppInstallation[]>> {
    const grouped = new Map<string, DevAppInstallation[]>()
    const add = (appId: string, inst: DevAppInstallation): void => {
      const list = grouped.get(appId) ?? []
      list.push(inst)
      grouped.set(appId, list)
    }
    for (const inst of await this.listInstallationsInScope(this.userAppsDir(), 'user')) {
      add(basename(inst.installDir), inst)
    }
    for (const projectDir of knownProjects) {
      for (const inst of await this.listInstallationsInScope(this.projectAppsDir(projectDir), 'project', projectDir)) {
        add(basename(inst.installDir), inst)
      }
    }
    return grouped
  }

  async listDevRegistryView(knownProjects: readonly string[]): Promise<DevRegistryView[]> {
    const entries = await this.devRegistry.listEntries()
    const installs = await this.listAllInstallations(knownProjects)
    const out: DevRegistryView[] = []
    for (const entry of entries) {
      const exists = await this.devRegistry.sourceDirExists(entry.sourceDir)
      out.push({
        ...entry,
        status: exists ? 'ok' : 'missing',
        installations: installs.get(entry.appId) ?? [],
      })
    }
    return out
  }

  async registerDevMiniApp(sourceDir: string, name?: string): Promise<DevRegistryEntry> {
    if (!isAbsolute(sourceDir)) {
      throw new Error(`directory must be an absolute path, got: ${sourceDir}`)
    }
    const detected = await this.detectStandaloneApp(sourceDir)
    if (!detected) {
      throw new Error(`no manifest.json found at ${sourceDir} or ${join(sourceDir, 'dist')}`)
    }
    const distDir = detected.distDir ?? detected.installDir
    return this.devRegistry.upsertEntry({
      appId: detected.manifest.appId,
      sourceDir,
      distDir,
      name: name ?? detected.manifest.name,
    })
  }

  async unregisterDevMiniApp(
    appId: string,
    cascade: boolean,
    knownProjects: readonly string[],
  ): Promise<void> {
    if (cascade) {
      const installs = await this.listAllInstallations(knownProjects)
      for (const inst of installs.get(appId) ?? []) {
        await this.removeDevPointer({ appId, scope: inst.scope, projectDir: inst.projectDir })
      }
    }
    await this.devRegistry.removeEntry(appId)
  }

  async setupDevMiniApp(input: SetupDevMiniAppInput): Promise<SetupDevMiniAppResult> {
    const template = input.template ?? 'vanilla'
    const slug = slugify(input.name) || 'miniapp'
    const appId = input.appId ? assertValidAppId(input.appId) : `${slug}-${Date.now().toString(36)}`
    const scope: MiniAppScope = input.projectDir ? 'project' : 'user'
    const sourceDir = input.targetDir
      ? resolve(input.targetDir)
      : input.projectDir
        ? join(input.projectDir, 'apps', slug)
        : join(this.superoneHome, 'dev-apps', appId)

    if (input.projectDir) {
      // project.open stores a realpath, while the caller may still hold the
      // symlinked path it created (`/var` vs `/private/var`).
      const normalizedRoot = canonicalPath(input.projectDir)
      const canonicalSource = canonicalPath(sourceDir)
      const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`
      if (canonicalSource !== normalizedRoot && !canonicalSource.startsWith(prefix)) {
        throw new Error(`targetDir must be inside projectDir: ${sourceDir}`)
      }
    }

    const manifest: MiniAppManifest = {
      appId,
      name: input.name,
      main: 'node.js',
      apiVersion: 2,
      isDev: true,
      ...(input.description ? { description: input.description } : {}),
    }
    const files: GeneratedFile[] = template === 'react'
      ? generateReactFiles({ name: input.name, manifest }, this.sharedDtsDir)
      : generateVanillaFiles({ name: input.name, manifest })

    for (const file of files) {
      const dest = join(sourceDir, file.path)
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, file.content, 'utf-8')
    }

    const distDir = template === 'react' ? join(sourceDir, 'dist') : sourceDir
    await this.devRegistry.upsertEntry({ appId, sourceDir, distDir, name: input.name })
    const installDir = await this.writeDevPointer({ appId, scope, projectDir: input.projectDir })

    return {
      appId,
      sourceDir,
      distDir,
      files: files.map((file) => file.path),
      entry: { id: appId, manifest, installDir, distDir },
    }
  }
}
