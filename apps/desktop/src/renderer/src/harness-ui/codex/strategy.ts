import type { CodexReasoningEffort } from '@superone/shared/agent-types'
import type { PerSessionState } from '@/stores/chat-store/types'
import { resolveDefaultCodexSelection, resolveSessionCodexSelection } from '@/stores/chat-store/helpers/codex-helpers'
import { changedCodexSelection } from '@/stores/chat-store/helpers/codex-selection-replay'
import { getProject } from '@/stores/chat-store/helpers/store-helpers'
import { automationWorktreeField, type HarnessStrategy, type SelectionAccess } from '../strategy'

/** Codex keeps its pick apart from the neutral fields; the wire and persistence carry these names. */
const codexSelection: SelectionAccess = {
  read: (session) => ({
    model: session.selectedCodexModel,
    effort: session.selectedCodexReasoningEffort,
    modelUserChosen: session.codexModelUserChosen,
    effortUserChosen: session.codexReasoningEffortUserChosen,
  }),
  patch: (change, flags = {}) => ({
    ...(change.model !== undefined ? { selectedCodexModel: change.model ?? '' } : {}),
    ...(change.effort !== undefined ? { selectedCodexReasoningEffort: (change.effort ?? undefined) as CodexReasoningEffort | undefined } : {}),
    ...(flags.modelUserChosen !== undefined ? { codexModelUserChosen: flags.modelUserChosen } : {}),
    ...(flags.effortUserChosen !== undefined ? { codexReasoningEffortUserChosen: flags.effortUserChosen } : {}),
  }),
}

export const codexStrategy: HarnessStrategy = {
  selection: codexSelection,
  automationConfig: {
    defaultDraft: () => ({
      harnessId: 'codex',
      permissionMode: 'auto',
    }),
    toRunConfig: (draft) => {
      const mode = draft.permissionMode ?? 'auto'
      const preset = mode === 'bypassPermissions' || mode === 'acceptEdits'
        ? 'full-access'
        : mode === 'auto'
          ? 'auto-review'
          : 'default'
      const normalizedMode = preset === 'full-access'
        ? 'bypassPermissions'
        : preset === 'auto-review'
          ? 'auto'
          : 'default'
      return {
        type: 'codex',
        ...(draft.model ? { model: draft.model } : {}),
        ...(draft.effort ? {
          effort: draft.effort,
          reasoningEffort: draft.effort as CodexReasoningEffort,
        } : {}),
        permissionPreset: preset,
        permissionMode: normalizedMode,
        ...(draft.apiProviderId !== undefined ? { apiProviderId: draft.apiProviderId } : {}),
        ...automationWorktreeField(draft.worktree),
      }
    },
    fromRunConfig: (config) => {
      if (config.type !== 'codex') return { harnessId: 'codex', permissionMode: 'auto' }
      const permissionMode = config.permissionMode
        ?? (config.permissionPreset === 'full-access'
          ? 'bypassPermissions'
          : config.permissionPreset === 'auto-review'
            ? 'auto'
            : 'default')
      return {
        harnessId: 'codex',
        model: config.model,
        effort: config.effort ?? config.reasoningEffort,
        permissionMode,
        apiProviderId: config.apiProviderId,
        worktree: config.worktree,
      }
    },
  },
  queuePolicy: 'runs',
  slash: {
    hostCommands: [],
    // Codex commands take arguments (`auth auto`) and include hidden ones.
    spacedCommands: true,
    enterPlan: (store, target) => store.setSelectedCodexCollaborationMode('plan', target),
    reviewCommand: true,
  },
  inPlanMode: (session) => session.selectedCodexCollaborationMode === 'plan',
  seed: (session, { project, projectPath }) => {
    const selection = resolveDefaultCodexSelection(projectPath, project.codexModels)
    session.selectedCodexModel = selection.modelId
    session.selectedCodexReasoningEffort = selection.reasoningEffort
    session.selectedCodexServiceTier = selection.serviceTier
  },
  missingDefaults: (session, project, _claudeModels, projectPath) => {
    const selection = resolveSessionCodexSelection(projectPath, project.codexModels, session.selectedCodexModel, session.selectedCodexReasoningEffort)
    const patch: Partial<PerSessionState> = {}
    if (selection.modelId !== session.selectedCodexModel) patch.selectedCodexModel = selection.modelId
    if (selection.reasoningEffort !== session.selectedCodexReasoningEffort) patch.selectedCodexReasoningEffort = selection.reasoningEffort
    if (selection.serviceTier !== undefined && selection.serviceTier !== session.selectedCodexServiceTier) patch.selectedCodexServiceTier = selection.serviceTier
    return patch
  },
  /**
   * Main persists the running model in harness-neutral fields. A live restore
   * needs the same Codex mapping as DB hydration, keeping a picker choice made
   * since the last turn ahead of that running-model fallback.
   */
  liveRestore: ({ previous, stored, atRequest, fromUi, snapshot }) => {
    const next: Partial<PerSessionState> = { ...fromUi }
    next.selectedCodexModel ||= (previous.codexModelUserChosen ? previous.selectedCodexModel : '')
      || snapshot.selectedModel || fromUi.selectedModel || previous.selectedCodexModel || ''
    next.selectedCodexReasoningEffort ??= (previous.codexReasoningEffortUserChosen ? previous.selectedCodexReasoningEffort : undefined)
      ?? (snapshot.selectedEffort as CodexReasoningEffort | null | undefined)
      ?? fromUi.selectedEffort ?? previous.selectedCodexReasoningEffort
    if (next.selectedCodexModel) next.codexModelUserChosen = true
    if (next.selectedCodexReasoningEffort) next.codexReasoningEffortUserChosen = true
    return { fromUi: next, newer: changedCodexSelection(atRequest, stored) }
  },
  prewarmHint: (session) => ({ model: session.selectedCodexModel || undefined }),
  runModel: (session, project, projectPath) => {
    const codex = resolveSessionCodexSelection(projectPath, project.codexModels, session.selectedCodexModel, session.selectedCodexReasoningEffort)
    return { model: codex.modelId || undefined, effort: codex.reasoningEffort ?? undefined }
  },
  turnSettings: ({ session, current, turn }) => ({
    portable: {
      turnKind: turn.turnKind ?? 'run',
      ...(session.selectedCodexCollaborationMode ? { collaborationMode: session.selectedCodexCollaborationMode } : {}),
      // A node applies this on the turn. Service tier and thread id stay on this desktop.
      ...(session.selectedCodexPermissionPreset ? { permissionPreset: session.selectedCodexPermissionPreset } : {}),
    },
    desktop: {
      serviceTier: session.selectedCodexServiceTier,
      ...(current._providerSessionId ? { threadId: current._providerSessionId } : {}),
    },
  }),
  /** Codex keeps its own pick fields; the neutral ones are cleared. */
  resetFields: () => ({ selectedModel: '', modelUserChosen: false, effortUserChosen: false }),
  onSelect: ({ get, projectPath, session, patch }) => {
    const project = getProject(get(), projectPath)
    const current = session()
    const selected = resolveSessionCodexSelection(projectPath, project.codexModels, current.selectedCodexModel, current.selectedCodexReasoningEffort)
    if (selected.modelId !== current.selectedCodexModel || selected.reasoningEffort !== current.selectedCodexReasoningEffort) {
      patch({ selectedCodexModel: selected.modelId, selectedCodexReasoningEffort: selected.reasoningEffort })
    }
    if (project._codexSkills.length === 0 && !project._codexSkillsLoading) void get().refreshCodexSkills(projectPath)
    void get().initializeHarness('codex')
  },
  /** Plan is Codex's collaboration mode, not a permission mode. */
  togglePlan: ({ store, session, target }) => {
    store.setSelectedCodexCollaborationMode(session.selectedCodexCollaborationMode === 'plan' ? 'default' : 'plan', target)
  },
  draftSettings: (session) => ({
    serviceTier: session.selectedCodexServiceTier,
    permissionPreset: session.selectedCodexPermissionPreset,
    collaborationMode: session.selectedCodexCollaborationMode,
  }),
}
