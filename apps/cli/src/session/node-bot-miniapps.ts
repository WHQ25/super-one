import type { MiniAppRuntime } from '@superone/runtime/miniapp'

export async function syncCliBotMiniApps(
  miniApps: MiniAppRuntime | undefined,
  botHome: string,
  added: readonly string[],
  removed: readonly string[],
  changed: readonly string[],
): Promise<void> {
  if (!miniApps) return
  for (const appId of removed) {
    miniApps.hostManager.stopHost(null, appId)
    miniApps.stateStore.closeApp(appId)
  }
  if (added.length === 0 && changed.length === 0) return
  const entries = await miniApps.service.discoverProjectApps(botHome).catch(() => [])
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  for (const appId of changed) {
    const entry = byId.get(appId)
    if (!entry || entry.orphan) continue
    const assetDir = entry.distDir ?? entry.installDir
    const storagePaths = await miniApps.stateStore.resolveStoragePaths(botHome, appId)
    miniApps.hostManager.restartHost(null, appId, {
      environmentId: miniApps.environmentId,
      projectId: null,
      projectDir: botHome,
      appId: entry.id,
      name: entry.manifest.name,
      appPath: assetDir,
      entryPath: `${assetDir}/${entry.manifest.main}`,
      background: entry.manifest.background === true,
      devLogs: entry.manifest.isDev === true,
      ...storagePaths,
    })
  }
}
