import { readdir, rm } from 'fs/promises'
import { join } from 'path'
import { app, session } from 'electron'
import {
  BROWSER_DEFAULT_PARTITION,
  browserPartitionForProfile,
  DEFAULT_BROWSER_PROFILE_ID,
  parseBrowserPartition,
  type AppSettings,
  type BrowserUserAgentPreset,
} from '@superone/shared/agent-types'
import { onAppSettingsSaved, readAppSettings } from '../app-settings-service'

export {
  isMultiProfileEnabled,
  listAgentBrowserProfiles,
  resolveProfileForAgent,
  resolveProfileForUser,
} from './browser-profile-policy'

type SessionHook = (ses: Electron.Session, partition: string) => void

const PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/
const initializedPartitions = new Set<string>()
const browserSessions = new WeakSet<Electron.Session>()
const hookedSessions = new WeakSet<Electron.Session>()
const rawUserAgents = new WeakMap<Electron.Session, string>()
const sessionHooks: SessionHook[] = []
let settingsSubscribed = false

const SAFARI_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15'
const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1'

function assertValidProfileId(profileId: string): string {
  if (!PROFILE_ID_RE.test(profileId)) {
    throw new Error(`Invalid browser profile id: ${profileId}`)
  }
  return profileId
}

export function isBrowserPartition(partition: string): boolean {
  return parseBrowserPartition(partition) !== null
}

export function registerBrowserSessionHook(hook: SessionHook): void {
  sessionHooks.push(hook)
  if (initializedPartitions.size === 0) {
    ensureBrowserPartition(BROWSER_DEFAULT_PARTITION)
    return
  }
  for (const partition of initializedPartitions) {
    const ses = session.fromPartition(partition)
    hook(ses, partition)
  }
}

export function stripElectronFromUserAgent(userAgent: string): string {
  return userAgent.replace(/\s*Electron\/\S+/g, '').replace(/\s{2,}/g, ' ').trim()
}

export function sanitizeBrowserUserAgent(userAgent: string, appName?: string): string {
  let next = stripElectronFromUserAgent(userAgent)
  if (appName) {
    const normalized = appName.replace(/\s+/g, '')
    for (const name of new Set([appName, normalized])) {
      if (!name) continue
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      next = next.replace(new RegExp(`\\s*${escaped}\\/\\S+`, 'g'), '')
    }
  }
  return next.replace(/\s{2,}/g, ' ').trim()
}

export function resolveUserAgentForPreset(
  rawUserAgent: string,
  preset: BrowserUserAgentPreset,
  customUserAgent?: string,
  appName?: string,
): string {
  switch (preset) {
    case 'chrome':
      return sanitizeBrowserUserAgent(rawUserAgent, appName)
    case 'safari':
      return SAFARI_USER_AGENT
    case 'mobile':
      return MOBILE_USER_AGENT
    case 'custom':
      return customUserAgent?.trim() || stripElectronFromUserAgent(rawUserAgent)
    case 'superone':
    default:
      return stripElectronFromUserAgent(rawUserAgent)
  }
}

function readEffectiveUserAgentConfig(
  partition: string,
  settings?: Pick<AppSettings, 'browserProfiles' | 'browserUserAgentPreset' | 'browserUserAgentCustom'>,
): { preset: BrowserUserAgentPreset; custom?: string } {
  let active = settings
  if (!active) {
    try {
      active = readAppSettings()
    } catch {
      return { preset: 'superone' }
    }
  }
  const profileId = parseBrowserPartition(partition)?.profileId ?? DEFAULT_BROWSER_PROFILE_ID
  const profile = active.browserProfiles?.find((entry) => entry.id === profileId)
  if (profile?.userAgentPreset) {
    return { preset: profile.userAgentPreset, custom: profile.userAgentCustom }
  }
  return { preset: active.browserUserAgentPreset ?? 'superone', custom: active.browserUserAgentCustom }
}

function applyProfileUserAgent(
  ses: Electron.Session,
  partition: string,
  settings?: Pick<AppSettings, 'browserProfiles' | 'browserUserAgentPreset' | 'browserUserAgentCustom'>,
): void {
  if (typeof ses.getUserAgent !== 'function' || typeof ses.setUserAgent !== 'function') return
  let raw = rawUserAgents.get(ses)
  if (raw === undefined) {
    raw = ses.getUserAgent()
    rawUserAgents.set(ses, raw)
  }
  const appName = typeof app?.getName === 'function' ? app.getName() : undefined
  const { preset, custom } = readEffectiveUserAgentConfig(partition, settings)
  const target = resolveUserAgentForPreset(raw, preset, custom, appName)
  if (target && target !== ses.getUserAgent()) {
    ses.setUserAgent(target)
  }
}

export function syncAllBrowserProfileUserAgents(
  settings?: Pick<AppSettings, 'browserProfiles' | 'browserUserAgentPreset' | 'browserUserAgentCustom'>,
): void {
  if (!session?.fromPartition) return
  for (const partition of initializedPartitions) {
    applyProfileUserAgent(session.fromPartition(partition), partition, settings)
  }
}

export function ensureBrowserPartition(partition: string): Electron.Session {
  if (!session?.fromPartition) return undefined as unknown as Electron.Session
  const ses = session.fromPartition(partition)
  browserSessions.add(ses)
  if (!initializedPartitions.has(partition)) {
    initializedPartitions.add(partition)
  }
  if (!hookedSessions.has(ses)) {
    hookedSessions.add(ses)
    applyProfileUserAgent(ses, partition)
    for (const hook of sessionHooks) {
      hook(ses, partition)
    }
  }
  return ses
}

export function ensureBrowserProfileSession(profileId?: string | null): Electron.Session {
  const id = profileId ? assertValidProfileId(profileId) : DEFAULT_BROWSER_PROFILE_ID
  return ensureBrowserPartition(browserPartitionForProfile(id))
}

export function isBrowserSession(ses: Electron.Session | null | undefined): boolean {
  return Boolean(ses && browserSessions.has(ses))
}

export function initAllBrowserProfileSessions(): void {
  if (!settingsSubscribed && typeof onAppSettingsSaved === 'function') {
    settingsSubscribed = true
    onAppSettingsSaved((settings) => {
      syncAllBrowserProfileUserAgents(settings)
    })
  }
  try {
    const { browserProfiles } = readAppSettings()
    for (const profile of browserProfiles) {
      try {
        ensureBrowserProfileSession(profile.id)
      } catch {
        // skip invalid persisted profile ids
      }
    }
  } catch {
    ensureBrowserProfileSession(DEFAULT_BROWSER_PROFILE_ID)
  }
}

/**
 * Every partition of a profile: its own, and one per remote node whose
 * `localhost` its tabs have targeted (`browserPartitionForProfile`). The node
 * partitions are found on disk, so data from an earlier run is included.
 */
async function profilePartitions(id: string): Promise<string[]> {
  const partitions = new Set([browserPartitionForProfile(id)])
  const onDisk = await readdir(join(app.getPath('userData'), 'Partitions')).catch(() => [] as string[])
  for (const partition of [...initializedPartitions, ...onDisk.map((name) => `persist:${name}`)]) {
    if (parseBrowserPartition(partition)?.profileId === id) partitions.add(partition)
  }
  return [...partitions]
}

export async function clearBrowserProfileData(profileId: string, removeDirectory = false): Promise<void> {
  const id = assertValidProfileId(profileId)
  for (const partition of await profilePartitions(id)) {
    if (session?.fromPartition) {
      const ses = session.fromPartition(partition)
      await ses.clearStorageData()
      await ses.clearCache()
      await ses.clearCodeCaches({})
      await ses.clearAuthCache()
    }
    if (removeDirectory && id !== DEFAULT_BROWSER_PROFILE_ID) {
      initializedPartitions.delete(partition)
      const dir = join(app.getPath('userData'), 'Partitions', partition.slice('persist:'.length))
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
}
