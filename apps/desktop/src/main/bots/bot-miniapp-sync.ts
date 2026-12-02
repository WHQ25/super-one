import log from '../logger'
import { prepareMiniAppHostLaunch } from '../miniapp/miniapp-host-launch'
import { restartMiniAppHost, stopMiniAppHost } from '../miniapp/miniapp-host'
import { cacheAppEntry, discoverProjectApps } from '../miniapp/miniapp-service'
import { closeMiniAppState } from '../miniapp/miniapp-state'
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
  const touchedSessions = new Set<string>()

  for (const appId of removed) {
    stopMiniAppHost(botHome, appId)
    for (const sid of sessionIds) {
      if (isSessionAuthorizedForApp(sid, botHome, appId)) touchedSessions.add(sid)
      unregisterAppTools(sid, appId)
    }
    unregisterAppTemplates(botHome, appId)
    closeMiniAppState(appId)
  }

  if (added.length > 0 || changed.length > 0) {
    try {
      const entries = await discoverProjectApps(botHome)
      for (const entry of entries) cacheAppEntry(entry)
    } catch (err) {
      log.warn('[bots] discovering mini-apps in %s failed: %s', botHome, String(err))
    }
  }

  for (const appId of changed) {
    try {
      const { manifest, args } = await prepareMiniAppHostLaunch(appId, botHome)
      refreshAppDefinitions(botHome, appId, manifest)
      restartMiniAppHost(botHome, appId, args)
      for (const sid of sessionIds) {
        if (isSessionAuthorizedForApp(sid, botHome, appId)) touchedSessions.add(sid)
      }
    } catch (err) {
      log.warn('[bots] restarting changed mini-app %s in %s failed: %s', appId, botHome, String(err))
    }
  }

  for (const sid of touchedSessions) {
    notifySessionToolsChanged(sid)
  }
}
