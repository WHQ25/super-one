import { create } from 'zustand'
import type { Terminal as XTerm } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import type { SearchAddon } from '@xterm/addon-search'
import type { WebglAddon } from '@xterm/addon-webgl'
import type { TerminalAgentControl, TerminalListItem } from '@superone/shared/agent-types'

export const NO_SESSION_KEY = '__no_session__'

export interface TermInstance {
  xterm: XTerm
  fit: FitAddon
  search: SearchAddon
  webgl?: WebglAddon
  lastSeq: number
  writable: boolean
  chunks: Map<string, { total: number; parts: Map<number, string>; lastSeq?: number }>
}

/** Tear an instance down. Lives beside the type so registries can dispose without loading xterm. */
export function disposeTermInstance(inst: TermInstance): void {
  try {
    inst.webgl?.dispose()
  } catch {
    /* webgl renderer already torn down (context lost) */
  }
  inst.webgl = undefined
  inst.xterm.dispose()
}

interface ProjectTerm {
  tabs: TerminalListItem[]
  activeId: string | null
}

interface TerminalStore {
  openBySession: Record<string, boolean>
  byProject: Record<string, ProjectTerm>
  instances: Map<string, TermInstance>
  setOpen: (sessionId: string | null, open: boolean) => void
  toggleOpen: (sessionId: string | null) => void
  upsertTab: (projectPath: string, item: TerminalListItem, activate?: boolean) => void
  removeTab: (projectPath: string, terminalId: string) => void
  setActive: (projectPath: string, terminalId: string) => void
  renameTab: (terminalId: string, title: string) => void
  setTabOwner: (terminalId: string, ownerDeviceId: string | null) => void
  setTabControl: (terminalId: string, control: TerminalAgentControl | null) => void
  reorderTabs: (projectPath: string, fromId: string, toId: string) => void
}

const sessionKey = (sessionId: string | null): string => sessionId ?? NO_SESSION_KEY

export const EMPTY_TABS: TerminalListItem[] = []

export const useTerminalStore = create<TerminalStore>((set) => ({
  openBySession: {},
  byProject: {},
  instances: new Map(),

  setOpen: (sessionId, open) =>
    set((s) => ({ openBySession: { ...s.openBySession, [sessionKey(sessionId)]: open } })),

  toggleOpen: (sessionId) =>
    set((s) => {
      const key = sessionKey(sessionId)
      return { openBySession: { ...s.openBySession, [key]: !s.openBySession[key] } }
    }),

  upsertTab: (projectPath, item, activate = false) =>
    set((s) => {
      const cur = s.byProject[projectPath] ?? { tabs: EMPTY_TABS, activeId: null }
      const idx = cur.tabs.findIndex((tab) => tab.terminalId === item.terminalId)
      if (idx === -1) {
        return {
          byProject: {
            ...s.byProject,
            [projectPath]: {
              tabs: [...cur.tabs, item],
              activeId: activate || !cur.activeId ? item.terminalId : cur.activeId,
            },
          },
        }
      }
      const tabs = cur.tabs.slice()
      tabs[idx] = { ...tabs[idx], ...item }
      return {
        byProject: {
          ...s.byProject,
          [projectPath]: {
            tabs,
            activeId: activate ? item.terminalId : cur.activeId,
          },
        },
      }
    }),

  removeTab: (projectPath, terminalId) =>
    set((s) => {
      const cur = s.byProject[projectPath]
      if (!cur) return s
      const tabs = cur.tabs.filter((t) => t.terminalId !== terminalId)
      const activeId =
        cur.activeId === terminalId ? (tabs[tabs.length - 1]?.terminalId ?? null) : cur.activeId
      return { byProject: { ...s.byProject, [projectPath]: { tabs, activeId } } }
    }),

  setActive: (projectPath, terminalId) =>
    set((s) => {
      const cur = s.byProject[projectPath]
      if (!cur) return s
      return { byProject: { ...s.byProject, [projectPath]: { ...cur, activeId: terminalId } } }
    }),

  renameTab: (terminalId, title) =>
    set((s) => {
      const trimmed = title.trim()
      for (const [path, pt] of Object.entries(s.byProject)) {
        const idx = pt.tabs.findIndex((t) => t.terminalId === terminalId)
        if (idx === -1) continue
        if (!trimmed || pt.tabs[idx].title === trimmed) return s
        const tabs = pt.tabs.slice()
        tabs[idx] = { ...tabs[idx], title: trimmed }
        return { byProject: { ...s.byProject, [path]: { ...pt, tabs } } }
      }
      return s
    }),

  setTabOwner: (terminalId, ownerDeviceId) =>
    set((s) => {
      for (const [path, pt] of Object.entries(s.byProject)) {
        const idx = pt.tabs.findIndex((t) => t.terminalId === terminalId)
        if (idx === -1) continue
        if (pt.tabs[idx].ownerDeviceId === ownerDeviceId) return s
        const tabs = pt.tabs.slice()
        tabs[idx] = { ...tabs[idx], ownerDeviceId }
        return { byProject: { ...s.byProject, [path]: { ...pt, tabs } } }
      }
      return s
    }),

  setTabControl: (terminalId, control) =>
    set((s) => {
      for (const [path, pt] of Object.entries(s.byProject)) {
        const idx = pt.tabs.findIndex((t) => t.terminalId === terminalId)
        if (idx === -1) continue
        if ((pt.tabs[idx].agentControl ?? null) === control) return s
        const tabs = pt.tabs.slice()
        tabs[idx] = { ...tabs[idx], agentControl: control }
        return { byProject: { ...s.byProject, [path]: { ...pt, tabs } } }
      }
      return s
    }),

  reorderTabs: (projectPath, fromId, toId) =>
    set((s) => {
      const cur = s.byProject[projectPath]
      if (!cur) return s
      const from = cur.tabs.findIndex((t) => t.terminalId === fromId)
      const to = cur.tabs.findIndex((t) => t.terminalId === toId)
      if (from === -1 || to === -1 || from === to) return s
      const tabs = cur.tabs.slice()
      const [moved] = tabs.splice(from, 1)
      tabs.splice(to, 0, moved)
      return { byProject: { ...s.byProject, [projectPath]: { ...cur, tabs } } }
    }),
}))
