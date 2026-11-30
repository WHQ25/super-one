import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { LAYOUT } from '@/lib/layout-constants'

export type ActivityPanelSide = 'left' | 'right'
export type ActivityPanelSideMode = 'session' | 'bot'

/** Viewport-space bounds, in the same frame as the host-layer slot rects. */
export interface ActivityPanelBounds {
  left: number
  top: number
  width: number
  height: number
}

interface ActivityPanelState {
  showPanel: boolean
  side: ActivityPanelSide
  sideMode: ActivityPanelSideMode
  sessionSide: ActivityPanelSide
  botSide: ActivityPanelSide
  panelWidth: number
  hasPanels: boolean
  userResized: boolean
  maximized: boolean
  maximizedGroupId: string | null
  /**
   * The person floated the chat over the panel without maximizing a tab: the panel
   * fills the window with all its groups, the chat floats as it does when maximized.
   */
  chatFloating: boolean
  floatDropPreview: { active: boolean } | null
  /**
   * Where the panel is on screen. Published because the browser and mini-app
   * webviews live in host layers OUTSIDE the panel's clipping box, so each one
   * has to work out for itself whether it sits on the card's rounded corner.
   */
  bounds: ActivityPanelBounds | null
  /**
   * The panel was opened to show a particular tab (a file chip, a launcher),
   * not by the bare toggle. Reveal-time handoffs — the browser PiP returning to
   * its tab — must yield then: the opener has already chosen what to show.
   */
  revealedForTab: boolean
  lockedChatWidth: number | null

  setShowPanel: (show: boolean, opts?: { forTab?: boolean }) => void
  setSide: (side: ActivityPanelSide) => void
  setSideMode: (mode: ActivityPanelSideMode) => void
  setPanelWidth: (w: number) => void
  setPanelWidthByUser: (w: number) => void
  resetUserResized: () => void
  toggleSide: () => void
  setHasPanels: (has: boolean) => void
  setMaximizedGroup: (groupId: string | null) => void
  setChatFloating: (floating: boolean) => void
  setFloatDropPreview: (preview: { active: boolean } | null) => void
  setBounds: (bounds: ActivityPanelBounds | null) => void
  setLockedChatWidth: (width: number | null) => void
}

export const useActivityPanelStore = create<ActivityPanelState>()(
  persist(
    (set) => ({
      showPanel: false,
      side: 'left',
      sideMode: 'session',
      sessionSide: 'left',
      botSide: 'left',
      panelWidth: 560,
      hasPanels: false,
      userResized: false,
      maximized: false,
      maximizedGroupId: null,
      chatFloating: false,
      floatDropPreview: null,
      bounds: null,
      revealedForTab: false,
      lockedChatWidth: null,

      setShowPanel: (show, opts) => set((state) => ({
        showPanel: show,
        revealedForTab: show && opts?.forTab === true,
        maximized: show ? state.maximized : false,
        maximizedGroupId: show ? state.maximizedGroupId : null,
        chatFloating: show ? state.chatFloating : false,
        floatDropPreview: show ? state.floatDropPreview : null,
        lockedChatWidth: show ? state.lockedChatWidth : null,
      })),
      setSide: (side) => set((state) => ({
        side,
        ...(state.sideMode === 'bot' ? { botSide: side } : { sessionSide: side }),
      })),
      setSideMode: (sideMode) => set((state) => {
        if (state.sideMode === sideMode) return state
        return {
          sideMode,
          side: sideMode === 'bot' ? state.botSide : state.sessionSide,
        }
      }),
      setPanelWidth: (w) => set({ panelWidth: w }),
      setPanelWidthByUser: (w) => set({ panelWidth: w, userResized: true }),
      resetUserResized: () => set({ userResized: false }),
      toggleSide: () => set((state) => {
        const side = state.side === 'left' ? 'right' : 'left'
        return {
          side,
          ...(state.sideMode === 'bot' ? { botSide: side } : { sessionSide: side }),
        }
      }),
      setHasPanels: (has) => set((state) => ({
        hasPanels: has,
        maximized: has ? state.maximized : false,
        maximizedGroupId: has ? state.maximizedGroupId : null,
      })),
      setMaximizedGroup: (groupId) => set((state) => ({
        maximized: groupId !== null && state.showPanel,
        maximizedGroupId: state.showPanel ? groupId : null,
        lockedChatWidth: groupId !== null && state.showPanel ? null : state.lockedChatWidth,
      })),
      setChatFloating: (floating) => set((state) => ({
        chatFloating: floating && state.showPanel,
        floatDropPreview: null,
        lockedChatWidth: floating && state.showPanel ? null : state.lockedChatWidth,
      })),
      setFloatDropPreview: (preview) => set((state) => {
        const prev = state.floatDropPreview
        if (prev === preview) return state
        if (prev && preview && prev.active === preview.active) return state
        return { floatDropPreview: preview }
      }),
      setBounds: (bounds) => set((state) => {
        const prev = state.bounds
        if (prev === bounds) return state
        if (prev && bounds && prev.left === bounds.left && prev.top === bounds.top
          && prev.width === bounds.width && prev.height === bounds.height) return state
        return { bounds }
      }),
      setLockedChatWidth: (width) => set((state) => (
        state.lockedChatWidth === width ? state : { lockedChatWidth: width }
      )),
    }),
    {
      name: 'activity-panel',
      partialize: ({ side, sessionSide, botSide, panelWidth }) => ({ side, sessionSide, botSide, panelWidth }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<ActivityPanelState>
        const sessionSide = saved.sessionSide ?? saved.side ?? current.sessionSide
        const botSide = saved.botSide ?? saved.side ?? current.botSide
        return {
          ...current,
          ...saved,
          sessionSide,
          botSide,
          side: current.sideMode === 'bot' ? botSide : sessionSide,
          panelWidth: Math.max(LAYOUT.MIN_AP, saved.panelWidth ?? current.panelWidth),
        }
      },
    },
  ),
)

/**
 * The panel takes the whole window and the chat floats over it: a maximized tab, or
 * the person floating the chat. Layout follows this; tab-level behaviour (drag and
 * drop, the tab's maximize button) follows `maximized` alone.
 */
export const selectPanelFillsWindow = (s: Pick<ActivityPanelState, 'maximized' | 'chatFloating'>): boolean =>
  s.maximized || s.chatFloating
