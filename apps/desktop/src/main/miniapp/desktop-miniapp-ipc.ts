import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { ipcMain, type BrowserWindow } from 'electron'
import type { MiniAppRuntime } from '@superone/runtime/miniapp'
import type { MiniAppsGateway } from '@superone/shared/environment/miniapp-rpc'
import type { MiniAppHostInfo, MiniAppHostLogEvent } from '@superone/shared/miniapp-types'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { getEnvironmentHost } from '../environment'
import { windowControlIpc } from '../session/control-context'
import { setRemoteMiniAppUiHandler } from '../environment/host-action-executor'
import { rememberMiniAppBasePath, setAllowedMedia } from './desktop-miniapp-runtime'
import { registerLegacyMiniAppIpc, type LegacyMiniAppIpcDeps } from './desktop-miniapp-legacy-ipc'
import { downloadMiniAppAllowedFile, registerMiniAppDragDownloadUrl } from './miniapp-file-transfer'
import { clearMiniAppOriginsForEnvironment, registerMiniAppOrigin } from './miniapp-origin-registry'
import { sharedMiniAppAssetCache } from './miniapp-asset-cache'

export interface DesktopMiniAppIpcDeps extends LegacyMiniAppIpcDeps {
  getAllWindows: () => BrowserWindow[]
}

const UPLOAD_CHUNK_BYTES = 512 * 1024
const hostUnsubscribers = new Map<string, () => void>()
const eventUnsubscribers = new Map<string, () => void>()

function broadcast(getAllWindows: () => BrowserWindow[], channel: string, payload: unknown): void {
  for (const win of getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function resolveEnvGateway(environmentId: string | undefined, localEnvId: string): {
  environmentId: string
  gateway: MiniAppsGateway | null
  isLocal: boolean
  loopbackConnectionId?: string
  loopbackTunnelV1?: boolean
} {
  const envId = environmentId && environmentId.length > 0 ? environmentId : localEnvId
  const host = getEnvironmentHost()
  const isLocal = envId === localEnvId
  const gw = host.getGateway(envId)
  return {
    environmentId: envId,
    gateway: gw?.miniapps ?? null,
    isLocal,
    ...(isLocal ? {} : { loopbackConnectionId: envId, loopbackTunnelV1: true }),
  }
}

function requireGateway(environmentId: string | undefined, localEnvId: string) {
  const resolved = resolveEnvGateway(environmentId, localEnvId)
  if (!resolved.gateway) {
    throw new Error(`Mini-apps gateway unavailable for environment ${resolved.environmentId}`)
  }
  return { ...resolved, gateway: resolved.gateway }
}

function ensureHostSubscription(envId: string, gateway: MiniAppsGateway, getAllWindows: () => BrowserWindow[]): void {
  if (hostUnsubscribers.has(envId)) return
  const unsubHosts = gateway.onHostsChanged((hosts: MiniAppHostInfo[]) => {
    broadcast(getAllWindows, AgentIpcChannels.MINIAPP_HOST_STATE, { environmentId: envId, hosts })
  })
  const unsubLogs = gateway.onHostLog((entry: MiniAppHostLogEvent) => {
    broadcast(getAllWindows, AgentIpcChannels.MINIAPP_HOST_LOG, { environmentId: envId, ...entry })
  })
  hostUnsubscribers.set(envId, () => {
    unsubHosts()
    unsubLogs()
  })
}

export function bindLocalMiniAppRuntimeSubscriptions(
  runtime: MiniAppRuntime,
  getAllWindows: () => BrowserWindow[],
): () => void {
  const envId = runtime.environmentId
  const unsubHosts = runtime.onHostsChanged((hosts) => {
    broadcast(getAllWindows, AgentIpcChannels.MINIAPP_HOST_STATE, { environmentId: envId, hosts })
  })
  const unsubLogs = runtime.onHostLog((entry) => {
    broadcast(getAllWindows, AgentIpcChannels.MINIAPP_HOST_LOG, { environmentId: envId, ...entry })
  })
  const unsubEvents = runtime.onEvent((delivery) => {
    broadcast(getAllWindows, 'miniapp:env-event', {
      environmentId: envId,
      projectId: delivery.projectId,
      appId: delivery.appId,
      event: delivery.event,
    })
  })
  return () => {
    unsubHosts()
    unsubLogs()
    unsubEvents()
    clearMiniAppOriginsForEnvironment(envId)
  }
}

function acquireLease(isLocal: boolean, envId: string, sessionId: string) {
  return getEnvironmentHost().acquireSessionControl(isLocal ? 'local' : envId, sessionId)
}

export function registerDesktopMiniAppIpc(deps: DesktopMiniAppIpcDeps): void {
  const windowIpc = windowControlIpc(ipcMain)
  setRemoteMiniAppUiHandler(async (req) => {
    const args = req.args ?? {}
    const envId = req.environmentId || (typeof args.environmentId === 'string' && args.environmentId.length > 0 ? args.environmentId : undefined)
    const projectId = typeof args.projectId === 'string' ? args.projectId : null
    const appId = typeof args.appId === 'string' ? args.appId : ''
    if (envId && appId) {
      const origin = registerMiniAppOrigin({
        environmentId: envId,
        projectId,
        appId,
        isDev: req.toolName === 'miniapp_dev_preview' || args.isDev === true,
        loopbackConnectionId: envId,
        loopbackTunnelV1: true,
      })
      broadcast(deps.getAllWindows, 'miniapp:remote-ui-action', {
        toolName: req.toolName,
        environmentId: envId,
        sessionId: req.sessionId,
        args,
        originHost: origin.originHost,
        partition: origin.partition,
      })
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, originHost: origin.originHost, partition: origin.partition }) }],
      }
    }
    broadcast(deps.getAllWindows, 'miniapp:remote-ui-action', {
      toolName: req.toolName,
      environmentId: req.environmentId,
      sessionId: req.sessionId,
      args,
    })
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }
  })

  ipcMain.handle('miniapp:register-origin', (_e, input: {
    environmentId: string
    projectId: string | null
    appId: string
    isDev?: boolean
    devServerPort?: number
  }) => {
    const localId = deps.getLocalEnvironmentId()
    const isRemote = input.environmentId !== localId
    return registerMiniAppOrigin({
      environmentId: input.environmentId,
      projectId: input.projectId,
      appId: input.appId,
      isDev: input.isDev,
      devServerPort: input.devServerPort,
      ...(isRemote ? { loopbackConnectionId: input.environmentId, loopbackTunnelV1: true } : {}),
    })
  })

  ipcMain.handle('miniapp:env-list', async (_e, environmentId: string | undefined, projectId: string | null) => {
    const localId = deps.getLocalEnvironmentId()
    const { environmentId: envId, gateway, isLocal } = requireGateway(environmentId, localId)
    ensureHostSubscription(envId, gateway, deps.getAllWindows)
    const apps = await gateway.list({ projectId })
    return apps.map((app) => {
      const origin = registerMiniAppOrigin({
        environmentId: envId,
        projectId,
        appId: app.id,
        isDev: app.isDev,
        devServerPort: app.devServerPort,
        ...(isLocal ? {} : { loopbackConnectionId: envId, loopbackTunnelV1: true }),
      })
      if (isLocal) rememberMiniAppBasePath(app.id, app.distDir ?? app.installDir)
      setAllowedMedia(app.id, (app.manifest.permissions?.media ?? []).map((m) => m.kind), origin.originHost)
      return { ...app, originHost: origin.originHost }
    })
  })

  windowIpc.handle('miniapp:env-open', async (_e, input: {
    environmentId?: string
    projectId: string | null
    appId: string
    clientId: string
    sessionId?: string
  }) => {
    const localId = deps.getLocalEnvironmentId()
    const { environmentId: envId, gateway, isLocal } = requireGateway(input.environmentId, localId)
    ensureHostSubscription(envId, gateway, deps.getAllWindows)
    let sessionId = input.sessionId
    let control: { leaseId: string; generation: string } | undefined
    if (sessionId) {
      try {
        control = await acquireLease(isLocal, envId, sessionId)
      } catch (err) {
        if ((err as { code?: string })?.code !== 'not_found') throw err
        sessionId = undefined
      }
    }
    const res = await gateway.open({
      projectId: input.projectId,
      appId: input.appId,
      clientId: input.clientId,
      sessionId,
      surface: 'desktop',
      ...(control ? { leaseId: control.leaseId, generation: control.generation } : {}),
    })
    const origin = registerMiniAppOrigin({
      environmentId: envId,
      projectId: input.projectId,
      appId: input.appId,
      isDev: res.entry.isDev,
      devServerPort: res.entry.devServerPort,
      ...(isLocal ? {} : { loopbackConnectionId: envId, loopbackTunnelV1: true }),
    })
    setAllowedMedia(input.appId, (res.entry.manifest.permissions?.media ?? []).map((m) => m.kind), origin.originHost)
    if (isLocal) rememberMiniAppBasePath(input.appId, res.entry.distDir ?? res.entry.installDir)
    const subKey = `${envId}\0${input.projectId ?? '_'}\0${input.appId}`
    if (!isLocal && !eventUnsubscribers.has(subKey)) {
      const unsub = gateway.subscribeEvents(input.projectId, input.appId, (event) => {
        broadcast(deps.getAllWindows, 'miniapp:env-event', {
          environmentId: envId,
          projectId: input.projectId,
          appId: input.appId,
          event,
        })
      })
      eventUnsubscribers.set(subKey, unsub)
    }
    return { ...res, originHost: origin.originHost, partition: origin.partition }
  })

  ipcMain.handle('miniapp:env-close', async (_e, input: {
    environmentId?: string
    projectId: string | null
    appId: string
    clientId: string
    sessionId?: string
  }) => {
    const { gateway } = requireGateway(input.environmentId, deps.getLocalEnvironmentId())
    await gateway.close({
      projectId: input.projectId,
      appId: input.appId,
      clientId: input.clientId,
      sessionId: input.sessionId,
    })
  })

  ipcMain.handle('miniapp:env-rpc', async (_e, input: {
    environmentId?: string
    projectId: string | null
    appId: string
    clientId: string
    sessionId?: string
    invocationId: string
    method: string
    params?: unknown
  }) => {
    const { gateway } = requireGateway(input.environmentId, deps.getLocalEnvironmentId())
    return gateway.rpc({
      projectId: input.projectId,
      appId: input.appId,
      clientId: input.clientId,
      sessionId: input.sessionId,
      invocationId: input.invocationId,
      method: input.method,
      params: input.params,
    })
  })

  ipcMain.handle('miniapp:env-rpc-cancel', async (_e, input: {
    environmentId?: string
    projectId: string | null
    appId: string
    invocationId: string
  }) => {
    const { gateway } = requireGateway(input.environmentId, deps.getLocalEnvironmentId())
    await gateway.rpcCancel({
      projectId: input.projectId,
      appId: input.appId,
      invocationId: input.invocationId,
    })
  })

  ipcMain.handle('miniapp:env-host-list', async (_e, environmentId?: string) => {
    const localId = deps.getLocalEnvironmentId()
    const { environmentId: envId, gateway } = requireGateway(environmentId, localId)
    ensureHostSubscription(envId, gateway, deps.getAllWindows)
    return gateway.hostList()
  })

  ipcMain.handle('miniapp:env-host-stop', async (_e, input: {
    environmentId?: string
    projectId: string | null
    appId: string
  }) => {
    const { gateway } = requireGateway(input.environmentId, deps.getLocalEnvironmentId())
    await gateway.hostStop({ projectId: input.projectId, appId: input.appId })
  })

  ipcMain.handle('miniapp:env-host-restart', async (_e, input: {
    environmentId?: string
    projectId: string | null
    appId: string
  }) => {
    const { environmentId: envId, gateway } = requireGateway(input.environmentId, deps.getLocalEnvironmentId())
    sharedMiniAppAssetCache.deletePrefix(envId, input.projectId, input.appId)
    return gateway.hostRestart({ projectId: input.projectId, appId: input.appId })
  })

  ipcMain.handle('miniapp:env-dev-server', async (_e, input: {
    environmentId?: string
    projectId: string | null
    appId: string
  }) => {
    const { gateway } = requireGateway(input.environmentId, deps.getLocalEnvironmentId())
    return gateway.devServer({ projectId: input.projectId, appId: input.appId })
  })

  windowIpc.handle('miniapp:env-intercept-submit', async (_e, input: {
    environmentId?: string
    sessionId: string
    callId: string
    userInput: Record<string, unknown>
  }) => {
    const localId = deps.getLocalEnvironmentId()
    const envId = input.environmentId || localId
    if (envId === localId) {
      deps.submitLocalToolIntercept(input.callId, input.userInput ?? {})
      return
    }
    const { gateway } = requireGateway(envId, localId)
    const control = await acquireLease(false, envId, input.sessionId)
    await gateway.toolInterceptSubmit({
      sessionId: input.sessionId,
      callId: input.callId,
      userInput: input.userInput ?? {},
      leaseId: control.leaseId,
      generation: control.generation,
    })
  })

  windowIpc.handle('miniapp:env-intercept-cancel', async (_e, input: {
    environmentId?: string
    sessionId: string
    callId: string
    reason?: string
  }) => {
    const localId = deps.getLocalEnvironmentId()
    const envId = input.environmentId || localId
    if (envId === localId) {
      deps.cancelLocalToolIntercept(input.callId, input.reason)
      return
    }
    const { gateway } = requireGateway(envId, localId)
    const control = await acquireLease(false, envId, input.sessionId)
    await gateway.toolInterceptCancel({
      sessionId: input.sessionId,
      callId: input.callId,
      reason: input.reason,
      leaseId: control.leaseId,
      generation: control.generation,
    })
  })

  ipcMain.handle('miniapp:download-file', async (_e, input: {
    environmentId?: string
    projectId: string | null
    appId: string
    path: string
    suggestedName?: string
  }) => {
    const { gateway } = requireGateway(input.environmentId, deps.getLocalEnvironmentId())
    return downloadMiniAppAllowedFile({
      gateway,
      projectId: input.projectId,
      appId: input.appId,
      path: input.path,
      suggestedName: input.suggestedName,
      parentWindow: deps.getMainWindow(),
    })
  })

  ipcMain.handle('miniapp:remote-drag-url', async (_e, input: {
    environmentId: string
    projectId: string | null
    appId: string
    path: string
  }) => {
    const { gateway } = requireGateway(input.environmentId, deps.getLocalEnvironmentId())
    return registerMiniAppDragDownloadUrl({
      gateway,
      projectId: input.projectId,
      appId: input.appId,
      path: input.path,
    })
  })

  ipcMain.handle('miniapp:env-upload-preview', async (_e, input: {
    environmentId?: string
    s1appPath: string
  }) => {
    const localId = deps.getLocalEnvironmentId()
    const { gateway, isLocal } = requireGateway(input.environmentId, localId)
    if (isLocal) return gateway.preview({ packagePath: input.s1appPath })
    const buf = await readFile(input.s1appPath)
    const uploadId = randomUUID()
    const fileName = basename(input.s1appPath)
    let offset = 0
    while (offset < buf.byteLength) {
      const end = Math.min(buf.byteLength, offset + UPLOAD_CHUNK_BYTES)
      const final = end >= buf.byteLength
      await gateway.uploadPackageChunk({
        uploadId,
        offset,
        total: buf.byteLength,
        chunkBase64: buf.subarray(offset, end).toString('base64'),
        final,
        ...(final ? { fileName } : {}),
      })
      offset = end
    }
    return gateway.preview({ uploadId })
  })

  registerLegacyMiniAppIpc(deps)
}
