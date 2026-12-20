import type {
  ChatMessage,
  CodexAccountLoginStartResult,
  CodexPlanApprovalState,
  CodexReasoningEffort,
  CodexReviewTarget,
  CodexThreadItem,
  ModelOption,
} from '@superone/shared/agent-types'
import { resolveCodexFastServiceTier } from '@superone/shared/codex-fast-mode'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import type { ChatStore, PerSessionState, ProjectState } from '../types'
import { findLatestCodexUsage, hasValidCodexUsageSnapshot } from './codex-usage'
import { _getEffectiveSessionId } from './persistence'
import { prefsFor } from './prefs-cache'
import { resolveProvider } from './provider-routing'
import { getActivePerSession, getProject } from './store-helpers'

export type CodexCommand =
  | { kind: 'reset' }
  | { kind: 'login' }
  | { kind: 'logout' }
  | { kind: 'run'; prompt: string }
  | { kind: 'review'; target: CodexReviewTarget }
  | { kind: 'review-picker'; mode: 'branch' | 'commit' }
  | { kind: 'compact' }
  | { kind: 'plan' }

export {
  accumulateCodexFooterTokens,
  getCodexCompletionEventMeta,
  getCodexContextTokens,
  getCodexUsageStepTokens,
} from '@superone/chat-core'

export function removeCodexItem(items: CodexThreadItem[], itemId: string): CodexThreadItem[] {
  return items.filter((item) => item.id !== itemId)
}

export function parseCodexCommand(input: string): CodexCommand | null {
  if (!input.startsWith('/')) return null

  const body = input.slice(1).trim()
  if (!body) return null

  if (body === 'reset') return { kind: 'reset' }
  if (body === 'compact') return { kind: 'compact' }
  if (body === 'plan') return { kind: 'plan' }
  if (body === 'login') return { kind: 'login' }
  if (body === 'logout') return { kind: 'logout' }

  if (body === 'review' || body.startsWith('review ')) {
    const reviewBody = body.slice('review'.length).trim()
    if (reviewBody === 'branch' || reviewBody.startsWith('branch ')) {
      const branch = reviewBody.slice('branch'.length).trim()
      if (!branch) return { kind: 'review-picker', mode: 'branch' }
      return { kind: 'review', target: { type: 'baseBranch', branch } }
    }
    if (reviewBody === 'commit' || reviewBody.startsWith('commit ')) {
      const sha = reviewBody.slice('commit'.length).trim()
      if (!sha) return { kind: 'review-picker', mode: 'commit' }
      return { kind: 'review', target: { type: 'commit', sha } }
    }
    return { kind: 'review', target: { type: 'uncommittedChanges' } }
  }

  return null
}

export function formatCodexLoginStart(result: CodexAccountLoginStartResult): string {
  return [
    'Continue signing in to ChatGPT in your browser.',
    ...(result.userCode ? ['', `Device code: ${result.userCode}`] : []),
  ].join('\n')
}

export function getLatestCodexThreadId(messages: ChatMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.providerId !== 'codex' || msg.role !== 'assistant') continue
    const tid = msg.metadata?.codex?.threadId
    if (tid) return tid
  }
  return undefined
}

/** The effort the Codex selector shows: the session's pick, else the model's default, else its first option. */
export function currentCodexReasoningEffort(
  model: ModelOption | undefined,
  selected: CodexReasoningEffort | undefined,
): CodexReasoningEffort | null {
  return selected ?? model?.defaultReasoningEffort ?? model?.supportedReasoningEfforts?.[0]?.value ?? null
}

/**
 * Effort the Codex settings row shows for the catalog of the selected provider.
 *
 * While that catalog is still loading, keep the saved preference so the row
 * does not flash empty. Once it has settled, a missing model or a model with
 * no reasoning efforts shows no effort — the same as a new Codex session.
 */
export function codexSettingsDisplayedEffort(
  model: ModelOption | undefined,
  preferred: CodexReasoningEffort | '',
  catalogSettled: boolean,
): CodexReasoningEffort | '' {
  if (model) return resolveCodexReasoningEffort(model, preferred || undefined) ?? ''
  return catalogSettled ? '' : preferred
}

export function resolveCodexReasoningEffort(
  model: ModelOption | undefined,
  preferred?: CodexReasoningEffort,
): CodexReasoningEffort | undefined {
  const options = model?.supportedReasoningEfforts ?? []
  if (options.length === 0) return undefined
  const supported = new Set(options.map((entry) => entry.value))
  if (preferred && supported.has(preferred)) return preferred
  if (model?.defaultReasoningEffort && model.defaultReasoningEffort !== 'persistent' && supported.has(model.defaultReasoningEffort)) {
    return model.defaultReasoningEffort
  }
  return options.findLast((option) => option.value !== 'persistent')?.value
}

export function resolveCodexModelSelection(
  models: ModelOption[],
  selectedCodexModel: string,
  selectedCodexReasoningEffort?: CodexReasoningEffort,
): { modelId: string; reasoningEffort?: CodexReasoningEffort } {
  const current = selectedCodexModel.length > 0 ? models.find((m) => m.id === selectedCodexModel) : undefined
  if (current) {
    return {
      modelId: current.id,
      reasoningEffort: resolveCodexReasoningEffort(current, selectedCodexReasoningEffort),
    }
  }

  const preferred = models.find((m) => m.isDefault)
    ?? models[0]

  if (!preferred) {
    return { modelId: '', reasoningEffort: undefined }
  }

  return {
    modelId: preferred.id,
    reasoningEffort: resolveCodexReasoningEffort(preferred, selectedCodexReasoningEffort),
  }
}

// --- Codex thread-item trace helpers ---

export function pruneTransientCodexItems(items: CodexThreadItem[]): CodexThreadItem[] {
  return items
}

// --- Codex command helpers ---

export type CodexRunnableCommand = Extract<CodexCommand, { kind: 'run' | 'review' | 'compact' }>

export function isRunnableCodexCommand(command: CodexCommand): command is CodexRunnableCommand {
  return command.kind === 'run' || command.kind === 'review' || command.kind === 'compact'
}

// --- Codex default / persisted selection ---

const CODEX_LAST_SELECTION_STORAGE_KEY = 'super-one.codex.last-selection.v1'

export function readLastCodexSelection(): { modelId: string; reasoningEffort?: CodexReasoningEffort } {
  try {
    const raw = globalThis.localStorage?.getItem(CODEX_LAST_SELECTION_STORAGE_KEY)
    if (!raw) return { modelId: '', reasoningEffort: undefined }
    const parsed = JSON.parse(raw) as { modelId?: unknown; reasoningEffort?: unknown }
    if (typeof parsed.modelId !== 'string') return { modelId: '', reasoningEffort: undefined }
    const effort = typeof parsed.reasoningEffort === 'string'
      ? parsed.reasoningEffort as CodexReasoningEffort
      : undefined
    return { modelId: parsed.modelId, reasoningEffort: effort }
  } catch {
    return { modelId: '', reasoningEffort: undefined }
  }
}

export function saveLastCodexSelection(modelId: string, reasoningEffort?: CodexReasoningEffort): void {
  try {
    globalThis.localStorage?.setItem(
      CODEX_LAST_SELECTION_STORAGE_KEY,
      JSON.stringify({ modelId, reasoningEffort: reasoningEffort === 'persistent' ? undefined : reasoningEffort }),
    )
  } catch {
    // best effort: storage may be unavailable or full; the selection is only a hint
  }
}

export function resolveDefaultCodexSelection(projectKey: string, models: ModelOption[]): { modelId: string; reasoningEffort?: CodexReasoningEffort; serviceTier: string | null } {
  // The last pick is this desktop's; a node's drafts start from the node alone.
  const remembered = parseRemoteProjectKey(projectKey) ? { modelId: '', reasoningEffort: undefined } : readLastCodexSelection()
  const defaults = prefsFor(projectKey).codexSelection ?? { modelId: '', reasoningEffort: undefined, fastMode: false }
  const selection = resolveCodexModelSelection(
    models,
    defaults.modelId || remembered.modelId,
    defaults.reasoningEffort ?? remembered.reasoningEffort,
  )
  const model = models.find((entry) => entry.id === selection.modelId)
  return {
    ...selection,
    serviceTier: resolveCodexFastServiceTier(model, defaults.fastMode),
  }
}

export function resolveSessionCodexSelection(
  projectKey: string,
  models: ModelOption[],
  selectedCodexModel: string,
  selectedCodexReasoningEffort?: CodexReasoningEffort,
): { modelId: string; reasoningEffort?: CodexReasoningEffort; serviceTier?: string | null } {
  // Catalogs can be stale, empty while loading, or scoped to another provider.
  // A missing entry is not evidence that the session's selected model is invalid.
  if (selectedCodexModel && !models.some((model) => model.id === selectedCodexModel)) {
    return { modelId: selectedCodexModel, reasoningEffort: selectedCodexReasoningEffort }
  }
  if (selectedCodexModel || selectedCodexReasoningEffort) {
    return resolveCodexModelSelection(models, selectedCodexModel, selectedCodexReasoningEffort)
  }
  return resolveDefaultCodexSelection(projectKey, models)
}

// --- Codex plan-mode action helpers ---

export function createLocalTextUserMessage(id: string, text: string): ChatMessage {
  return {
    id,
    role: 'user',
    status: 'complete',
    content: [{ type: 'text', text }],
    createdAt: new Date().toISOString(),
    providerId: 'local',
  }
}

export function getCodexPlanActionContext(
  get: () => ChatStore,
  activeProject: string,
): {
  project: ProjectState
  session: PerSessionState
  assistantMessageId: string
  codexSessionId: string
  resolvedCodexModel?: string
  resolvedCodexReasoningEffort?: CodexReasoningEffort
} | null {
  const project = getProject(get(), activeProject)
  const codexSessionId = _getEffectiveSessionId(project)
  if (!codexSessionId) return null

  const session = getActivePerSession(get(), activeProject)
  const provider = resolveProvider(session)
  if (provider !== 'codex' || session.selectedCodexCollaborationMode !== 'plan' || session.status !== 'idle' || project.hasPendingInteraction) {
    return null
  }

  const lastAssistantId = session.lastAssistantMessageId
  if (!lastAssistantId) return null
  const lastAssistantMessage = lastAssistantId
    ? session.messages.find((message) => message.id === lastAssistantId)
    : null
  const hasPlan = !!lastAssistantMessage?.content.some((block) => block.type === 'plan' && !block.parentToolUseId)
  if (!hasPlan) return null

  const resolvedCodexSelection = resolveSessionCodexSelection(
    activeProject,
    project.codexModels,
    session.selectedCodexModel,
    session.selectedCodexReasoningEffort,
  )

  return {
    project,
    session,
    assistantMessageId: lastAssistantId,
    codexSessionId,
    resolvedCodexModel: resolvedCodexSelection.modelId || undefined,
    resolvedCodexReasoningEffort: resolvedCodexSelection.reasoningEffort,
  }
}

export function updateCodexPlanApproval(
  session: PerSessionState,
  assistantMessageId: string,
  planApproval: CodexPlanApprovalState,
): Partial<PerSessionState> {
  return {
    messages: session.messages.map((message) => {
      if (message.id !== assistantMessageId || message.role !== 'assistant' || !message.metadata?.codex) {
        return message
      }
      return {
        ...message,
        metadata: {
          ...message.metadata,
          codex: {
            ...message.metadata.codex,
            planApproval,
          },
        },
      }
    }),
  }
}

// Re-exported from the leaf module; importers below still take them from here.
export { findLatestCodexUsage, hasValidCodexUsageSnapshot }
