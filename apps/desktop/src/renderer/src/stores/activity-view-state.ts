import { create } from 'zustand'
import type { SerializedDockview } from 'dockview-core'
import { applyDockSnapshot, closeGhostMiniAppPanels, closeGhostRoomHomePanels, closeGhostPluginPanels, closeGhostSideChatPanel, getDockSnapshot, isDockReady, materializeOwnedBrowserTabs, materializeOwnedTerminalTabs, setCurrentSessionIdGetter, setOnDockReady } from '@/components/activity/activity-panel-api'
import { clearDockChanges, drainDockChanges } from '@/components/activity/dock-ownership'
import { getAppSlotRegistry } from '@/lib/ui-slots'
import { useActivityPanelStore } from './activity-panel'
import { useMiniAppStore } from './miniapp'
import { useSideChatStore } from './side-chat'

export interface SessionViewState {
  layout: SerializedDockview | null
  showPanel: boolean
}

interface ActivityViewStateStore {
  perSession: Record<string, SessionViewState>
  pendingRestore: string | null
  _currentSessionId: string | null
  park: (sessionId: string) => void
  restore: (sessionId: string) => void
  seedFromCurrent: (sessionId: string) => void
  /** Open or close the panel in a parked session's layout, for when it is next shown. */
  setParkedShowPanel: (sessionId: string, show: boolean) => void
  clearForSession: (sessionId: string) => void
  flushPending: () => void
  _resetForTest: () => void
}

function applyState(state: SessionViewState | undefined) {
  applyDockSnapshot(state?.layout ?? null)
  useActivityPanelStore.getState().setShowPanel(state?.showPanel ?? false)
  closeGhostMiniAppPanels((instanceKey) => instanceKey in useMiniAppStore.getState().openApps)
  closeGhostPluginPanels((panelKey) => getAppSlotRegistry().hasKeyed('activity.panel', panelKey))
  // Only one side chat exists at a time, so a restored tab for any other session
  // is a leftover from before it was replaced.
  closeGhostSideChatPanel((sessionId) => sessionId === useSideChatStore.getState().current?.sessionId)
}

/** Bring a session's layout on screen, then add the agent tabs and layout changes it acquired while parked. */
function showSession(sessionId: string, state: SessionViewState | undefined) {
  applyState(state ? { layout: state.layout ? structuredClone(state.layout) : null, showPanel: state.showPanel } : undefined)
  closeGhostRoomHomePanels(sessionId)
  materializeOwnedBrowserTabs(sessionId)
  materializeOwnedTerminalTabs(sessionId)
  drainDockChanges(sessionId)
}

export const useActivityViewStateStore = create<ActivityViewStateStore>((set, get) => ({
  perSession: {},
  pendingRestore: null,
  _currentSessionId: null,

  park: (sessionId) => {
    if (!isDockReady()) return
    const layout = getDockSnapshot()
    const showPanel = useActivityPanelStore.getState().showPanel
    set((s) => ({
      perSession: {
        ...s.perSession,
        [sessionId]: { layout: layout ? structuredClone(layout) : null, showPanel },
      },
    }))
  },

  restore: (sessionId) => {
    if (!isDockReady()) {
      set({ pendingRestore: sessionId, _currentSessionId: sessionId })
      return
    }
    set({ pendingRestore: null, _currentSessionId: sessionId })
    showSession(sessionId, get().perSession[sessionId])
  },

  seedFromCurrent: (sessionId) => {
    if (!isDockReady()) return
    const layout = getDockSnapshot()
    const showPanel = useActivityPanelStore.getState().showPanel
    set((s) => ({
      perSession: {
        ...s.perSession,
        [sessionId]: { layout: layout ? structuredClone(layout) : null, showPanel },
      },
    }))
  },

  setParkedShowPanel: (sessionId, show) => {
    set((s) => ({
      perSession: {
        ...s.perSession,
        [sessionId]: { layout: s.perSession[sessionId]?.layout ?? null, showPanel: show },
      },
    }))
  },

  clearForSession: (sessionId) => {
    clearDockChanges(sessionId)
    set((s) => {
      if (!(sessionId in s.perSession)) return s
      const { [sessionId]: _removed, ...rest } = s.perSession
      const next: Partial<ActivityViewStateStore> = { perSession: rest }
      if (s.pendingRestore === sessionId) next.pendingRestore = null
      return next
    })
  },

  flushPending: () => {
    const state = get()
    if (!state.pendingRestore) return
    const sid = state.pendingRestore
    set({ pendingRestore: null })
    showSession(sid, state.perSession[sid])
  },

  _resetForTest: () => set({ perSession: {}, pendingRestore: null, _currentSessionId: null }),
}))

setOnDockReady(() => {
  useActivityViewStateStore.getState().flushPending()
})

setCurrentSessionIdGetter(() => useActivityViewStateStore.getState()._currentSessionId)

export function isInstanceReferencedInSavedSessions(instanceKey: string): boolean {
  const panelId = `miniapp-${instanceKey}`
  const state = useActivityViewStateStore.getState()
  const current = state._currentSessionId
  for (const [sid, view] of Object.entries(state.perSession)) {
    if (sid === current) continue
    const panels = view.layout?.panels
    if (panels && panelId in panels) return true
  }
  return false
}
