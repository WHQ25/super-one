import type { MutatingControlContext } from './lease'
import type {
  DevRegistryEntry,
  DevRegistryView,
  MiniAppAssetResponse,
  MiniAppDevServerStatus,
  MiniAppEntry,
  MiniAppHostInfo,
  MiniAppHostLogEvent,
  MiniAppInstallMeta,
  MiniAppInstallResult,
  MiniAppPackResult,
  MiniAppPreviewResult,
} from '../miniapp-types'

export const MINIAPP_ASSET_CHUNK_MAX_BYTES = 1024 * 1024

export interface MiniAppListEntry extends MiniAppEntry {
  isDev: boolean
  devServerPort?: number
  assetRevision?: string
}

export interface MiniAppOkResult {
  ok: true
}

export interface MiniAppListRequest {
  projectId?: string | null
}

export interface MiniAppListResult {
  apps: MiniAppListEntry[]
}

export interface MiniAppOpenRequest extends Partial<MutatingControlContext> {
  projectId: string | null
  appId: string
  clientId: string
  sessionId?: string
  surface?: 'desktop' | 'mobile'
}

export interface MiniAppOpenResult {
  host: MiniAppHostInfo
  entry: MiniAppListEntry
}

export interface MiniAppCloseRequest {
  projectId: string | null
  appId: string
  clientId: string
  sessionId?: string
}

export interface MiniAppAuthorizeRequest extends Partial<MutatingControlContext> {
  projectId: string | null
  sessionId: string
  appIds: string[]
}

export interface MiniAppAuthorizeResult {
  authorized: string[]
}

export interface MiniAppUnauthorizeRequest extends Partial<MutatingControlContext> {
  projectId: string | null
  sessionId: string
  appIds: string[]
}

export type MiniAppHostListRequest = Record<string, never>

export interface MiniAppHostListResult {
  hosts: MiniAppHostInfo[]
}

export interface MiniAppHostControlRequest {
  projectId: string | null
  appId: string
}

export interface MiniAppRpcRequest {
  projectId: string | null
  appId: string
  clientId: string
  sessionId?: string
  invocationId: string
  method: string
  params?: unknown
}

export interface MiniAppRpcResult<T = unknown> {
  result: T
}

export interface MiniAppRpcCancelRequest {
  projectId: string | null
  appId: string
  invocationId: string
}

export interface MiniAppReadAssetRequest {
  projectId: string | null
  appId: string
  path: string
  ifNoneMatch?: string
  offset?: number
  length?: number
}

export interface MiniAppDevServerRequest {
  projectId: string | null
  appId: string
}

export interface MiniAppToolInterceptSubmitRpcRequest extends Partial<MutatingControlContext> {
  sessionId: string
  callId: string
  userInput: Record<string, unknown>
}

export interface MiniAppToolInterceptCancelRpcRequest extends Partial<MutatingControlContext> {
  sessionId: string
  callId: string
  reason?: string
}

export interface MiniAppReadAllowedFileRequest {
  projectId: string | null
  appId: string
  path: string
  offset?: number
  length?: number
}

export interface MiniAppReadAllowedFileResult {
  fileName: string
  contentType: string
  size: number
  offset: number
  chunkBase64: string
  eof: boolean
}

export interface MiniAppUploadPackageChunkRequest {
  uploadId: string
  offset: number
  total: number
  sha256?: string
  chunkBase64: string
  final: boolean
  fileName?: string
}

export interface MiniAppUploadPackageChunkResult {
  ok: true
  bytesWritten: number
  stagedPath?: string
}

export interface MiniAppPreviewRequest {
  packagePath?: string
  uploadId?: string
}

export interface MiniAppConfirmInstallRequest {
  tempDir: string
  projectId: string | null
  preapprovedTools?: string[]
}

export interface MiniAppCancelInstallRequest {
  tempDir: string
}

export interface MiniAppUninstallRequest {
  projectId: string | null
  appId: string
  scope: 'user' | 'project'
}

export interface MiniAppPackRequest {
  sourceDir: string
  outputPath?: string
}

export interface MiniAppGetInstallMetaRequest {
  projectId: string | null
  appId: string
}

export interface MiniAppGetPreapprovedRequest {
  appId: string
}

export interface MiniAppSetPreapprovedRequest {
  appId: string
  tools: string[]
}

export interface MiniAppPreapprovedResult {
  tools: string[]
}

export type MiniAppDevRegistryListRequest = Record<string, never>

export interface MiniAppDevRegistryListResult {
  entries: DevRegistryView[]
}

export interface MiniAppDevRegistryRegisterRequest {
  sourceDir: string
}

export interface MiniAppDevRegistryUnregisterRequest {
  appId: string
  cascade?: boolean
}

export interface MiniAppDevRegistryInstallRequest {
  appId: string
  scope: 'user' | 'project'
  projectId?: string | null
}

export interface MiniAppDevRegistryUninstallRequest {
  appId: string
  scope: 'user' | 'project'
  projectId?: string | null
}

export interface MiniAppDevRegistrySetEnabledRequest {
  appId: string
  scope: 'user' | 'project'
  projectId?: string | null
  enabled: boolean
}

export interface MiniAppDevRegistrySetupRequest {
  projectId: string | null
  name: string
  template?: 'vanilla' | 'react'
  targetDir?: string
  description?: string
  appId?: string
}

export interface MiniAppDevRegistrySetupResult {
  appId: string
  sourceDir: string
  distDir: string
  files: string[]
}

export interface MiniAppDevRegistryUpdateTypesRequest {
  appId: string
}

export interface MiniAppDevRegistryUpdateTypesResult {
  updatedFiles: string[]
}

export interface MiniAppHostsChangedTopicEvent {
  type: 'miniapp_hosts_changed'
  hosts: MiniAppHostInfo[]
}

export interface MiniAppHostLogTopicEvent {
  type: 'miniapp_host_log'
  log: MiniAppHostLogEvent
}

export interface MiniAppTopicEvent {
  type: 'miniapp_event'
  event: string
  payload?: unknown
  targetClientId?: string
}

export type MiniAppHostsTopicPayload = MiniAppHostsChangedTopicEvent | MiniAppHostLogTopicEvent

export interface MiniAppCallMethods {
  'miniapp.list': { input: MiniAppListRequest; result: MiniAppListResult }
  'miniapp.open': { input: MiniAppOpenRequest; result: MiniAppOpenResult }
  'miniapp.close': { input: MiniAppCloseRequest; result: MiniAppOkResult }
  'miniapp.authorize': { input: MiniAppAuthorizeRequest; result: MiniAppAuthorizeResult }
  'miniapp.unauthorize': { input: MiniAppUnauthorizeRequest; result: MiniAppOkResult }
  'miniapp.hostList': { input: MiniAppHostListRequest; result: MiniAppHostListResult }
  'miniapp.hostStop': { input: MiniAppHostControlRequest; result: MiniAppOkResult }
  'miniapp.hostRestart': { input: MiniAppHostControlRequest; result: MiniAppHostInfo }
  'miniapp.rpc': { input: MiniAppRpcRequest; result: MiniAppRpcResult }
  'miniapp.rpcCancel': { input: MiniAppRpcCancelRequest; result: MiniAppOkResult }
  'miniapp.readAsset': { input: MiniAppReadAssetRequest; result: MiniAppAssetResponse }
  'miniapp.devServer': { input: MiniAppDevServerRequest; result: MiniAppDevServerStatus }
  'miniapp.toolInterceptSubmit': { input: MiniAppToolInterceptSubmitRpcRequest; result: MiniAppOkResult }
  'miniapp.toolInterceptCancel': { input: MiniAppToolInterceptCancelRpcRequest; result: MiniAppOkResult }
  'miniapp.readAllowedFile': { input: MiniAppReadAllowedFileRequest; result: MiniAppReadAllowedFileResult }
  'miniapp.uploadPackageChunk': { input: MiniAppUploadPackageChunkRequest; result: MiniAppUploadPackageChunkResult }
  'miniapp.preview': { input: MiniAppPreviewRequest; result: MiniAppPreviewResult }
  'miniapp.confirmInstall': { input: MiniAppConfirmInstallRequest; result: MiniAppInstallResult }
  'miniapp.cancelInstall': { input: MiniAppCancelInstallRequest; result: MiniAppOkResult }
  'miniapp.uninstall': { input: MiniAppUninstallRequest; result: MiniAppOkResult }
  'miniapp.pack': { input: MiniAppPackRequest; result: MiniAppPackResult }
  'miniapp.getInstallMeta': { input: MiniAppGetInstallMetaRequest; result: MiniAppInstallMeta | null }
  'miniapp.getPreapproved': { input: MiniAppGetPreapprovedRequest; result: MiniAppPreapprovedResult }
  'miniapp.setPreapproved': { input: MiniAppSetPreapprovedRequest; result: MiniAppPreapprovedResult }
  'miniapp.devRegistry.list': { input: MiniAppDevRegistryListRequest; result: MiniAppDevRegistryListResult }
  'miniapp.devRegistry.register': { input: MiniAppDevRegistryRegisterRequest; result: DevRegistryEntry }
  'miniapp.devRegistry.unregister': { input: MiniAppDevRegistryUnregisterRequest; result: MiniAppOkResult }
  'miniapp.devRegistry.install': { input: MiniAppDevRegistryInstallRequest; result: MiniAppOkResult }
  'miniapp.devRegistry.uninstall': { input: MiniAppDevRegistryUninstallRequest; result: MiniAppOkResult }
  'miniapp.devRegistry.setEnabled': { input: MiniAppDevRegistrySetEnabledRequest; result: MiniAppOkResult }
  'miniapp.devRegistry.setup': { input: MiniAppDevRegistrySetupRequest; result: MiniAppDevRegistrySetupResult }
  'miniapp.devRegistry.updateTypes': { input: MiniAppDevRegistryUpdateTypesRequest; result: MiniAppDevRegistryUpdateTypesResult }
}

export type MiniAppCallMethod = keyof MiniAppCallMethods

export const MINIAPP_RPC_METHODS: ReadonlySet<string> = new Set<MiniAppCallMethod>([
  'miniapp.list',
  'miniapp.open',
  'miniapp.close',
  'miniapp.authorize',
  'miniapp.unauthorize',
  'miniapp.hostList',
  'miniapp.hostStop',
  'miniapp.hostRestart',
  'miniapp.rpc',
  'miniapp.rpcCancel',
  'miniapp.readAsset',
  'miniapp.devServer',
  'miniapp.toolInterceptSubmit',
  'miniapp.toolInterceptCancel',
  'miniapp.readAllowedFile',
  'miniapp.uploadPackageChunk',
  'miniapp.preview',
  'miniapp.confirmInstall',
  'miniapp.cancelInstall',
  'miniapp.uninstall',
  'miniapp.pack',
  'miniapp.getInstallMeta',
  'miniapp.getPreapproved',
  'miniapp.setPreapproved',
  'miniapp.devRegistry.list',
  'miniapp.devRegistry.register',
  'miniapp.devRegistry.unregister',
  'miniapp.devRegistry.install',
  'miniapp.devRegistry.uninstall',
  'miniapp.devRegistry.setEnabled',
  'miniapp.devRegistry.setup',
  'miniapp.devRegistry.updateTypes',
])

export interface MiniAppsGateway {
  list(input?: MiniAppListRequest): Promise<MiniAppListEntry[]>
  open(input: MiniAppOpenRequest): Promise<MiniAppOpenResult>
  close(input: MiniAppCloseRequest): Promise<void>
  authorize(input: MiniAppAuthorizeRequest): Promise<string[]>
  unauthorize(input: MiniAppUnauthorizeRequest): Promise<void>
  hostList(): Promise<MiniAppHostInfo[]>
  hostStop(input: MiniAppHostControlRequest): Promise<void>
  hostRestart(input: MiniAppHostControlRequest): Promise<MiniAppHostInfo>
  rpc<TResult = unknown>(input: MiniAppRpcRequest): Promise<TResult>
  rpcCancel(input: MiniAppRpcCancelRequest): Promise<void>
  readAsset(input: MiniAppReadAssetRequest): Promise<MiniAppAssetResponse>
  devServer(input: MiniAppDevServerRequest): Promise<MiniAppDevServerStatus>
  toolInterceptSubmit(input: MiniAppToolInterceptSubmitRpcRequest): Promise<void>
  toolInterceptCancel(input: MiniAppToolInterceptCancelRpcRequest): Promise<void>
  readAllowedFile(input: MiniAppReadAllowedFileRequest): Promise<MiniAppReadAllowedFileResult>
  uploadPackageChunk(input: MiniAppUploadPackageChunkRequest): Promise<MiniAppUploadPackageChunkResult>
  preview(input: MiniAppPreviewRequest): Promise<MiniAppPreviewResult>
  confirmInstall(input: MiniAppConfirmInstallRequest): Promise<MiniAppInstallResult>
  cancelInstall(input: MiniAppCancelInstallRequest): Promise<void>
  uninstall(input: MiniAppUninstallRequest): Promise<void>
  pack(input: MiniAppPackRequest): Promise<MiniAppPackResult>
  getInstallMeta(input: MiniAppGetInstallMetaRequest): Promise<MiniAppInstallMeta | null>
  getPreapproved(input: MiniAppGetPreapprovedRequest): Promise<string[]>
  setPreapproved(input: MiniAppSetPreapprovedRequest): Promise<string[]>
  readonly devRegistry: {
    list(): Promise<DevRegistryView[]>
    register(input: MiniAppDevRegistryRegisterRequest): Promise<DevRegistryEntry>
    unregister(input: MiniAppDevRegistryUnregisterRequest): Promise<void>
    install(input: MiniAppDevRegistryInstallRequest): Promise<void>
    uninstall(input: MiniAppDevRegistryUninstallRequest): Promise<void>
    setEnabled(input: MiniAppDevRegistrySetEnabledRequest): Promise<void>
    setup(input: MiniAppDevRegistrySetupRequest): Promise<MiniAppDevRegistrySetupResult>
    updateTypes(input: MiniAppDevRegistryUpdateTypesRequest): Promise<MiniAppDevRegistryUpdateTypesResult>
  }
  onHostsChanged(handler: (hosts: MiniAppHostInfo[]) => void): () => void
  onHostLog(handler: (log: MiniAppHostLogEvent) => void): () => void
  subscribeEvents(
    projectId: string | null,
    appId: string,
    handler: (event: MiniAppTopicEvent) => void,
  ): () => void
}
