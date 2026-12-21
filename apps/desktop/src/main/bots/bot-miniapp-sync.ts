import log from '../logger'
import { getDesktopMiniAppRuntime, rememberMiniAppBasePath } from '../miniapp/desktop-miniapp-runtime'
import {
  isSessionAuthorizedForApp,
  notifySessionToolsChanged,
  refreshAppDefinitions,
  unregisterAppTemplates,
  unregisterAppTools,
} from '../mcp/superone-mcp-server'

export async function syncBotMiniApps(input: {
  botHome: string
  added: string[]
  removed: string[]
  changed: string[]
  sessionIds: string[]
}): Promise<void> {
  const { botHome, added, removed, changed, sessionIds } = input
  const runtime = getDesktopMiniAppRuntime()
  const touchedSessions = new Set<string>()

  for (const appId of removed) {
    if (runtime) {
      runtime.hostManager.stopHost(botHome, appId)
      runtime.stateStore.closeApp(appId)
    }
    for (const sid of sessionIds) {
      if (isSessionAuthorizedForApp(sid, botHome, appId)) touchedSessions.add(sid)
      unregisterAppTools(sid, appId)
    }
    unregisterAppTemplates(botHome, appId)
  }

  if (runtime && (added.length > 0 || changed.length > 0)) {
    try {
      const entries = await runtime.service.discoverProjectApps(botHome)
      for (const entry of entries) rememberMiniAppBasePath(entry.id, entry.distDir ?? entry.installDir)
    } catch (err) {
      log.warn('[bots] discovering mini-apps in %s failed: %s', botHome, String(err))
    }
  }

  if (runtime) {
    for (const appId of changed) {
      try {
        const entry = await runtime.service.findApp(botHome, appId)
        if (!entry) continue
        refreshAppDefinitions(botHome, appId, entry.manifest)
        await runtime.hostRestart({ projectId: botHome, appId })
        for (const sid of sessionIds) {
          if (isSessionAuthorizedForApp(sid, botHome, appId)) touchedSessions.add(sid)
        }
      } catch (err) {
        log.warn('[bots] restarting changed mini-app %s in %s failed: %s', appId, botHome, String(err))
      }
    }
  }

  for (const sid of touchedSessions) {
    notifySessionToolsChanged(sid)
  }
}
