import { OPERATION_SCOPES } from '@superone/shared/environment'
import { asRecord, mapThrown, requireScopes, type RpcHandlerTable } from './rpc-helpers'
import {
  ensureProjectExists,
  projectIdOrNull,
  requireNonEmpty,
  type MiniAppsRpcContext,
} from './rpc-miniapps-port'

export const MINIAPP_DEV_REGISTRY_HANDLERS: RpcHandlerTable<MiniAppsRpcContext> = {
  'miniapp.devRegistry.list': async (_payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    try {
      return { result: { entries: await ctx.miniApps.listDevRegistry() } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.devRegistry.register': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const sourceDir = requireNonEmpty(asRecord(payload).sourceDir, 'sourceDir')
    if (typeof sourceDir !== 'string') return sourceDir
    try {
      return { result: await ctx.miniApps.registerDev(sourceDir) }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.devRegistry.unregister': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    try {
      await ctx.miniApps.unregisterDev(appId, p.cascade === true)
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.devRegistry.install': async (payload, ctx) => {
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
      await ctx.miniApps.installDev({ appId, scope, projectId })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.devRegistry.uninstall': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const scope = p.scope === 'project' ? 'project' : 'user'
    try {
      await ctx.miniApps.uninstallDev({ appId, scope, projectId: projectIdOrNull(p.projectId) })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.devRegistry.setEnabled': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const appId = requireNonEmpty(p.appId, 'appId')
    if (typeof appId !== 'string') return appId
    const scope = p.scope === 'project' ? 'project' : 'user'
    try {
      await ctx.miniApps.setDevEnabled({
        appId,
        scope,
        projectId: projectIdOrNull(p.projectId),
        enabled: p.enabled === true,
      })
      return { result: { ok: true } }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.devRegistry.setup': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const p = asRecord(payload)
    const name = requireNonEmpty(p.name, 'name')
    if (typeof name !== 'string') return name
    const projectId = projectIdOrNull(p.projectId)
    const missing = ensureProjectExists(ctx, projectId)
    if (missing) return missing
    try {
      return {
        result: await ctx.miniApps.setupDev({
          projectId,
          name,
          template: p.template === 'react' ? 'react' : 'vanilla',
          targetDir: typeof p.targetDir === 'string' ? p.targetDir : undefined,
          description: typeof p.description === 'string' ? p.description : undefined,
          appId: typeof p.appId === 'string' ? p.appId : undefined,
        }),
      }
    } catch (error) {
      return mapThrown(error)
    }
  },
  'miniapp.devRegistry.updateTypes': async (payload, ctx) => {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
    if (denied) return denied
    const appId = requireNonEmpty(asRecord(payload).appId, 'appId')
    if (typeof appId !== 'string') return appId
    try {
      return { result: await ctx.miniApps.updateTypes(appId) }
    } catch (error) {
      return mapThrown(error)
    }
  },
}
