import { create } from 'zustand'
import { useAppStore } from './app'
import { useActivityPanelStore } from './activity-panel'
import { useChatStore } from './chat'
import { closeMiniAppTab, openMiniAppTab } from '@/lib/activity/activity-panel-api'
import { LAYOUT, maxPanelWidth } from '@/lib/layout-constants'
import { roundedBounds } from '@/hooks/useSlotBounds'
import { encodeMiniAppOrigin, miniAppPartition, NO_PROJECT_KEY } from '@superone/shared/miniapp-url'
import type { MiniAppEntry, MiniAppHostInfo, MiniAppInstallResult, MiniAppPreviewResult } from '@superone/shared/miniapp-types'
import { withoutKey } from '@/lib/record'

function activeSessionId(projectDir: string): string {
  const chat = useChatStore.getState()
  let proj = chat.projectSessions[projectDir]
  if (!proj?._activeSessionId && projectDir) {
    chat.ensureSession(projectDir)
    proj = useChatStore.getState().projectSessions[projectDir]
  }
  return proj?._activeSessionId ?? ''
}

function makeClientId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `client-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function miniAppStoreKey(environmentId: string, projectId: string | null, appId: string): string {
  return `${environmentId}:${projectId ?? NO_PROJECT_KEY}:${appId}`
}

export function makeInstanceKey(appId: string, projectId: string | null, environmentId?: string): string {
  if (environmentId) return miniAppStoreKey(environmentId, projectId, appId)
  return `${appId}:${projectId ?? NO_PROJECT_KEY}`
}

function applyPreferWidth(preferWidth: number): void {
  if (typeof window === 'undefined') return
  const appState = useAppStore.getState()
  const sidebarReserved = appState.showSidebar ? appState.sidebarWidth : 0
  const maxAp = maxPanelWidth(window.innerWidth, sidebarReserved)
  if (maxAp < LAYOUT.MIN_AP) return
  const clamped = Math.max(LAYOUT.MIN_AP, Math.min(preferWidth, maxAp))
  useActivityPanelStore.getState().setPanelWidth(clamped)
}

export interface OpenAppEntry {
  instanceKey: string
  entry: MiniAppEntry
  projectDir: string
  projectId: string | null
  environmentId?: string
  originHost?: string
  partition?: string
  clientId?: string
  holderSessions: Set<string>
}

export interface MiniAppDevControls {
  reload: () => void
  openDevTools: () => void
}

export interface MiniAppSlot {
  left: number
  top: number
  width: number
  height: number
  mode: 'panel'
}

export interface MiniAppPanelOptions {
  reveal?: boolean
  sessionId?: string
  environmentId?: string
}

function extractOriginHosts(apps: ReadonlyArray<MiniAppEntry & { originHost?: string }>): Record<string, string> {
  const hosts: Record<string, string> = {}
  for (const app of apps) {
    if (app.originHost) hosts[app.id] = app.originHost
  }
  return hosts
}

interface MiniAppStoreState {
  apps: MiniAppEntry[]
  originHosts: Record<string, string>
  loaded: boolean
  _lastProjectDir: string | undefined
  _lastEnvironmentId: string | undefined
  _iconRev: number
  pendingInstall: MiniAppPreviewResult | null

  openApps: Record<string, OpenAppEntry>
  slots: Record<string, MiniAppSlot>

  hosts: MiniAppHostInfo[]
  connectionStates: Record<string, 'connected' | 'reconnecting' | 'stopped'>

  devControls: Record<string, MiniAppDevControls>
  registerDevControls: (instanceKey: string, controls: MiniAppDevControls) => void
  unregisterDevControls: (instanceKey: string) => void

  setConnectionState: (environmentId: string, state: 'connected' | 'reconnecting' | 'stopped') => void
  fetchApps: (projectDir?: string, environmentId?: string) => Promise<void>
  refreshApps: (projectDir?: string, environmentId?: string) => Promise<void>
  previewInstall: (s1appPath: string, environmentId?: string) => Promise<MiniAppPreviewResult>
  confirmInstall: (projectDir?: string, preapprovedTools?: string[]) => Promise<MiniAppInstallResult>
  cancelInstall: () => Promise<void>
  uninstallApp: (appId: string, installDir?: string) => Promise<void>

  openAppInPanel: (entry: MiniAppEntry, projectDir: string, opts?: MiniAppPanelOptions) => Promise<void>
  closeApp: (instanceKey: string) => Promise<void>

  updateSlot: (instanceKey: string, mode: 'panel', rect: DOMRectReadOnly) => void
  unregisterSlot: (instanceKey: string, mode: 'panel') => void
}

export const useMiniAppStore = create<MiniAppStoreState>((set, get) => {
  if (typeof window !== 'undefined' && window.miniapp?.onDevAppReady) {
    window.miniapp.onDevAppReady(async (projectDir, appId) => {
      const dir = get()._lastProjectDir ?? projectDir
      await get().refreshApps(dir)
      const entry = get().apps.find((a) => a.id === appId)
      if (!entry) return
      await get().openAppInPanel(entry, projectDir)
    })
  }

  if (typeof window !== 'undefined' && window.miniapp?.onHostState) {
    window.miniapp.onHostState((hosts) => set({ hosts }))
    window.miniapp.hostList().then((hosts) => set({ hosts })).catch(() => {})
  }

  return {
    apps: [],
    originHosts: {},
    loaded: false,
    _lastProjectDir: undefined,
    _lastEnvironmentId: undefined,
    _iconRev: 0,
    pendingInstall: null,

    openApps: {},
    slots: {},

    hosts: [],
    connectionStates: {},

    devControls: {},
    registerDevControls: (instanceKey, controls) =>
      set((s) => ({ devControls: { ...s.devControls, [instanceKey]: controls } })),
    unregisterDevControls: (instanceKey) =>
      set((s) => {
        if (!(instanceKey in s.devControls)) return s
        const next = { ...s.devControls }
        delete next[instanceKey]
        return { devControls: next }
      }),

    setConnectionState: (environmentId, state) =>
      set((s) => ({ connectionStates: { ...s.connectionStates, [environmentId]: state } })),

    fetchApps: async (projectDir?: string, environmentId?: string) => {
      const state = get()
      if (state.loaded && state._lastProjectDir === projectDir && state._lastEnvironmentId === environmentId) return
      const apps = environmentId && window.miniapp.envList
        ? await window.miniapp.envList(environmentId, useAppStore.getState().currentProjectId)
        : await window.miniapp.list(projectDir)
      set({ apps, originHosts: extractOriginHosts(apps), loaded: true, _lastProjectDir: projectDir, _lastEnvironmentId: environmentId })
    },
    refreshApps: async (projectDir?: string, environmentId?: string) => {
      const envId = environmentId ?? get()._lastEnvironmentId
      const apps = envId && window.miniapp.envList
        ? await window.miniapp.envList(envId, useAppStore.getState().currentProjectId)
        : await window.miniapp.list(projectDir)
      set({ apps, originHosts: extractOriginHosts(apps), loaded: true, _lastProjectDir: projectDir, _lastEnvironmentId: envId, _iconRev: get()._iconRev + 1 })
    },
    previewInstall: async (s1appPath: string, environmentId?: string) => {
      const preview = environmentId && window.miniapp.envUploadPreview
        ? await window.miniapp.envUploadPreview({ environmentId, s1appPath })
        : await window.miniapp.preview(s1appPath)
      set({ pendingInstall: preview })
      return preview
    },
    confirmInstall: async (projectDir?: string, preapprovedTools?: string[]) => {
      const pending = get().pendingInstall
      if (!pending) throw new Error('No pending install')
      set({ pendingInstall: null })
      const result = await window.miniapp.confirmInstall(pending.tempDir, projectDir, preapprovedTools)
      await get().refreshApps(get()._lastProjectDir)
      return result
    },
    cancelInstall: async () => {
      const pending = get().pendingInstall
      if (!pending) return
      set({ pendingInstall: null })
      await window.miniapp.cancelInstall(pending.tempDir)
    },
    uninstallApp: async (appId: string, installDir?: string) => {
      const openInstances = Object.entries(get().openApps)
        .filter(([, v]) => v.entry.id === appId)
      if (openInstances.length > 0) {
        for (const [, v] of openInstances) {
          for (const sid of v.holderSessions) {
            if (v.environmentId && window.miniapp.envClose && v.clientId) {
              await window.miniapp.envClose({
                environmentId: v.environmentId,
                projectId: v.projectId,
                appId,
                clientId: v.clientId,
                sessionId: sid,
              })
            } else {
              await window.miniapp.close(appId, v.projectDir, sid)
            }
          }
        }
        for (const [key] of openInstances) closeMiniAppTab(key)
        set((s) => {
          const nextOpenApps = { ...s.openApps }
          const nextSlots = { ...s.slots }
          for (const [key] of openInstances) {
            delete nextOpenApps[key]
            delete nextSlots[key]
          }
          return { openApps: nextOpenApps, slots: nextSlots }
        })
      }
      await window.miniapp.uninstall(appId, installDir)
      await get().refreshApps(get()._lastProjectDir)
    },
    openAppInPanel: async (entry: MiniAppEntry, projectDir: string, opts?: MiniAppPanelOptions) => {
      const projectId = useAppStore.getState().currentProjectId
      const environmentId = opts?.environmentId
      const instanceKey = makeInstanceKey(entry.id, projectId, environmentId)
      const sid = opts?.sessionId ?? activeSessionId(projectDir)
      const existing = get().openApps[instanceKey]
      const clientId = existing?.clientId ?? makeClientId()
      let originHost = existing?.originHost
      let partition = existing?.partition
      if (window.miniapp.envOpen) {
        const opened = await window.miniapp.envOpen({
          environmentId,
          projectId,
          appId: entry.id,
          clientId,
          sessionId: sid || undefined,
        })
        originHost = opened.originHost
        partition = opened.partition
      } else {
        await window.miniapp.open(entry.id, projectDir, sid)
        if (environmentId) {
          originHost = encodeMiniAppOrigin(environmentId, projectId, entry.id)
          partition = miniAppPartition(environmentId, entry.id)
        }
      }
      if (existing) {
        if (!existing.holderSessions.has(sid)) {
          set((s) => ({
            openApps: {
              ...s.openApps,
              [instanceKey]: {
                ...existing,
                originHost,
                partition,
                clientId,
                holderSessions: new Set([...existing.holderSessions, sid]),
              },
            },
          }))
        }
        openMiniAppTab(instanceKey, entry.id, entry.manifest.name, opts)
        return
      }
      set((s) => ({
        openApps: {
          ...s.openApps,
          [instanceKey]: {
            instanceKey,
            entry,
            projectDir,
            projectId,
            ...(environmentId ? { environmentId } : {}),
            ...(originHost ? { originHost } : {}),
            ...(partition ? { partition } : {}),
            clientId,
            holderSessions: new Set([sid]),
          },
        },
      }))
      if (entry.manifest.preferWidth) applyPreferWidth(entry.manifest.preferWidth)
      openMiniAppTab(instanceKey, entry.id, entry.manifest.name, opts)
    },

    closeApp: async (instanceKey: string) => {
      const open = get().openApps[instanceKey]
      if (!open) return
      const appId = open.entry.id
      const projectDir = open.projectDir
      const sid = activeSessionId(projectDir)
      closeMiniAppTab(instanceKey)
      if (window.miniapp.envClose && open.clientId) {
        await window.miniapp.envClose({
          environmentId: open.environmentId,
          projectId: open.projectId,
          appId,
          clientId: open.clientId,
          sessionId: sid || undefined,
        })
      } else {
        await window.miniapp.close(appId, projectDir, sid)
      }
      const remainingHolders = new Set(open.holderSessions)
      remainingHolders.delete(sid)
      if (remainingHolders.size > 0) {
        set((s) => ({
          openApps: { ...s.openApps, [instanceKey]: { ...open, holderSessions: remainingHolders } },
          slots: withoutKey(s.slots, instanceKey),
        }))
        return
      }
      set((s) => ({
        openApps: withoutKey(s.openApps, instanceKey),
        slots: withoutKey(s.slots, instanceKey),
      }))
    },

    updateSlot: (instanceKey: string, mode: 'panel', rect: DOMRectReadOnly) => {
      const prev = get().slots[instanceKey]
      const { left, top, width, height } = roundedBounds(rect)
      if (prev && prev.mode === mode && prev.left === left && prev.top === top && prev.width === width && prev.height === height) return
      set((s) => ({
        slots: { ...s.slots, [instanceKey]: { mode, left, top, width, height } },
      }))
    },

    unregisterSlot: (instanceKey: string, mode: 'panel') => {
      const prev = get().slots[instanceKey]
      if (!prev || prev.mode !== mode) return
      set((s) => ({ slots: withoutKey(s.slots, instanceKey) }))
    },
  }
})
