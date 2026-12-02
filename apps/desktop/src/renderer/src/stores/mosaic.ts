import { create } from 'zustand'
import { useChatStore } from '@/stores/chat'
import {
  addLeaf,
  removeLeafRebalanced,
  replaceLeaf,
  setRatioAtPath,
  collectLeaves,
  leafCount,
  findLeaf,
  makeLeaf,
  type DropEdge,
  type DropPlan,
  type MosaicNode,
  type MosaicPath,
} from '@/lib/mosaic/mosaic-tree'

export const mosaicTileId = (projectPath: string, sessionId: string): string => `${projectPath} ${sessionId}`

export const SESSION_DRAG_MIME = 'application/x-superone-session'

interface DropTarget {
  tileId?: string
  edge: DropEdge
}

function currentActiveSeed(): { projectPath: string; sessionId: string } | null {
  const chat = useChatStore.getState()
  const projectPath = chat.activeProject
  if (!projectPath) return null
  const sessionId = chat.projectSessions[projectPath]?._activeSessionId
  if (!sessionId) return null
  return { projectPath, sessionId }
}

interface MosaicState {
  mode: 'single' | 'mosaic'
  root: MosaicNode | null
  focusedTileId: string | null
  lastLayout: { root: MosaicNode; focusedTileId: string | null } | null
  draggingSession: boolean
  draggedSession: { projectPath: string; sessionId: string } | null
  dropHint: DropPlan | null
  /** Commit a validated complete tree once; hidden saved tiles own no mount protection. */
  applyLayout: (root: MosaicNode, focusedTileId: string, maximized?: boolean, options?: {
    canApply?: () => boolean
    prepare?: () => MosaicNode
  }) => Promise<boolean>
  /** `focus: false` keeps focus on the tile that had it — an agent adding a pane must not move the user. */
  addTile: (projectPath: string, sessionId: string, target?: DropTarget, options?: { focus?: boolean }) => void
  removeTile: (id: string) => void
  setFocus: (id: string) => void
  setRatio: (path: MosaicPath, ratio: number) => void
  setDragging: (dragging: boolean, session?: { projectPath: string; sessionId: string } | null) => void
  setDropHint: (hint: DropPlan | null) => void
  exitToSingle: () => void
  restoreLayout: () => void
  focusOrReplaceFocused: (projectPath: string, sessionId: string, options?: { navigate?: boolean }) => boolean
  replaceTileSession: (projectPath: string, previousSessionId: string, sessionId: string) => boolean
}

/**
 * A drop changes nothing when the session is already a tile, or — in single mode
 * — there is no *distinct* active session to split it against. A lone tile would
 * masquerade as single mode while dropping the per-session header menu, so we
 * refuse to create one (both here and as a drop-hint suppressor in the zone).
 */
export function dropWouldNoOp(projectPath: string, sessionId: string): boolean {
  const st = useMosaicStore.getState()
  if (st.root && findLeaf(st.root, mosaicTileId(projectPath, sessionId))) return true
  if (st.mode !== 'mosaic' || !st.root) {
    const active = currentActiveSeed()
    return !active || (active.projectPath === projectPath && active.sessionId === sessionId)
  }
  return false
}

export const useMosaicStore = create<MosaicState>((set, get) => ({
  mode: 'single',
  root: null,
  focusedTileId: null,
  lastLayout: null,
  draggingSession: false,
  draggedSession: null,
  dropHint: null,

  applyLayout: async (root, focusedTileId, maximized = false, options) => {
    const previous = get()
    const focused = findLeaf(root, focusedTileId) ?? collectLeaves(root)[0]!
    const chat = useChatStore.getState()
    const source = currentActiveSeed()
    const switchNeeded = source?.projectPath !== focused.projectPath || source.sessionId !== focused.sessionId
    const stillCurrent = () => {
      const fresh = get()
      return fresh.root === previous.root && fresh.mode === previous.mode && fresh.focusedTileId === previous.focusedTileId
        && fresh.lastLayout === previous.lastLayout && options?.canApply?.() !== false
    }
    try {
      if (switchNeeded) await chat.switchToSession(focused.projectPath, focused.sessionId)
      if (!stillCurrent()) return false
      const active = currentActiveSeed()
      if (active?.projectPath !== focused.projectPath || active.sessionId !== focused.sessionId) return false
      // Navigation can await host I/O. Reflow/validate using the dimensions at
      // the actual commit, before publishing or mounting any part of the tree.
      root = options?.prepare?.() ?? root
    } catch (error) {
      const active = currentActiveSeed()
      if (switchNeeded && source && stillCurrent() && active?.projectPath === focused.projectPath && active.sessionId === focused.sessionId) {
        await chat.switchToSession(source.projectPath, source.sessionId)
      }
      throw error
    }
    const leaves = collectLeaves(root)
    const mosaic = leaves.length > 1
    const visible = mosaic && !maximized
    if (visible) for (const leaf of leaves) {
      if (!chat.mountedSessions?.[leaf.projectPath]?.includes(leaf.sessionId)) void chat.mountSession(leaf.projectPath, leaf.sessionId)
    }
    set({ mode: visible ? 'mosaic' : 'single', root: visible ? root : null,
      focusedTileId: visible ? focused.id : null,
      lastLayout: mosaic && maximized ? { root, focusedTileId: focused.id } : null })
    for (const leaf of collectLeaves(previous.root)) {
      if (!visible || !findLeaf(root, leaf.id)) chat.unmountSession(leaf.projectPath, leaf.sessionId)
    }
    return true
  },

  addTile: (projectPath, sessionId, target, options) => {
    const focus = options?.focus !== false
    const id = mosaicTileId(projectPath, sessionId)
    const st = get()
    const chat = useChatStore.getState()
    // Re-dropping a session that is already a tile is a pure no-op.
    if (st.root && findLeaf(st.root, id)) return

    if (st.mode !== 'mosaic' || !st.root) {
      const active = currentActiveSeed()
      // No distinct active session to split against — open it in single mode
      // rather than spawning a lone-tile mosaic.
      if (!active || (active.projectPath === projectPath && active.sessionId === sessionId)) {
        void chat.switchToSession(projectPath, sessionId)
        return
      }
      const activeId = mosaicTileId(active.projectPath, active.sessionId)
      void chat.mountSession(projectPath, sessionId)
      void chat.mountSession(active.projectPath, active.sessionId)
      const activeLeaf = makeLeaf(activeId, active.projectPath, active.sessionId)
      set({ mode: 'mosaic', root: addLeaf(activeLeaf, activeId, target?.edge ?? 'right', makeLeaf(id, projectPath, sessionId)), focusedTileId: focus ? id : activeId, lastLayout: null })
    } else {
      void chat.mountSession(projectPath, sessionId)
      const targetId = target?.tileId ?? st.focusedTileId ?? collectLeaves(st.root)[0]?.id
      const root = targetId ? addLeaf(st.root, targetId, target?.edge ?? 'right', makeLeaf(id, projectPath, sessionId)) : st.root
      set({ root, focusedTileId: focus ? id : st.focusedTileId })
    }
    if (focus) void chat.switchToSession(projectPath, sessionId)
  },

  setFocus: (id) => {
    const st = get()
    const leaf = st.root && findLeaf(st.root, id)
    if (!leaf) return
    set({ focusedTileId: id })
    void useChatStore.getState().switchToSession(leaf.projectPath, leaf.sessionId)
  },

  removeTile: (id) => {
    const st = get()
    if (!st.root) return
    const leaf = findLeaf(st.root, id)
    if (!leaf) return
    const chat = useChatStore.getState()
    chat.unmountSession(leaf.projectPath, leaf.sessionId)
    const next = removeLeafRebalanced(st.root, id)
    if (!next || leafCount(next) <= 1) {
      const last = next ? collectLeaves(next)[0] : null
      set({ mode: 'single', root: null, focusedTileId: null, lastLayout: null })
      if (last) {
        chat.unmountSession(last.projectPath, last.sessionId)
        void chat.switchToSession(last.projectPath, last.sessionId)
      }
      return
    }
    let focusedTileId = st.focusedTileId
    if (focusedTileId === id) {
      const ft = collectLeaves(next)[0]
      focusedTileId = ft?.id ?? null
      if (ft) void chat.switchToSession(ft.projectPath, ft.sessionId)
    }
    set({ root: next, focusedTileId })
  },

  setRatio: (path, ratio) => {
    const st = get()
    if (!st.root) return
    set({ root: setRatioAtPath(st.root, path, ratio) })
  },

  setDragging: (dragging, session) => set({
    draggingSession: dragging,
    draggedSession: dragging ? (session ?? null) : null,
    dropHint: dragging ? get().dropHint : null,
  }),

  setDropHint: (hint) => set({ dropHint: hint }),

  exitToSingle: () => {
    const st = get()
    if (st.mode !== 'mosaic' || !st.root) return
    const chat = useChatStore.getState()
    const leaves = collectLeaves(st.root)
    for (const t of leaves) chat.unmountSession(t.projectPath, t.sessionId)
    const focused = st.focusedTileId ? findLeaf(st.root, st.focusedTileId) : null
    set({ mode: 'single', root: null, focusedTileId: null, lastLayout: { root: st.root, focusedTileId: st.focusedTileId } })
    if (focused) void chat.switchToSession(focused.projectPath, focused.sessionId)
  },

  restoreLayout: () => {
    const st = get()
    if (st.mode === 'mosaic' || !st.lastLayout) return
    const chat = useChatStore.getState()
    const { focusedTileId } = st.lastLayout
    // The single view occupied the slot of the tile focused on exit. Whatever
    // session the user navigated to there owns that slot on the way back: if it
    // is already in the layout we just focus it, otherwise it replaces the slot.
    let root = st.lastLayout.root
    let targetId = focusedTileId
    const active = currentActiveSeed()
    if (active) {
      const activeId = mosaicTileId(active.projectPath, active.sessionId)
      if (findLeaf(root, activeId)) {
        targetId = activeId
      } else {
        const slotId = (focusedTileId && findLeaf(root, focusedTileId)?.id) || collectLeaves(root)[0]?.id
        if (slotId) {
          root = replaceLeaf(root, slotId, makeLeaf(activeId, active.projectPath, active.sessionId))
          targetId = activeId
        }
      }
    }
    const leaves = collectLeaves(root)
    for (const t of leaves) void chat.mountSession(t.projectPath, t.sessionId)
    const target = (targetId && findLeaf(root, targetId)) || leaves[0]
    set({ mode: 'mosaic', root, focusedTileId: target?.id ?? null, lastLayout: null })
    if (target) void chat.switchToSession(target.projectPath, target.sessionId)
  },

  focusOrReplaceFocused: (projectPath, sessionId, options) => {
    const st = get()
    if (st.mode !== 'mosaic' || !st.root) return false
    const targetId = mosaicTileId(projectPath, sessionId)
    // Target already lives in the mosaic — just move focus there.
    if (findLeaf(st.root, targetId)) {
      if (options?.navigate === false) set({ focusedTileId: targetId })
      else get().setFocus(targetId)
      return true
    }
    // Otherwise swap the focused tile's session for the target, keeping the
    // split-tree shape (ratios, siblings) intact.
    const focusId = (st.focusedTileId && findLeaf(st.root, st.focusedTileId)?.id) || collectLeaves(st.root)[0]?.id
    if (!focusId) return false
    const chat = useChatStore.getState()
    const previous = findLeaf(st.root, focusId)
    if (options?.navigate !== false) void chat.mountSession(projectPath, sessionId)
    set({ root: replaceLeaf(st.root, focusId, makeLeaf(targetId, projectPath, sessionId)), focusedTileId: targetId })
    if (previous) chat.unmountSession(previous.projectPath, previous.sessionId)
    if (options?.navigate !== false) void chat.switchToSession(projectPath, sessionId)
    return true
  },

  replaceTileSession: (projectPath, previousSessionId, sessionId) => {
    const st = get()
    if (!st.root || previousSessionId === sessionId) return false
    const previousTileId = mosaicTileId(projectPath, previousSessionId)
    const nextTileId = mosaicTileId(projectPath, sessionId)
    if (!findLeaf(st.root, previousTileId) || findLeaf(st.root, nextTileId)) return false
    const chat = useChatStore.getState()
    void chat.mountSession(projectPath, sessionId)
    chat.unmountSession(projectPath, previousSessionId)
    set({
      root: replaceLeaf(st.root, previousTileId, makeLeaf(nextTileId, projectPath, sessionId)),
      focusedTileId: st.focusedTileId === previousTileId ? nextTileId : st.focusedTileId,
    })
    return true
  },
}))
