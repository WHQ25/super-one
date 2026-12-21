import type {
  MiniAppAuthorizeRequest,
  MiniAppCancelInstallRequest,
  MiniAppCloseRequest,
  MiniAppConfirmInstallRequest,
  MiniAppDevRegistryInstallRequest,
  MiniAppDevRegistrySetEnabledRequest,
  MiniAppDevRegistrySetupRequest,
  MiniAppDevRegistrySetupResult,
  MiniAppDevRegistryUninstallRequest,
  MiniAppDevRegistryUpdateTypesResult,
  MiniAppDevServerRequest,
  MiniAppGetInstallMetaRequest,
  MiniAppHostControlRequest,
  MiniAppListEntry,
  MiniAppOpenRequest,
  MiniAppOpenResult,
  MiniAppPackRequest,
  MiniAppPreviewRequest,
  MiniAppReadAllowedFileRequest,
  MiniAppReadAllowedFileResult,
  MiniAppReadAssetRequest,
  MiniAppRpcCancelRequest,
  MiniAppRpcRequest,
  MiniAppToolInterceptCancelRpcRequest,
  MiniAppToolInterceptSubmitRpcRequest,
  MiniAppUnauthorizeRequest,
  MiniAppUninstallRequest,
  MiniAppUploadPackageChunkRequest,
  MiniAppUploadPackageChunkResult,
} from '@superone/shared/environment/miniapp-rpc'
import type {
  DevRegistryEntry,
  DevRegistryView,
  MiniAppAssetResponse,
  MiniAppDevServerStatus,
  MiniAppHostInfo,
  MiniAppHostLogEvent,
  MiniAppInstallMeta,
  MiniAppInstallResult,
  MiniAppPackResult,
  MiniAppPreviewResult,
} from '@superone/shared/miniapp-types'
import type { MiniAppEventDelivery } from '../miniapp/runtime'
import type { RpcContext as HostRpcContext, RpcResult } from './rpc-context'

export interface MiniAppsPort {
  list(projectId?: string | null): Promise<MiniAppListEntry[]>
  open(input: MiniAppOpenRequest & { clientSessionId?: string }): Promise<MiniAppOpenResult>
  close(input: MiniAppCloseRequest): void | Promise<void>
  authorize(input: MiniAppAuthorizeRequest): Promise<string[]>
  unauthorize(input: MiniAppUnauthorizeRequest): void | Promise<void>
  hostList(): MiniAppHostInfo[] | Promise<MiniAppHostInfo[]>
  hostStop(input: MiniAppHostControlRequest): void | Promise<void>
  hostRestart(input: MiniAppHostControlRequest): Promise<MiniAppHostInfo>
  rpc(input: MiniAppRpcRequest & { clientSessionId?: string; signal?: AbortSignal }): Promise<unknown>
  rpcCancel(input: MiniAppRpcCancelRequest): void | Promise<void>
  cancelClient?(clientSessionId: string): void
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
  getPreapproved(appId: string): Promise<string[]>
  setPreapproved(appId: string, tools: string[]): Promise<string[]>
  listDevRegistry(): Promise<DevRegistryView[]>
  registerDev(sourceDir: string): Promise<DevRegistryEntry>
  unregisterDev(appId: string, cascade?: boolean): Promise<void>
  installDev(input: MiniAppDevRegistryInstallRequest): Promise<void>
  uninstallDev(input: MiniAppDevRegistryUninstallRequest): Promise<void>
  setDevEnabled(input: MiniAppDevRegistrySetEnabledRequest): Promise<void>
  setupDev(input: MiniAppDevRegistrySetupRequest): Promise<MiniAppDevRegistrySetupResult>
  updateTypes(appId: string): Promise<MiniAppDevRegistryUpdateTypesResult>
  onHostsChanged?(listener: (hosts: MiniAppHostInfo[]) => void): () => void
  onHostLog?(listener: (log: MiniAppHostLogEvent) => void): () => void
  onEvent?(listener: (delivery: MiniAppEventDelivery) => void): () => void
}

export type MiniAppsRpcContext = HostRpcContext & Required<Pick<HostRpcContext, 'miniApps'>>

export function assertSessionLease(
  ctx: MiniAppsRpcContext,
  sessionId: string,
  payload: Record<string, unknown>,
): void {
  ctx.leases.assertValid({
    resource: { environmentId: ctx.identity.environmentId, sessionId },
    leaseId: typeof payload.leaseId === 'string' ? payload.leaseId : '',
    generation: typeof payload.generation === 'string' ? payload.generation : '',
    holderClientId: ctx.client.clientSessionId,
  })
}

export function projectIdOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function ensureProjectExists(ctx: MiniAppsRpcContext, projectId: string | null): RpcResult | null {
  if (!projectId || !ctx.projects) return null
  if (!ctx.projects.get(projectId)) {
    return { error: { code: 'not_found', message: `Project not found: ${projectId}` } }
  }
  return null
}

export function requireNonEmpty(value: unknown, field: string): string | RpcResult {
  if (typeof value !== 'string' || !value) {
    return { error: { code: 'invalid_argument', message: `${field} required` } }
  }
  return value
}
