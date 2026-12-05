import { create } from 'zustand'
import type { Automation, AutomationSchedule } from '@superone/shared/agent-types'
import type { AutomationAgentDraft } from '@/harness-ui/strategy'

export const DEFAULT_AUTOMATION_SCHEDULE: AutomationSchedule = {
  type: 'recurring',
  preset: 'daily',
  cron: '0 9 * * *',
  timeOfDay: '09:00',
}

export type AutomationComposerMode = 'create' | 'view' | 'edit'

export interface AutomationComposerDraft {
  id: number
  mode: AutomationComposerMode
  projectPath: string
  editAutomation: Automation | null
  name: string
  prompt: string
  schedule: AutomationSchedule
  enabled: boolean
  agent: AutomationAgentDraft
  busy: boolean
  running: boolean
  error: string | null
  onSaved?: () => void
}

interface AutomationComposerStore {
  active: AutomationComposerDraft | null
  setActive: (draft: AutomationComposerDraft | null) => void
  setMode: (mode: AutomationComposerMode) => void
  setProjectPath: (projectPath: string) => void
  setName: (name: string) => void
  setPrompt: (prompt: string) => void
  setSchedule: (schedule: AutomationSchedule) => void
  setEnabled: (enabled: boolean) => void
  setAgent: (agent: AutomationAgentDraft) => void
  patchAgent: (patch: Partial<AutomationAgentDraft>) => void
  setBusy: (busy: boolean) => void
  setRunning: (running: boolean) => void
  setError: (error: string | null) => void
  close: () => void
}

export const useAutomationComposerStore = create<AutomationComposerStore>((set) => ({
  active: null,
  setActive: (active) => set({ active }),
  setMode: (mode) => set((state) => (state.active ? { active: { ...state.active, mode, error: null } } : state)),
  setProjectPath: (projectPath) => set((state) => (
    state.active && !state.active.editAutomation
      ? {
          active: {
            ...state.active,
            projectPath,
            error: null,
            agent: projectPath !== state.active.projectPath
              ? { ...state.active.agent, worktree: undefined }
              : state.active.agent,
          },
        }
      : state
  )),
  setName: (name) => set((state) => (state.active ? { active: { ...state.active, name } } : state)),
  setPrompt: (prompt) => set((state) => (state.active ? { active: { ...state.active, prompt } } : state)),
  setSchedule: (schedule) => set((state) => (
    state.active ? { active: { ...state.active, schedule } } : state
  )),
  setEnabled: (enabled) => set((state) => (state.active ? { active: { ...state.active, enabled } } : state)),
  setAgent: (agent) => set((state) => (state.active ? { active: { ...state.active, agent } } : state)),
  patchAgent: (patch) => set((state) => (
    state.active ? { active: { ...state.active, agent: { ...state.active.agent, ...patch } } } : state
  )),
  setBusy: (busy) => set((state) => (state.active ? { active: { ...state.active, busy } } : state)),
  setRunning: (running) => set((state) => (state.active ? { active: { ...state.active, running } } : state)),
  setError: (error) => set((state) => (state.active ? { active: { ...state.active, error } } : state)),
  close: () => set({ active: null }),
}))
