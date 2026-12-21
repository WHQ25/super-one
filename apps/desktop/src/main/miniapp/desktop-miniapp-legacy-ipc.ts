import { join } from 'node:path'
import { dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { isDevAppEntry } from '@superone/shared/miniapp-types'
import log from '../logger'
import {
  getDesktopMiniAppRuntime,
  isPathExposableByApp,
  rememberMiniAppBasePath,
  setAllowedMedia,
} from './desktop-miniapp-runtime'
import { registerMiniAppOrigin } from './miniapp-origin-registry'

export interface LegacyMiniAppIpcDeps {
  getMainWindow: () => BrowserWindow | null
  getRecentProjectDirs: () => string[]
  getLocalEnvironmentId: () => string
  authorizeLocalSessionApps: (appIds: string[], projectDir: string, sessionId: string) => Promise<string[]>
  unregisterLocalSessionApps: (appIds: string[], sessionId: string) => void
  unregisterAppAcrossSessions: (appId: string) => string[]
  markSessionNeedsRebuild: (sessionId: string) => void
  updatePreapprovedTools: (appId: string, tools: string[]) => void
  submitLocalToolIntercept: (callId: string, userInput: Record<string, unknown>) => void
  cancelLocalToolIntercept: (callId: string, reason?: string) => void
}

export function registerLegacyMiniAppIpc(deps: LegacyMiniAppIpcDeps): void {
  ipcMain.handle(AgentIpcChannels.MINIAPP_GET_PRELOAD_PATH, () => join(__dirname, '../preload/miniapp-preload.js'))

  ipcMain.handle(AgentIpcChannels.MINIAPP_LIST, async (_e, projectDir?: string) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) return []
    const apps = await runtime.service.discoverAll(projectDir ?? null)
    const envId = deps.getLocalEnvironmentId()
    return apps.map((app) => {
      rememberMiniAppBasePath(app.id, app.distDir ?? app.installDir)
      const origin = registerMiniAppOrigin({
        environmentId: envId,
        projectId: null,
        appId: app.id,
        isDev: isDevAppEntry(app),
      })
      setAllowedMedia(app.id, (app.manifest.permissions?.media ?? []).map((m) => m.kind), origin.originHost)
      return { ...app, originHost: origin.originHost }
    })
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_AUTHORIZE, (_e, appIds: string[], projectDir: string, sessionId: string) =>
    deps.authorizeLocalSessionApps(appIds, projectDir, sessionId))

  ipcMain.handle(AgentIpcChannels.MINIAPP_UNAUTHORIZE, (_e, appIds: string[], _projectDir: string, sessionId: string) => {
    if (Array.isArray(appIds) && appIds.length > 0) {
      deps.unregisterLocalSessionApps(appIds, sessionId)
      deps.markSessionNeedsRebuild(sessionId)
    }
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_SUBMIT, (_e, callId: string, userInput: Record<string, unknown>) => {
    deps.submitLocalToolIntercept(callId, userInput ?? {})
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_CANCEL, (_e, callId: string, reason?: string) => {
    deps.cancelLocalToolIntercept(callId, reason)
  })

  ipcMain.handle(AgentIpcChannels.MINIAPP_HOST_LIST, () => getDesktopMiniAppRuntime()?.hostManager.listHosts() ?? [])
  ipcMain.handle(AgentIpcChannels.MINIAPP_HOST_STOP, async (_e, projectDir: string, appId: string) => {
    await getDesktopMiniAppRuntime()?.hostManager.stopHost(projectDir || null, appId)
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_SERVER, async (_e, appId: string) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) return null
    const status = await runtime.devServer({ projectId: null, appId }).catch(() => null)
    return status?.active ? (status.url ?? (status.port ? `http://127.0.0.1:${status.port}` : null)) : null
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DETECT_DEV, async (_e, projectDir: string) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) return []
    const apps = await runtime.service.discoverProjectApps(projectDir)
    for (const app of apps) rememberMiniAppBasePath(app.id, app.distDir ?? app.installDir)
    return apps
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_PREVIEW, async (_e, s1appPath: string) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) throw new Error('MiniAppRuntime is unavailable')
    return runtime.packager.previewApp({ packagePath: s1appPath })
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_CONFIRM_INSTALL, async (_e, tempDir: string, projectDir?: string, preapprovedTools?: string[]) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) throw new Error('MiniAppRuntime is unavailable')
    return runtime.packager.confirmInstall(tempDir, projectDir ?? null, preapprovedTools)
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_CANCEL_INSTALL, async (_e, tempDir: string) => {
    await getDesktopMiniAppRuntime()?.packager.cancelInstall(tempDir)
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_UNINSTALL, async (_e, appId: string, installDir?: string) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) return
    const affected = deps.unregisterAppAcrossSessions(appId)
    for (const sid of affected) deps.markSessionNeedsRebuild(sid)
    runtime.hostManager.stopByAppId(appId)
    const scope = installDir && installDir.includes('/.superone/apps/') ? 'user' : 'project'
    await runtime.packager.uninstallApp(appId, null, scope)
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_PACK, async (_e, appDir: string, outputDir: string) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) throw new Error('MiniAppRuntime is unavailable')
    return runtime.packager.packApp(appDir, outputDir)
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_GET_INSTALL_META, async (_e, appId: string) => {
    return getDesktopMiniAppRuntime()?.packager.getInstallMeta(appId, null) ?? null
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_GET_PREAPPROVED, async (_e, appId: string) => {
    return getDesktopMiniAppRuntime()?.packager.getPreapproved(appId) ?? []
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_SET_PREAPPROVED, async (_e, appId: string, tools: string[]) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) return
    await runtime.packager.setPreapproved(appId, tools)
    deps.updatePreapprovedTools(appId, tools)
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_LIST, async () => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) return []
    return runtime.service.listDevRegistryView(deps.getRecentProjectDirs())
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_ADD, async () => {
    const runtime = getDesktopMiniAppRuntime()
    const win = deps.getMainWindow()
    if (!runtime || !win) return null
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      title: 'Select mini-app source directory',
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return runtime.service.registerDevMiniApp(result.filePaths[0])
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_REMOVE, async (_e, appId: string, cascade?: boolean) => {
    await getDesktopMiniAppRuntime()?.service.unregisterDevMiniApp(appId, !!cascade, deps.getRecentProjectDirs())
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_INSTALL, async (_e, appId: string, scope: 'user' | 'project', projectDir?: string, force?: boolean) => {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) throw new Error('MiniAppRuntime is unavailable')
    const installDir = await runtime.service.installDevPointer({ appId, scope, projectDir, force })
    return { installDir }
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_UNINSTALL, async (_e, appId: string, scope: 'user' | 'project', projectDir?: string) => {
    await getDesktopMiniAppRuntime()?.service.removeDevPointer({ appId, scope, projectDir })
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_SET_ENABLED, async (_e, appId: string, scope: 'user' | 'project', enabled: boolean, projectDir?: string) => {
    await getDesktopMiniAppRuntime()?.service.setDevPointerEnabled({ appId, scope, projectDir, enabled })
  })
  ipcMain.handle(AgentIpcChannels.MINIAPP_DEV_REGISTRY_REVEAL_SOURCE, async (_e, appId: string) => {
    const entry = await getDesktopMiniAppRuntime()?.devRegistry.lookupByAppId(appId)
    if (entry) shell.showItemInFolder(entry.sourceDir)
  })
  ipcMain.on(AgentIpcChannels.MINIAPP_SHOW_ITEM_IN_FOLDER, (_e, projectDir: string, appId: string, targetPath: string) => {
    if (typeof projectDir !== 'string' || typeof appId !== 'string') return
    if (!isPathExposableByApp(projectDir, appId, targetPath)) {
      log.warn('[miniapp show-item] path outside app scope: %s', targetPath)
      return
    }
    shell.showItemInFolder(targetPath)
  })
}
