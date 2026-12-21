import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  MiniAppDevRegistrySetupResult,
  MiniAppDevRegistryUpdateTypesResult,
  MiniAppListEntry,
  MiniAppReadAllowedFileResult,
  MiniAppTopicEvent,
} from '@superone/shared/environment/miniapp-rpc'
import {
  isDevAppEntry,
  type DevRegistryEntry,
  type DevRegistryView,
  type MiniAppAssetResponse,
  type MiniAppDevServerStatus,
  type MiniAppEntry,
  type MiniAppHostInfo,
  type MiniAppHostLogEvent,
  type MiniAppInstallMeta,
  type MiniAppInstallResult,
  type MiniAppPackResult,
  type MiniAppPreviewResult,
} from '@superone/shared/miniapp-types'
import { readAllowedMiniAppFile, readMiniAppAsset } from './assets'
import { MiniAppAuthorizationRegistry } from './authorization'
import { MiniAppDevRegistry } from './dev-registry'
import { portFromOrigin, probeDevServer, readLoopbackDevServerOrigin } from './dev-server'
import { MiniAppHostManager, type MiniAppHostManagerOptions, type MiniAppHostStartArgs } from './host-manager'
import { MiniAppPackager } from './packager'
import { assertValidAppId, MiniAppService, type MiniAppServiceLogger } from './service'
import { MiniAppStateStore } from './state'
import { generateHostDts, generateSuperoneDts } from './templates'

export interface MiniAppEventDelivery {
  projectId: string | null
  appId: string
  event: MiniAppTopicEvent
}

export interface MiniAppRuntimeOptions {
  environmentId: string
  superoneHome: string
  version: string
  sharedDtsDir?: string
  stagingBaseDir?: string
  resolveProjectDir?: (projectId: string) => string | null
  listProjectDirs?: () => string[]
  hostManager?: Omit<MiniAppHostManagerOptions, 'environmentId' | 'version' | 'stateStore' | 'onHostsChanged' | 'onHostLog' | 'onEvent'>
  logger?: MiniAppServiceLogger
  onToolInterceptSubmit?: (sessionId: string, callId: string, userInput: Record<string, unknown>) => void | Promise<void>
  onToolInterceptCancel?: (sessionId: string, callId: string, reason?: string) => void | Promise<void>
}

export class MiniAppRuntime {
  readonly environmentId: string
  readonly superoneHome: string
  readonly devRegistry: MiniAppDevRegistry
  readonly service: MiniAppService
  readonly stateStore: MiniAppStateStore
  readonly packager: MiniAppPackager
  readonly authorization: MiniAppAuthorizationRegistry
  readonly hostManager: MiniAppHostManager

  private readonly sharedDtsDir?: string
  private readonly resolveProjectDirFn: (projectId: string) => string | null
  private readonly listProjectDirsFn: () => string[]
  private readonly onToolInterceptSubmit?: MiniAppRuntimeOptions['onToolInterceptSubmit']
  private readonly onToolInterceptCancel?: MiniAppRuntimeOptions['onToolInterceptCancel']
  private readonly hostListeners = new Set<(hosts: MiniAppHostInfo[]) => void>()
  private readonly logListeners = new Set<(log: MiniAppHostLogEvent) => void>()
  private readonly eventListeners = new Set<(delivery: MiniAppEventDelivery) => void>()

  constructor(opts: MiniAppRuntimeOptions) {
    this.environmentId = opts.environmentId
    this.superoneHome = opts.superoneHome
    this.sharedDtsDir = opts.sharedDtsDir
    this.resolveProjectDirFn = opts.resolveProjectDir ?? (() => null)
    this.listProjectDirsFn = opts.listProjectDirs ?? (() => [])
    this.onToolInterceptSubmit = opts.onToolInterceptSubmit
    this.onToolInterceptCancel = opts.onToolInterceptCancel
    this.devRegistry = new MiniAppDevRegistry(opts.superoneHome, opts.logger)
    this.service = new MiniAppService({
      superoneHome: opts.superoneHome,
      devRegistry: this.devRegistry,
      sharedDtsDir: opts.sharedDtsDir,
      logger: opts.logger,
    })
    this.stateStore = new MiniAppStateStore(opts.superoneHome)
    this.packager = new MiniAppPackager({
      superoneHome: opts.superoneHome,
      stateStore: this.stateStore,
      stagingBaseDir: opts.stagingBaseDir,
    })
    this.authorization = new MiniAppAuthorizationRegistry()
    this.hostManager = new MiniAppHostManager({
      environmentId: opts.environmentId,
      version: opts.version,
      stateStore: this.stateStore,
      ...(opts.hostManager ?? {}),
      onHostsChanged: (hosts) => { for (const fn of [...this.hostListeners]) fn(hosts) },
      onHostLog: (log) => { for (const fn of [...this.logListeners]) fn(log) },
      onEvent: (projectId, appId, payload) => {
        const delivery: MiniAppEventDelivery = {
          projectId,
          appId,
          event: {
            type: 'miniapp_event',
            event: payload.event,
            payload: payload.payload,
            ...(payload.targetClientId ? { targetClientId: payload.targetClientId } : {}),
          },
        }
        for (const fn of [...this.eventListeners]) fn(delivery)
      },
    })
  }

  private resolveProjectDir(projectId: string | null | undefined): string | null {
    if (!projectId) return null
    const dir = this.resolveProjectDirFn(projectId)
    if (!dir) throw new Error(`Unknown projectId: ${projectId}`)
    return dir
  }

  private assetDirOf(entry: MiniAppEntry): string {
    return entry.distDir ?? entry.installDir
  }

  private async toListEntry(entry: MiniAppEntry): Promise<MiniAppListEntry> {
    const dev = isDevAppEntry(entry)
    let devServerPort: number | undefined
    if (dev) {
      const origin = await readLoopbackDevServerOrigin(this.devRegistry, entry.id, this.assetDirOf(entry))
      if (origin) devServerPort = portFromOrigin(origin)
    }
    return { ...entry, isDev: dev, ...(devServerPort !== undefined ? { devServerPort } : {}) }
  }

  private async requireApp(projectId: string | null, appId: string) {
    assertValidAppId(appId)
    const projectDir = this.resolveProjectDir(projectId)
    const entry = await this.service.findApp(projectDir, appId)
    if (!entry || entry.orphan) throw new Error(`Mini-app not found: ${appId}`)
    return { projectDir, entry, assetDir: this.assetDirOf(entry) }
  }

  private async buildStartArgs(projectId: string | null, projectDir: string | null, entry: MiniAppEntry): Promise<MiniAppHostStartArgs> {
    const assetDir = this.assetDirOf(entry)
    const storagePaths = await this.stateStore.resolveStoragePaths(projectDir, entry.id)
    return {
      environmentId: this.environmentId,
      projectId,
      projectDir: projectDir ?? assetDir,
      appId: entry.id,
      name: entry.manifest.name,
      appPath: assetDir,
      entryPath: join(assetDir, entry.manifest.main),
      background: entry.manifest.background === true,
      devLogs: entry.manifest.isDev === true || isDevAppEntry(entry),
      ...storagePaths,
    }
  }

  async list(projectId?: string | null): Promise<MiniAppListEntry[]> {
    const entries = await this.service.discoverAll(this.resolveProjectDir(projectId))
    return Promise.all(entries.map((entry) => this.toListEntry(entry)))
  }

  async open(input: {
    projectId: string | null
    appId: string
    clientId: string
    sessionId?: string
    surface?: 'desktop' | 'mobile'
    clientSessionId?: string
  }): Promise<{ host: MiniAppHostInfo; entry: MiniAppListEntry }> {
    const { projectDir, entry } = await this.requireApp(input.projectId, input.appId)
    const startArgs = await this.buildStartArgs(input.projectId, projectDir, entry)
    const host = this.hostManager.startHost(startArgs)
    this.hostManager.attachClient(input.projectId, input.appId, {
      clientId: input.clientId,
      surface: input.surface ?? 'desktop',
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.clientSessionId ? { clientSessionId: input.clientSessionId } : {}),
    })
    if (input.sessionId) {
      this.authorization.grant(input.sessionId, { appId: entry.id, projectId: input.projectId, projectDir: startArgs.projectDir, entry })
    }
    return { host, entry: await this.toListEntry(entry) }
  }

  close(input: { projectId: string | null; appId: string; clientId: string }): void {
    this.hostManager.detachClient(input.projectId, input.appId, input.clientId)
  }

  async authorize(input: { projectId: string | null; sessionId: string; appIds: string[] }): Promise<string[]> {
    const authorized: string[] = []
    for (const appId of new Set(input.appIds)) {
      try {
        const { projectDir, entry } = await this.requireApp(input.projectId, appId)
        const startArgs = await this.buildStartArgs(input.projectId, projectDir, entry)
        this.hostManager.startHost(startArgs)
        this.authorization.grant(input.sessionId, { appId: entry.id, projectId: input.projectId, projectDir: startArgs.projectDir, entry })
        authorized.push(entry.id)
      } catch { /* one app failing does not block the rest */ }
    }
    return authorized
  }

  unauthorize(input: { projectId: string | null; sessionId: string; appIds: string[] }): void {
    for (const appId of input.appIds) this.authorization.revoke(input.sessionId, appId)
  }

  hostList(): MiniAppHostInfo[] { return this.hostManager.listHosts() }
  hostStop(input: { projectId: string | null; appId: string }): void { this.hostManager.stopHost(input.projectId, input.appId) }

  async hostRestart(input: { projectId: string | null; appId: string }): Promise<MiniAppHostInfo> {
    const { projectDir, entry } = await this.requireApp(input.projectId, input.appId)
    return this.hostManager.restartHost(input.projectId, input.appId, await this.buildStartArgs(input.projectId, projectDir, entry))
  }

  rpc(input: {
    projectId: string | null
    appId: string
    clientId: string
    sessionId?: string
    invocationId: string
    method: string
    params?: unknown
    clientSessionId?: string
    signal?: AbortSignal
  }): Promise<unknown> {
    return this.hostManager.callRpc(input)
  }

  rpcCancel(input: { projectId: string | null; appId: string; invocationId: string }): void {
    this.hostManager.cancelRpc(input.projectId, input.appId, input.invocationId)
  }

  cancelClient(clientSessionId: string): void {
    this.hostManager.cancelClientInvocations(clientSessionId)
  }

  async readAsset(input: {
    projectId: string | null
    appId: string
    path: string
    ifNoneMatch?: string
    offset?: number
    length?: number
  }): Promise<MiniAppAssetResponse> {
    const { entry, assetDir } = await this.requireApp(input.projectId, input.appId)
    return readMiniAppAsset({
      appId: entry.id,
      assetDir,
      manifest: entry.manifest,
      requestedPath: input.path,
      ifNoneMatch: input.ifNoneMatch,
      offset: input.offset,
      length: input.length,
      devRegistry: this.devRegistry,
    })
  }

  async devServer(input: { projectId: string | null; appId: string }): Promise<MiniAppDevServerStatus> {
    const { assetDir } = await this.requireApp(input.projectId, input.appId)
    return probeDevServer(this.devRegistry, input.appId, assetDir)
  }

  async toolInterceptSubmit(input: { sessionId: string; callId: string; userInput: Record<string, unknown> }): Promise<void> {
    if (!this.onToolInterceptSubmit) throw new Error('Tool intercept submission is not configured')
    await this.onToolInterceptSubmit(input.sessionId, input.callId, input.userInput)
  }

  async toolInterceptCancel(input: { sessionId: string; callId: string; reason?: string }): Promise<void> {
    if (!this.onToolInterceptCancel) throw new Error('Tool intercept cancellation is not configured')
    await this.onToolInterceptCancel(input.sessionId, input.callId, input.reason)
  }

  async readAllowedFile(input: {
    projectId: string | null
    appId: string
    path: string
    offset?: number
    length?: number
  }): Promise<MiniAppReadAllowedFileResult> {
    const { projectDir, entry } = await this.requireApp(input.projectId, input.appId)
    const storagePaths = await this.stateStore.resolveStoragePaths(projectDir, entry.id)
    return readAllowedMiniAppFile({
      allowedRoots: [
        ...(projectDir ? [projectDir] : []),
        storagePaths.workspaceStoragePath,
        storagePaths.globalStoragePath,
      ],
      filePath: input.path,
      offset: input.offset,
      length: input.length,
    })
  }

  uploadPackageChunk(input: {
    uploadId: string
    offset: number
    total: number
    sha256?: string
    chunkBase64: string
    final: boolean
    fileName?: string
  }) {
    return this.packager.uploadPackageChunk(input)
  }

  preview(input: { packagePath?: string; uploadId?: string }): Promise<MiniAppPreviewResult> {
    return this.packager.previewApp(input)
  }

  confirmInstall(input: { tempDir: string; projectId: string | null; preapprovedTools?: string[] }): Promise<MiniAppInstallResult> {
    return this.packager.confirmInstall(input.tempDir, this.resolveProjectDir(input.projectId), input.preapprovedTools)
  }

  cancelInstall(input: { tempDir: string }): Promise<void> { return this.packager.cancelInstall(input.tempDir) }

  async uninstall(input: { projectId: string | null; appId: string; scope: 'user' | 'project' }): Promise<void> {
    const projectDir = input.scope === 'project' ? this.resolveProjectDir(input.projectId) : null
    this.hostManager.stopByAppId(input.appId)
    await this.packager.uninstallApp(input.appId, projectDir, input.scope)
  }

  pack(input: { sourceDir: string; outputPath?: string }): Promise<MiniAppPackResult> {
    return this.packager.packApp(input.sourceDir, input.outputPath ?? dirname(input.sourceDir))
  }

  getInstallMeta(input: { projectId: string | null; appId: string }): Promise<MiniAppInstallMeta | null> {
    return this.packager.getInstallMeta(input.appId, this.resolveProjectDir(input.projectId))
  }

  getPreapproved(appId: string): Promise<string[]> { return this.packager.getPreapproved(appId) }
  setPreapproved(appId: string, tools: string[]): Promise<string[]> { return this.packager.setPreapproved(appId, tools) }
  listDevRegistry(): Promise<DevRegistryView[]> { return this.service.listDevRegistryView(this.listProjectDirsFn()) }
  registerDev(sourceDir: string): Promise<DevRegistryEntry> { return this.service.registerDevMiniApp(sourceDir) }

  async unregisterDev(appId: string, cascade?: boolean): Promise<void> {
    this.hostManager.stopByAppId(appId)
    await this.service.unregisterDevMiniApp(appId, cascade === true, this.listProjectDirsFn())
  }

  async installDev(input: { appId: string; scope: 'user' | 'project'; projectId?: string | null }): Promise<void> {
    const projectDir = input.scope === 'project' ? this.resolveProjectDir(input.projectId) : null
    await this.service.installDevPointer({ appId: input.appId, scope: input.scope, projectDir })
  }

  async uninstallDev(input: { appId: string; scope: 'user' | 'project'; projectId?: string | null }): Promise<void> {
    const projectDir = input.scope === 'project' ? this.resolveProjectDir(input.projectId) : null
    await this.service.removeDevPointer({ appId: input.appId, scope: input.scope, projectDir })
  }

  async setDevEnabled(input: { appId: string; scope: 'user' | 'project'; projectId?: string | null; enabled: boolean }): Promise<void> {
    const projectDir = input.scope === 'project' ? this.resolveProjectDir(input.projectId) : null
    await this.service.setDevPointerEnabled({ appId: input.appId, scope: input.scope, projectDir, enabled: input.enabled })
  }

  async setupDev(input: {
    projectId: string | null
    name: string
    template?: 'vanilla' | 'react'
    targetDir?: string
    description?: string
    appId?: string
  }): Promise<MiniAppDevRegistrySetupResult> {
    const result = await this.service.setupDevMiniApp({
      projectDir: this.resolveProjectDir(input.projectId),
      name: input.name,
      template: input.template,
      targetDir: input.targetDir,
      description: input.description,
      appId: input.appId,
    })
    return { appId: result.appId, sourceDir: result.sourceDir, distDir: result.distDir, files: result.files }
  }

  async updateTypes(appId: string): Promise<MiniAppDevRegistryUpdateTypesResult> {
    const reg = await this.devRegistry.lookupByAppId(appId)
    if (!reg) throw new Error(`dev-registry has no entry for appId=${appId}`)
    const srcDir = join(reg.sourceDir, 'src')
    await mkdir(srcDir, { recursive: true })
    await writeFile(join(srcDir, 'superone.d.ts'), generateSuperoneDts(this.sharedDtsDir), 'utf-8')
    await writeFile(join(srcDir, 'superone-host.d.ts'), generateHostDts(this.sharedDtsDir), 'utf-8')
    return { updatedFiles: ['src/superone.d.ts', 'src/superone-host.d.ts'] }
  }

  onHostsChanged(listener: (hosts: MiniAppHostInfo[]) => void): () => void {
    this.hostListeners.add(listener)
    return () => { this.hostListeners.delete(listener) }
  }

  onHostLog(listener: (log: MiniAppHostLogEvent) => void): () => void {
    this.logListeners.add(listener)
    return () => { this.logListeners.delete(listener) }
  }

  onEvent(listener: (delivery: MiniAppEventDelivery) => void): () => void {
    this.eventListeners.add(listener)
    return () => { this.eventListeners.delete(listener) }
  }

  dispose(): void {
    this.hostManager.stopAll()
    this.stateStore.closeAll()
    this.hostListeners.clear()
    this.logListeners.clear()
    this.eventListeners.clear()
  }
}
