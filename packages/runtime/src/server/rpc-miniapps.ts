import { OPERATION_SCOPES } from '@superone/shared/environment'
import { asRecord, mapThrown, requireScopes, type RpcHandlerTable } from './rpc-helpers'
import { MINIAPP_DEV_REGISTRY_HANDLERS } from './rpc-miniapps-dev'
import {
  assertSessionLease,
  ensureProjectExists,
  projectIdOrNull,
  requireNonEmpty,
  type MiniAppsPort,
  type MiniAppsRpcContext,
} from './rpc-miniapps-port'
import type { RpcContext as HostRpcContext } from './rpc-context'

export type { MiniAppsPort }

export function cancelMiniAppInvocationsForClient(
  ctx: Pick<HostRpcContext, 'miniApps'>,
  clientSessionId: string,
): void {
  ctx.miniApps?.cancelClient?.(clientSessionId)
}

export const MINIAPP_HANDLERS: RpcHandlerTable<MiniAppsRpcContext> = {
  'miniapp.list': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    const projectId = projectIdOrNull(asRecord(payload).projectId)
    const missing = ensureProjectExists(ctx, projectId)
    if (missing) return missing
    try {
      return { result: { apps: await ctx.miniApps.list(projectId) } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.open': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const clientId = requireNonEmpty(p.clientId, 'clientId')
    if (typeof clientId !== 'string') return clientId
    const projectId = projectIdOrNull(p.projectId)
    const missing = ensureProjectExists(ctx, projectId)
    if (missing) return missing
    const sessionId = typeof p.sessionId === 'string' && p.sessionId ? p.sessionId : undefined
    try {
      if (sessionId) assertSessionLease(ctx, sessionId, p)
      return {
        result: await ctx.miniApps.open({
          projectId,
          appId,
          clientId,
          sessionId,
          surface: p.surface === 'mobile' ? 'mobile' : 'desktop',
          clientSessionId: ctx.client.clientSessionId,
        }),
      }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.close': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const clientId = requireNonEmpty(p.clientId, 'clientId')
    if (typeof clientId !== 'string') return clientId
    try {
      await ctx.miniApps.close({
        projectId: projectIdOrNull(p.projectId),
        appId,
        clientId,
        ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}),
      })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.authorize': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
    if (denied) return denied
    const p = asRecord(payload)
    const sessionId = requireNonEmpty(p.sessionId, 'sessionId')
    if (typeof sessionId !== 'string') return sessionId
    if (!Array.isArray(p.appIds)) return { error: { code: 'invalid_argument', message: 'appIds must be an array' } }
    const projectId = projectIdOrNull(p.projectId)
    const missing = ensureProjectExists(ctx, projectId)
    if (missing) return missing
    try {
      assertSessionLease(ctx, sessionId, p)
      const appIds = p.appIds.filter((id): id is string => typeof id === 'string')
      return { result: { authorized: await ctx.miniApps.authorize({ projectId, sessionId, appIds }) } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.unauthorize': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
    if (denied) return denied
    const p = asRecord(payload)
    const sessionId = requireNonEmpty(p.sessionId, 'sessionId')
    if (typeof sessionId !== 'string') return sessionId
    if (!Array.isArray(p.appIds)) return { error: { code: 'invalid_argument', message: 'appIds must be an array' } }
    try {
      assertSessionLease(ctx, sessionId, p)
      await ctx.miniApps.unauthorize({
        projectId: projectIdOrNull(p.projectId),
        sessionId,
        appIds: p.appIds.filter((id): id is string => typeof id === 'string'),
      })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.hostList': async (_payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
    if (denied) return denied
    try {
      return { result: { hosts: await ctx.miniApps.hostList() } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.hostStop': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    try {
      await ctx.miniApps.hostStop({ projectId: projectIdOrNull(p.projectId), appId })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.hostRestart': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const projectId = projectIdOrNull(p.projectId)
    const missing = ensureProjectExists(ctx, projectId)
    if (missing) return missing
    try {
      return { result: await ctx.miniApps.hostRestart({ projectId, appId }) }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.rpc': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const clientId = requireNonEmpty(p.clientId, 'clientId')
    if (typeof clientId !== 'string') return clientId
    const invocationId = requireNonEmpty(p.invocationId, 'invocationId')
    if (typeof invocationId !== 'string') return invocationId
    const method = requireNonEmpty(p.method, 'method')
    if (typeof method !== 'string') return method
    const sessionId = typeof p.sessionId === 'string' && p.sessionId ? p.sessionId : undefined
    try {
      const result = await ctx.miniApps.rpc({
        projectId: projectIdOrNull(p.projectId),
        appId,
        clientId,
        invocationId,
        method,
        params: p.params,
        sessionId,
        clientSessionId: ctx.client.clientSessionId,
      })
      return { result: { result } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.rpcCancel': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const invocationId = requireNonEmpty(p.invocationId, 'invocationId')
    if (typeof invocationId !== 'string') return invocationId
    try {
      await ctx.miniApps.rpcCancel({ projectId: projectIdOrNull(p.projectId), appId, invocationId })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.readAsset': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const assetPath = requireNonEmpty(p.path, 'path')
    if (typeof assetPath !== 'string') return assetPath
    const projectId = projectIdOrNull(p.projectId)
    const missing = ensureProjectExists(ctx, projectId)
    if (missing) return missing
    try {
      return {
        result: await ctx.miniApps.readAsset({
          projectId,
          appId,
          path: assetPath,
          ifNoneMatch: typeof p.ifNoneMatch === 'string' ? p.ifNoneMatch : undefined,
          offset: typeof p.offset === 'number' ? p.offset : undefined,
          length: typeof p.length === 'number' ? p.length : undefined,
        }),
      }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.devServer': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    try {
      return { result: await ctx.miniApps.devServer({ projectId: projectIdOrNull(p.projectId), appId }) }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.toolInterceptSubmit': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
    if (denied) return denied
    const p = asRecord(payload)
    const sessionId = requireNonEmpty(p.sessionId, 'sessionId')
    if (typeof sessionId !== 'string') return sessionId
    const callId = requireNonEmpty(p.callId, 'callId')
    if (typeof callId !== 'string') return callId
    try {
      assertSessionLease(ctx, sessionId, p)
      await ctx.miniApps.toolInterceptSubmit({ sessionId, callId, userInput: asRecord(p.userInput) })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.toolInterceptCancel': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
    if (denied) return denied
    const p = asRecord(payload)
    const sessionId = requireNonEmpty(p.sessionId, 'sessionId')
    if (typeof sessionId !== 'string') return sessionId
    const callId = requireNonEmpty(p.callId, 'callId')
    if (typeof callId !== 'string') return callId
    try {
      assertSessionLease(ctx, sessionId, p)
      await ctx.miniApps.toolInterceptCancel({
        sessionId,
        callId,
        reason: typeof p.reason === 'string' ? p.reason : undefined,
      })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.readAllowedFile': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const filePath = requireNonEmpty(p.path, 'path')
    if (typeof filePath !== 'string') return filePath
    const projectId = projectIdOrNull(p.projectId)
    const missing = ensureProjectExists(ctx, projectId)
    if (missing) return missing
    try {
      return {
        result: await ctx.miniApps.readAllowedFile({
          projectId,
          appId,
          path: filePath,
          offset: typeof p.offset === 'number' ? p.offset : undefined,
          length: typeof p.length === 'number' ? p.length : undefined,
        }),
      }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.uploadPackageChunk': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const uploadId = requireNonEmpty(p.uploadId, 'uploadId')
    if (typeof uploadId !== 'string') return uploadId
    if (typeof p.chunkBase64 !== 'string' || typeof p.offset !== 'number' || typeof p.total !== 'number') {
      return { error: { code: 'invalid_argument', message: 'offset, total, and chunkBase64 required' } }
    }
    try {
      return {
        result: await ctx.miniApps.uploadPackageChunk({
          uploadId,
          offset: p.offset,
          total: p.total,
          chunkBase64: p.chunkBase64,
          final: p.final === true,
          sha256: typeof p.sha256 === 'string' ? p.sha256 : undefined,
          fileName: typeof p.fileName === 'string' ? p.fileName : undefined,
        }),
      }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.preview': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    try {
      return {
        result: await ctx.miniApps.preview({
          packagePath: typeof p.packagePath === 'string' ? p.packagePath : undefined,
          uploadId: typeof p.uploadId === 'string' ? p.uploadId : undefined,
        }),
      }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.confirmInstall': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const tempDir = requireNonEmpty(p.tempDir, 'tempDir')
    if (typeof tempDir !== 'string') return tempDir
    const projectId = projectIdOrNull(p.projectId)
    const missing = ensureProjectExists(ctx, projectId)
    if (missing) return missing
    try {
      const preapprovedTools = Array.isArray(p.preapprovedTools)
        ? p.preapprovedTools.filter((t): t is string => typeof t === 'string')
        : undefined
      return { result: await ctx.miniApps.confirmInstall({ tempDir, projectId, preapprovedTools }) }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.cancelInstall': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const tempDir = requireNonEmpty(asRecord(payload).tempDir, 'tempDir')
    if (typeof tempDir !== 'string') return tempDir
    try {
      await ctx.miniApps.cancelInstall({ tempDir })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.uninstall': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const scope = p.scope === 'project' ? 'project' : 'user'
    const projectId = projectIdOrNull(p.projectId)
    if (scope === 'project') {
      const missing = ensureProjectExists(ctx, projectId)
      if (missing) return missing
    }
    try {
      await ctx.miniApps.uninstall({ projectId, appId, scope })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.pack': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const sourceDir = requireNonEmpty(p.sourceDir, 'sourceDir')
    if (typeof sourceDir !== 'string') return sourceDir
    try {
      return {
        result: await ctx.miniApps.pack({
          sourceDir,
          outputPath: typeof p.outputPath === 'string' ? p.outputPath : undefined,
        }),
      }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.getInstallMeta': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    try {
      return { result: await ctx.miniApps.getInstallMeta({ projectId: projectIdOrNull(p.projectId), appId }) }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.getPreapproved': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    const appId = requireNonEmpty(asRecord(payload).appId, 'appId')
    if (typeof appId !== 'string') return appId
    try {
      return { result: { tools: await ctx.miniApps.getPreapproved(appId) } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.setPreapproved': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    if (!Array.isArray(p.tools)) return { error: { code: 'invalid_argument', message: 'tools must be an array' } }
    try {
      return { result: { tools: await ctx.miniApps.setPreapproved(appId, p.tools.filter((t): t is string => typeof t === 'string')) } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  ...MINIAPP_DEV_REGISTRY_HANDLERS,
}
