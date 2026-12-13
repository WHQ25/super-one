import i18n from 'i18next'
import { toast } from 'sonner'
import type { Automation, AutomationSchedule, HarnessId } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { computeNextRunAt } from '@superone/runtime/automations/schedule'
import type { AutomationAgentDraft } from '@/harness-ui/strategy'
import { HARNESS_STRATEGIES, harnessForAutomationConfig, supportsAutomationHarness } from '@/harness-ui/strategies'
import { createProjectAutomation, deleteProjectAutomation, runProjectAutomation, updateProjectAutomation } from '@/lib/automation-client'
import { AUTOMATIONS_PANEL_ID, openAutomationsTab } from '@/lib/activity/activity-panel-api'
import { projectFocusPaths } from '@/lib/multi-host/project-focus'
import type { EnvironmentBucket } from '@/lib/multi-host/types'
import {
  DEFAULT_AUTOMATION_SCHEDULE,
  useAutomationComposerStore,
} from '@/stores/automation-composer'
import { useAppStore } from '@/stores/app'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { projectClaudeModels } from '@/stores/chat-store/helpers/store-helpers'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'

let nextDraftId = 1
let promptReader: { draftId: number; read: () => string } | null = null
let pendingScheduleTimer: ReturnType<typeof setTimeout> | null = null
let pendingScheduleSave: {
  automationId: string
  projectPath: string
  schedule: AutomationSchedule
  onSaved?: () => void
} | null = null

function syncAutomationChatContext(automation: Automation | null): void {
  const state = useChatStore.getState()
  if (!automation) {
    state.clearMiniAppContext?.(AUTOMATIONS_PANEL_ID)
    return
  }
  if (typeof state.setMiniAppContext !== 'function') return
  const content = [
    `Automation ID: ${automation.id}`,
    `Name: ${automation.name}`,
    `Project: ${automation.projectPath}`,
    `Enabled: ${automation.enabled ? 'true' : 'false'}`,
    `Schedule: ${JSON.stringify(automation.schedule)}`,
    `Agent: ${JSON.stringify(automation.agentConfig)}`,
    `Prompt:\n${automation.prompt}`,
  ].join('\n')
  state.setMiniAppContext(AUTOMATIONS_PANEL_ID, {
    appName: i18n.t('resources.automations', { defaultValue: 'Automations' }),
    summary: automation.name,
    content,
    mode: 'inject',
    color: '#3b82f6',
  })
}

export function flushActiveAutomationSchedule(): Promise<boolean> {
  if (pendingScheduleTimer) {
    clearTimeout(pendingScheduleTimer)
    pendingScheduleTimer = null
  }
  const pending = pendingScheduleSave
  pendingScheduleSave = null
  if (!pending) return Promise.resolve(false)
  if (pending.schedule.type !== 'manual' && !computeNextRunAt(pending.schedule)) return Promise.resolve(false)
  return updateProjectAutomation(pending.projectPath, pending.automationId, { schedule: pending.schedule }).then(
    () => {
      pending.onSaved?.()
      return true
    },
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      const current = useAutomationComposerStore.getState().active
      if (current && current.editAutomation?.id === pending.automationId) {
        useAutomationComposerStore.getState().setError(message)
      }
      toast.error(message)
      return false
    },
  )
}

export function updateActiveAutomationSchedule(schedule: AutomationSchedule): void {
  const store = useAutomationComposerStore.getState()
  const active = store.active
  if (!active) return
  if (active.mode !== 'view' || !active.editAutomation) {
    store.setSchedule(schedule)
    return
  }
  const target = active.editAutomation
  const nextRunAt = computeNextRunAt(schedule)
  store.setActive({
    ...active,
    schedule,
    editAutomation: {
      ...target,
      schedule,
      nextRunAt: nextRunAt ?? target.nextRunAt,
    },
    error: null,
  })
  pendingScheduleSave = {
    automationId: target.id,
    projectPath: target.projectPath,
    schedule,
    onSaved: active.onSaved,
  }
  if (pendingScheduleTimer) clearTimeout(pendingScheduleTimer)
  pendingScheduleTimer = setTimeout(() => {
    void flushActiveAutomationSchedule()
  }, 300)
}

export async function commitActiveAutomationName(): Promise<boolean> {
  const store = useAutomationComposerStore.getState()
  const active = store.active
  if (!active || active.mode !== 'view' || !active.editAutomation) return false
  const target = active.editAutomation
  const trimmed = active.name.trim()
  if (!trimmed) {
    store.setName(target.name)
    return false
  }
  if (trimmed === target.name) {
    if (active.name !== trimmed) store.setName(trimmed)
    return true
  }
  try {
    await updateProjectAutomation(target.projectPath, target.id, { name: trimmed })
    const updatedTarget = { ...target, name: trimmed }
    const current = useAutomationComposerStore.getState().active
    if (current && current.editAutomation?.id === target.id) {
      useAutomationComposerStore.getState().setActive({
        ...current,
        name: trimmed,
        editAutomation: updatedTarget,
        error: null,
      })
    }
    syncAutomationChatContext(updatedTarget)
    active.onSaved?.()
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const current = useAutomationComposerStore.getState().active
    if (current && current.editAutomation?.id === target.id) {
      useAutomationComposerStore.getState().setActive({
        ...current,
        name: target.name,
        error: message,
      })
    }
    toast.error(message)
    return false
  }
}

export async function updateActiveAutomationAgent(patch: Partial<AutomationAgentDraft>): Promise<boolean> {
  const store = useAutomationComposerStore.getState()
  const active = store.active
  if (!active) return false
  if (active.mode !== 'view' || !active.editAutomation) {
    store.patchAgent(patch)
    return true
  }
  const target = active.editAutomation
  const nextAgent: AutomationAgentDraft = { ...active.agent, ...patch }
  const adapter = HARNESS_STRATEGIES[nextAgent.harnessId]?.automationConfig
  if (!adapter) return false
  const agentConfig = adapter.toRunConfig(nextAgent)
  const prevAgent = active.agent
  store.setActive({
    ...active,
    agent: nextAgent,
    editAutomation: { ...target, agentConfig },
    error: null,
  })
  try {
    await updateProjectAutomation(target.projectPath, target.id, { agentConfig })
    active.onSaved?.()
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const current = useAutomationComposerStore.getState().active
    if (current && current.editAutomation?.id === target.id) {
      useAutomationComposerStore.getState().setActive({
        ...current,
        agent: prevAgent,
        editAutomation: target,
        error: message,
      })
    }
    toast.error(message)
    return false
  }
}

export function registerAutomationPromptReader(draftId: number, read: () => string): () => void {
  const entry = { draftId, read }
  promptReader = entry
  return () => {
    if (promptReader === entry) promptReader = null
  }
}

export function deriveDefaultAutomationName(prompt: string, fallback: string): string {
  const firstLine = prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  if (!firstLine) return fallback
  return firstLine.length > 48 ? `${firstLine.slice(0, 48).trimEnd()}…` : firstLine
}

export function resolveInitialAutomationPath(
  projectPath: string,
  environments: readonly EnvironmentBucket[],
  initialEnvironmentId?: string,
): string {
  if (!initialEnvironmentId) return projectPath
  const paths = projectFocusPaths(projectPath, environments)
  const bucket = environments.find((entry) => entry.environmentId === initialEnvironmentId)
  const checkout = bucket?.checkouts.find((c) => c.pathKey === projectPath)
    ?? bucket?.checkouts.find((c) => paths.includes(c.pathKey) && !c.missing)
    ?? bucket?.checkouts.find((c) => paths.includes(c.pathKey))
  return checkout?.pathKey ?? projectPath
}

export function isAutomationTargetUnavailable(
  projectPath: string,
  environments: readonly EnvironmentBucket[],
): boolean {
  const remote = parseRemoteProjectKey(projectPath)
  if (!remote) {
    const local = environments.find((bucket) => bucket.kind === 'local')
    const checkout = local?.checkouts.find((c) => c.pathKey === projectPath)
    return checkout?.missing === true
  }
  const bucket = environments.find((entry) => entry.connectionId === remote.connectionId)
  if (!bucket) return false
  const checkout = bucket.checkouts.find((c) => c.pathKey === projectPath)
  return bucket.connection !== 'connected' || checkout?.missing === true
}

function defaultHarnessForCreate(): HarnessId {
  const catalog = useAppStore.getState().harnessCatalog
  if (catalog) {
    const enabled = catalog.find((row) => row.enabled && supportsAutomationHarness(row.id as HarnessId))
    if (enabled) return enabled.id as HarnessId
  }
  return 'claude'
}

function seedDefaultModelAndEffort(harnessId: HarnessId, projectPath: string): { model?: string; effort?: string } {
  const state = useChatStore.getState()
  const project = state.projectSessions[projectPath] ?? createDefaultProjectState()
  const temp = createDefaultPerSessionState()
  const claudeModels = projectClaudeModels(state, projectPath)
  HARNESS_STRATEGIES[harnessId].seed(temp, { state, projectPath, project, claudeModels })
  const selection = HARNESS_STRATEGIES[harnessId].selection.read(temp)
  return {
    ...(selection.model ? { model: selection.model } : {}),
    ...(selection.effort ? { effort: selection.effort } : {}),
  }
}

function hydrateDefaultModelAfterInit(draftId: number, harnessId: HarnessId, projectPath: string): void {
  void useChatStore.getState().initializeHarness(harnessId).then(() => {
    const current = useAutomationComposerStore.getState().active
    if (!current || current.id !== draftId || current.agent.harnessId !== harnessId || current.agent.model) return
    const seeded = seedDefaultModelAndEffort(harnessId, projectPath)
    if (seeded.model || seeded.effort) useAutomationComposerStore.getState().patchAgent(seeded)
  })
}

export function selectAutomationHarness(harnessId: HarnessId, acpAgentId?: string | null): void {
  const active = useAutomationComposerStore.getState().active
  if (!active || active.busy) return
  const adapter = HARNESS_STRATEGIES[harnessId]?.automationConfig
  if (!adapter) return
  const seeded = seedDefaultModelAndEffort(harnessId, active.projectPath)
  const nextDraft = adapter.defaultDraft()
  useAutomationComposerStore.getState().setAgent({
    ...nextDraft,
    ...seeded,
    ...(acpAgentId ? { acpAgentId } : {}),
    ...(active.agent.worktree ? { worktree: active.agent.worktree } : {}),
  })
  hydrateDefaultModelAfterInit(active.id, harnessId, active.projectPath)
}

export function openCreateAutomation(options: {
  projectPath: string
  initialEnvironmentId?: string
  onSaved?: () => void
}): void {
  const targetPath = resolveInitialAutomationPath(
    options.projectPath,
    useMultiHostSidebarStore.getState().environments,
    options.initialEnvironmentId,
  )
  const harnessId = defaultHarnessForCreate()
  const seeded = seedDefaultModelAndEffort(harnessId, targetPath)
  const agent = {
    ...HARNESS_STRATEGIES[harnessId].automationConfig!.defaultDraft(),
    ...seeded,
  }
  const draftId = nextDraftId++
  useAppStore.getState().setOpenRoomId(null)
  useAutomationComposerStore.getState().setActive({
    id: draftId,
    mode: 'create',
    projectPath: targetPath,
    editAutomation: null,
    name: '',
    prompt: '',
    schedule: { ...DEFAULT_AUTOMATION_SCHEDULE },
    enabled: true,
    agent,
    busy: false,
    running: false,
    error: null,
    onSaved: options.onSaved,
  })
  hydrateDefaultModelAfterInit(draftId, harnessId, targetPath)
  openAutomationsTab()
}

function hydrateDraftFromAutomation(
  automation: Automation,
  mode: 'view' | 'edit',
  onSaved?: () => void,
) {
  const harnessId = harnessForAutomationConfig(automation.agentConfig)
  const agent = HARNESS_STRATEGIES[harnessId].automationConfig!.fromRunConfig(automation.agentConfig)
  return {
    id: nextDraftId++,
    mode,
    projectPath: automation.projectPath,
    editAutomation: automation,
    name: automation.name,
    prompt: automation.prompt,
    schedule: { ...automation.schedule },
    enabled: automation.enabled,
    agent,
    busy: false,
    running: false,
    error: null,
    onSaved,
  }
}

export function openEditAutomation(options: {
  automation: Automation
  mode?: 'view' | 'edit'
  onSaved?: () => void
}): void {
  const { automation, mode = 'view' } = options
  const harnessId = harnessForAutomationConfig(automation.agentConfig)
  useAppStore.getState().setOpenRoomId(null)
  useAutomationComposerStore.getState().setActive(
    hydrateDraftFromAutomation(automation, mode, options.onSaved),
  )
  void useChatStore.getState().initializeHarness(harnessId)
  syncAutomationChatContext(automation)
  openAutomationsTab()
}

export function enterAutomationEditMode(): void {
  const active = useAutomationComposerStore.getState().active
  if (!active?.editAutomation || active.busy) return
  useAutomationComposerStore.getState().setActive(
    hydrateDraftFromAutomation(active.editAutomation, 'edit', active.onSaved),
  )
}

export function cancelAutomationEdit(): void {
  const active = useAutomationComposerStore.getState().active
  if (!active || active.busy) return
  if (active.mode === 'edit' && active.editAutomation) {
    useAutomationComposerStore.getState().setActive(
      hydrateDraftFromAutomation(active.editAutomation, 'view', active.onSaved),
    )
    return
  }
  useAutomationComposerStore.getState().close()
}

export async function toggleActiveAutomationEnabled(nextEnabled: boolean): Promise<boolean> {
  const store = useAutomationComposerStore.getState()
  const active = store.active
  if (!active?.editAutomation || active.busy) return false

  const target = active.editAutomation
  const prevEnabled = active.enabled
  const updatedAutomation: Automation = {
    ...target,
    enabled: nextEnabled,
    nextRunAt: nextEnabled ? (computeNextRunAt(target.schedule) ?? target.nextRunAt) : undefined,
  }
  store.setActive({
    ...active,
    enabled: nextEnabled,
    editAutomation: updatedAutomation,
    error: null,
  })
  try {
    await updateProjectAutomation(target.projectPath, target.id, { enabled: nextEnabled })
    active.onSaved?.()
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const current = useAutomationComposerStore.getState().active
    if (current && current.editAutomation?.id === target.id) {
      useAutomationComposerStore.getState().setActive({
        ...current,
        enabled: prevEnabled,
        editAutomation: target,
        error: message,
      })
    }
    toast.error(message)
    return false
  }
}

export async function runActiveAutomationNow(): Promise<boolean> {
  const store = useAutomationComposerStore.getState()
  const active = store.active
  if (!active?.editAutomation || active.running) return false

  const target = active.editAutomation
  const environments = useMultiHostSidebarStore.getState().environments
  if (isAutomationTargetUnavailable(target.projectPath, environments)) {
    const message = i18n.t('resources.automation.environmentUnavailable')
    store.setError(message)
    toast.error(message)
    return false
  }

  store.setRunning(true)
  store.setError(null)
  toast.success(i18n.t('resources.automation.runStartedToast', { name: target.name }))
  try {
    await runProjectAutomation(target.projectPath, target.id)
    active.onSaved?.()
    useAutomationComposerStore.getState().setRunning(false)
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    useAutomationComposerStore.getState().setRunning(false)
    useAutomationComposerStore.getState().setError(message)
    toast.error(message)
    return false
  }
}

export function closeAutomationComposer(): void {
  const active = useAutomationComposerStore.getState().active
  if (!active || active.busy) return
  syncAutomationChatContext(null)
  useAutomationComposerStore.getState().close()
}

export function submitActiveAutomation(): Promise<boolean> {
  const active = useAutomationComposerStore.getState().active
  if (!active) return Promise.resolve(false)
  const text = promptReader && promptReader.draftId === active.id ? promptReader.read() : active.prompt
  return submitAutomationComposer(text)
}

export async function submitAutomationComposer(promptText: string): Promise<boolean> {
  const store = useAutomationComposerStore.getState()
  const active = store.active
  if (!active || active.busy) return false

  const prompt = promptText.trim()
  if (!prompt) return false

  const executionPath = active.editAutomation ? active.editAutomation.projectPath : active.projectPath
  const environments = useMultiHostSidebarStore.getState().environments
  if (isAutomationTargetUnavailable(executionPath, environments)) {
    const message = i18n.t('resources.automation.environmentUnavailable')
    store.setError(message)
    toast.error(message)
    return false
  }

  const adapter = HARNESS_STRATEGIES[active.agent.harnessId]?.automationConfig
  if (!adapter) return false

  const agentConfig = adapter.toRunConfig(active.agent)
  const name = active.name.trim() || deriveDefaultAutomationName(prompt, i18n.t('resources.automation.defaultName'))

  store.setBusy(true)
  store.setError(null)
  try {
    const payload = {
      name,
      prompt,
      agentConfig,
      schedule: active.schedule,
    }
    if (active.editAutomation) {
      await updateProjectAutomation(active.editAutomation.projectPath, active.editAutomation.id, {
        ...payload,
        enabled: active.enabled,
      })
      const updated: Automation = {
        ...active.editAutomation,
        name,
        prompt,
        agentConfig,
        schedule: active.schedule,
        enabled: active.enabled,
        nextRunAt: computeNextRunAt(active.schedule),
        updatedAt: new Date().toISOString(),
      }
      active.onSaved?.()
      useAutomationComposerStore.getState().setActive(
        hydrateDraftFromAutomation(updated, 'view', active.onSaved),
      )
      toast.success(i18n.t('resources.automation.savedToast', { name }))
      return true
    } else {
      await createProjectAutomation(executionPath, payload)
      active.onSaved?.()
      useAutomationComposerStore.getState().close()
      toast.success(i18n.t('resources.automation.createdToast', { name }))
      return true
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    useAutomationComposerStore.getState().setBusy(false)
    useAutomationComposerStore.getState().setError(message)
    toast.error(message)
    return false
  }
}

export async function deleteActiveAutomation(): Promise<boolean> {
  const store = useAutomationComposerStore.getState()
  const active = store.active
  if (!active?.editAutomation || active.busy) return false

  const target = active.editAutomation
  store.setBusy(true)
  store.setError(null)
  try {
    await deleteProjectAutomation(target.projectPath, target.id)
    active.onSaved?.()
    syncAutomationChatContext(null)
    useAutomationComposerStore.getState().close()
    toast.success(i18n.t('resources.automation.deletedToast', { name: target.name }))
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    useAutomationComposerStore.getState().setBusy(false)
    useAutomationComposerStore.getState().setError(message)
    toast.error(message)
    return false
  }
}
