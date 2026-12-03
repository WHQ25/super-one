import { callSession, patchSessionSettings } from '@/lib/session-client'
import { connectionIdForProjectKey, mapEnvironmentSessionRecord } from '@/lib/session-list-ops'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { hasFailedFirstSend } from './helpers/session-liveness'
import { create } from 'zustand'
import { useAppStore } from '../app'
import { switchToProjectSession } from './helpers/switch-to-session'
import { useActivityViewStateStore } from '../activity-view-state'
import { buildSlashCommands, extractModeFromSuggestions, findCheckpointTarget } from './helpers/chat-helpers'
import { writeProjectExtraDirs, readProjectExtraDirs, type ProjectExtraDirsSink } from './helpers/project-extra-dirs-write'
import {
  accumulateCodexFooterTokens,
  type CodexCommand,
  findLatestCodexUsage,
  formatCodexLoginStart,
  getCodexUsageStepTokens,
  getLatestCodexThreadId,
  hasValidCodexUsageSnapshot,
  parseCodexCommand,
  removeCodexItem,
  resolveCodexModelSelection,
  resolveCodexReasoningEffort,
} from './helpers/codex-helpers'
import {
  applyDelta,
  extractSessionTitle,
  mergeMessagesByMaxSeq,
} from './helpers/event-helpers'
import {
  inferProviderFromHarnessId,
  resolveProvider,
} from './helpers/provider-routing'
import { clearUnseenCompleted } from './helpers/unseen-completed'
import { PERMISSION_MODES } from '@/lib/permission-modes'
import { extractPartialToolInput, DEFAULT_PROVIDER } from '@superone/chat-core'
import type { AccountInfo, AgentEvent, AgentInfo, AgentPrewarmHint, AgentStatus, AskUserQuestionRequest, ChatMessage, ChatMessageContext, ClaudeResources, CodexAgentMessageItem, CodexAuthMode, CodexAuthStatus, CodexCollaborationMode, CodexPermissionPreset, CodexPlanApprovalState, CodexReasoningEffort, CodexResources, CodexReviewTarget, CodexThreadItem, CodexUsageInfo, ContentBlock, ContextUsageInfo, EffortLevel, HarnessId, HarnessResourcesMap, ImageAttachment, ModelOption, PlanApprovalRequest, PermissionMode, PermissionRequest, QuestionAnnotations, RewindFilesResult, SandboxInfo, SandboxMode, SessionHistoryEntry, SessionInfo, SkillInfo, SlashCommandInfo, TodoItem, UserQuestion } from '@superone/shared/agent-types'
import { acpAgentIdForHarness, isAcpProtocolHarness, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { stripMiniAppMarkup } from '@superone/shared/miniapp-prompt-tags'
import { logWorktreeWrite, registerWorktreeSessionReader } from '@superone/shared/session-worktree-log'
import { isUnsentSession } from './helpers/session-liveness'

import type {
  ActiveSessionView,
  ChatProvider,
  ChatStore,
  Corner,
  Mention,
  MiniAppContextSlot,
  PerSessionState,
  PersistedSessionState,
  ProjectState,
  ToolRendererState,
} from './types'
export type {
  ChatProvider,
  ChatStore,
  Corner,
  ActiveSessionView,
  MentionKind,
  Mention,
  MiniAppContextSlot,
  PerSessionState,
  PersistedSessionState,
  ProjectState,
  SessionWriteTarget,
  ToolRendererState,
  SubagentColor,
} from './types'
export { SUBAGENT_COLOR_POOL } from './types'
export type { BrowserAnnotation } from './helpers/browser-annotation'
export type { ReplyComment } from './helpers/reply-comments'
export { DEFAULT_PROVIDER }
export const SESSIONS_PAGE_SIZE = 30
const CODEX_LAST_SELECTION_STORAGE_KEY = 'super-one.codex.last-selection.v1'
export const CODEX_REJECT_PLAN_PLACEHOLDER = 'Tell Codex what to do differently'

export const CLAUDE_INTERCEPTED_COMMANDS: Record<string, () => Promise<void>> = {
  clear: async () => {
    await useChatStore.getState().resetSession()
  },
  provider: async () => {
    useChatStore.getState().openProviderPopup()
  },
  mcp: async () => {
    useChatStore.getState().openMcpPopup()
  },
  workflows: async () => {
    useChatStore.getState().openWorkflowsPopup()
  },
  // Imported lazily: side-chat-actions reaches back into this store, and a
  // top-level import would close the cycle at module-eval time.
  side: async () => {
    const { requestSideChat } = await import('@/lib/side-chat-actions')
    await requestSideChat()
  },
}

export const CLAUDE_INTERCEPTED_COMMAND_NAMES: ReadonlySet<string> =
  new Set(Object.keys(CLAUDE_INTERCEPTED_COMMANDS))

export async function runClaudeInterceptedCommand(name: string): Promise<void> {
  const handler = CLAUDE_INTERCEPTED_COMMANDS[name]
  if (handler) await handler()
}

import { createDefaultPerSessionState, createDefaultProjectState, createSessionId, freshSubagentColorPool, getDefaultEffortForModel } from './defaults'
export { createDefaultPerSessionState, createDefaultProjectState, createSessionId, getDefaultEffortForModel } from './defaults'
export { applyEventToSession } from './event-reducer'
export { markMessageEventApplied, persistStreamingToolInput } from '@superone/chat-core'

// PerSessionState / ProjectState / ActiveSessionView are now defined in ./types
// createSessionId / createDefaultPerSessionState / getDefaultEffortForModel moved to ./defaults

export {
  _computeAcpDefaultPatch,
  _computeClaudeDefaultPatch,
  _computeCodexDefaultPatch,
  _reapplyAgentDefaultsToSessions,
  _reapplyPermissionDefaultsToUnsentSessions,
  applyDefaultModel,
  applySessionAgentDefaults,
  resolveDefaultClaudeEffort,
  resolveDefaultClaudeModel,
} from './helpers/agent-defaults'

import {
  _reapplyAgentDefaultsToSessions,
  _reapplyPermissionDefaultsToUnsentSessions,
  applyDefaultModel,
  applySessionAgentDefaults,
} from './helpers/agent-defaults'

// createDefaultProjectState moved to ./defaults

// --- Store interface ---
// ToolRendererState / ChatStore are now defined in ./types

export {
  getProject,
  getActivePerSession,
  getScopedPerSession,
  triggerPrewarm,
  schedulePrewarm,
  cancelPrewarm,
  inheritMiniAppToolsForNewSession,
  updateProjectState,
  updatePerSession,
  updateActivePerSession,
  commitPerSession,
  resolveActiveSessionId,
  resolveWriteScope,
} from './helpers/store-helpers'

import {
  getProject,
  getActivePerSession,
  getScopedPerSession,
  triggerPrewarm,
  schedulePrewarm,
  cancelPrewarm,
  inheritMiniAppToolsForNewSession,
  updateProjectState,
  updatePerSession,
  updateActivePerSession,
  commitPerSession,
  resolveActiveSessionId,
  resolveWriteScope,
} from './helpers/store-helpers'

export {
  createLocalTextUserMessage,
  getCodexCompletionEventMeta,
  getCodexContextTokens,
  getCodexPlanActionContext,
  isRunnableCodexCommand,
  pruneTransientCodexItems,
  readLastCodexSelection,
  resolveDefaultCodexSelection,
  resolveSessionCodexSelection,
  saveLastCodexSelection,
  updateCodexPlanApproval,
  type CodexRunnableCommand,
} from './helpers/codex-helpers'

import {
  createLocalTextUserMessage,
  getCodexCompletionEventMeta,
  getCodexContextTokens,
  getCodexPlanActionContext,
  isRunnableCodexCommand,
  pruneTransientCodexItems,
  resolveDefaultCodexSelection,
  resolveSessionCodexSelection,
  updateCodexPlanApproval,
  type CodexRunnableCommand,
} from './helpers/codex-helpers'

export {
  _getEffectiveSessionId,
  _isLocalCodexSessionId,
  _getSessionGitBranch,
  _getSessionCwd,
  _mergeHydratedSessionState,
  _mergePersistedMessages,
  _mergePersistedSessionState,
  _ensureSessionHydrated,
  _hydrateSessionState,
} from './helpers/persistence'

import {
  _ensureSessionHydrated,
  _getEffectiveSessionId,
  _getSessionCwd,
  _getSessionWorktreePath,
  _hydrateSessionState,
  _isLocalCodexSessionId,
  _mergeHydratedSessionState,
  _mergePersistedSessionState,
} from './helpers/persistence'

export {
  _clearDefaultPrefsCache,
  _getDefaultPermissionMode,
  _loadDefaultSessionPrefs,
  applyCachedCodexPermissionPreset,
  defaultPrefsCache,
  sandboxModeToInfo,
} from './helpers/prefs-cache'

import {
  _clearDefaultPrefsCache,
  _getDefaultPermissionMode,
  _loadDefaultSessionPrefs,
  applyCachedCodexPermissionPreset,
  defaultPrefsCache,
  sandboxModeToInfo,
} from './helpers/prefs-cache'

export function invalidateDefaultPermissionModeCache(): Promise<void> {
  _clearDefaultPrefsCache()
  return _loadDefaultSessionPrefs().then(() => _reapplyPermissionDefaultsToUnsentSessions())
}

export function invalidateDefaultClaudePreferencesCache(): Promise<void> {
  _clearDefaultPrefsCache()
  return _loadDefaultSessionPrefs().then(() => _reapplyAgentDefaultsToSessions('claude'))
}

export function invalidateDefaultCodexPreferencesCache(): Promise<void> {
  _clearDefaultPrefsCache()
  return _loadDefaultSessionPrefs().then(() => _reapplyAgentDefaultsToSessions('codex'))
}

export function invalidateDefaultAcpPreferencesCache(): Promise<void> {
  _clearDefaultPrefsCache()
  return _loadDefaultSessionPrefs().then(() => {
    _reapplyAgentDefaultsToSessions('acp-grok')
    _reapplyAgentDefaultsToSessions('acp-antigravity')
  })
}

export {
  _buildQuestionAnswerItem,
  _computeHasPendingInteraction,
  _isBusyStatus,
  _isLiveSession,
  _needsForegroundActivation,
  _parkActiveSession,
  _syncAndResumeSession,
  _truncateAtCheckpoint,
  type ChatStoreSet,
} from './helpers/lifecycle'

import {
  _buildQuestionAnswerItem,
  _computeHasPendingInteraction,
  _isBusyStatus,
  _isLiveSession,
  _needsForegroundActivation,
  _parkActiveSession,
  _syncAndResumeSession,
  _truncateAtCheckpoint,
  type ChatStoreSet,
} from './helpers/lifecycle'

import { approveCodexPlanImpl, rejectCodexPlanImpl } from './codex/plan-actions'
import { sendMessageImpl } from './helpers/send-message'
import { sendInputRequestImpl } from './helpers/input-request-send'
import { promoteDraftIfUnsent } from './helpers/draft-promote'
import {
  clearMessagesImpl,
  disconnectRemoteSessionImpl,
  ensureSessionImpl,
  focusProjectImpl,
  interruptImpl,
  resetSessionForWorktreeSwitchImpl,
  resetSessionImpl,
  setPreferredProviderImpl,
  setAcpAgentIdImpl,
  ensureAcpSlashCommandsImpl,
  hydrateAcpCatalogForSession,
} from './helpers/session-lifecycle'
import {
  answerQuestionImpl,
  cyclePermissionModeImpl,
  dismissQuestionImpl,
  respondToPermissionImpl,
  respondToPlanApprovalImpl,
  setPermissionModeImpl,
  setSandboxModeImpl,
  setSessionApiProviderIdImpl,
  togglePlanModeShortcutImpl,
} from './helpers/interaction'
import { resetLock } from './helpers/lifecycle'
import { loadStoredSession, pushSettings } from '@/lib/session-client'

// --- Store implementation ---

export function isRemoteSession(state: ChatStore, projectPath: string, sessionId: string | null | undefined): boolean {
  if (!sessionId) return false
  if (state.projectSessions[projectPath]?._sessions[sessionId]?.draftRemoteDeviceId) return true
  const lease = state.projectSessions[projectPath]?._sessions[sessionId]?._controlLease
  // No local expiry check: renewals extend `expiresAt` without a broadcast, and
  // main publishes `lease: null` itself when the lease really lapses.
  if (lease !== undefined) return !!lease && !lease.delegate?.startsWith('window:')
  const ids = state.remoteSessions[projectPath]
  return !!ids && ids.includes(sessionId)
}

export function isMountedSession(state: ChatStore, projectPath: string, sessionId: string | null | undefined): boolean {
  if (!sessionId) return false
  const ids = state.mountedSessions[projectPath]
  return !!ids && ids.includes(sessionId)
}

function addSessionToRegistry(map: Record<string, string[]>, projectPath: string, sessionId: string): Record<string, string[]> {
  const existing = map[projectPath] ?? []
  if (existing.includes(sessionId)) return map
  return { ...map, [projectPath]: [...existing, sessionId] }
}

function removeSessionFromRegistry(map: Record<string, string[]>, projectPath: string, sessionId: string): Record<string, string[]> {
  const existing = map[projectPath]
  if (!existing || !existing.includes(sessionId)) return map
  const next = existing.filter((id) => id !== sessionId)
  if (next.length === 0) {
    const { [projectPath]: _omit, ...rest } = map
    return rest
  }
  return { ...map, [projectPath]: next }
}

export const addRemoteSession = addSessionToRegistry
export const removeRemoteSession = removeSessionFromRegistry
export const addMountedSession = addSessionToRegistry
export const removeMountedSession = removeSessionFromRegistry

import type { HarnessHandler, HarnessHandlerMap } from './harness/harness-handler'
import { HARNESS_STRATEGIES } from '@/harness-ui/strategies'
import { applyAcpResources, connectAcpResources, refreshAcpModels } from './harness/acp-handler'
import { applyClaudeResources } from './harness/claude-handler'
import { applyCodexResources } from './harness/codex-handler'
import { applyOpenCodeResources } from './harness/opencode-handler'
import { applyCursorResources } from './harness/cursor-handler'
import { applyDeepseekResources } from './harness/deepseek-handler'

const harnessHandlers: HarnessHandlerMap = {
  claude: {
    connect: (opts) => window.app.connectClaude(opts?.force),
    apply: (s, r) => applyClaudeResources(s, r, applyDefaultModel),
  },
  codex: {
    connect: (opts) => window.app.connectCodex(opts?.force === true),
    apply: (s, r) => applyCodexResources(s, r, resolveSessionCodexSelection),
  },
  'acp-grok': {
    connect: (opts) => connectAcpResources(opts),
    apply: (s, r) => applyAcpResources(s, r),
  },
  'acp-antigravity': {
    connect: (opts) => connectAcpResources(opts),
    apply: (s, r) => applyAcpResources(s, r),
  },
  opencode: {
    connect: (opts) => window.app.connectOpenCode(opts?.force),
    apply: (s, r) => applyOpenCodeResources(s, r),
  },
  cursor: {
    connect: (opts) => window.app.connectCursor(opts?.force),
    apply: (s, r) => applyCursorResources(s, r),
  },
  dsh: {
    // Live catalog from the embedded dsh tree (`ctx.llm`), no disk cache (D7).
    connect: () => window.app.connectDeepseek(),
    apply: (s, r) => applyDeepseekResources(s, r),
  },
}

import { createToolSlice } from './slices/tool-slice'
import { createClaudeSlice } from './slices/claude-slice'
import { createAcpSlice } from './slices/acp-slice'
import { createCursorSlice } from './slices/cursor-slice'
import { createCodexSlice } from './slices/codex-slice'
import { createSessionSlice } from './slices/session-slice'
import { createCoreSlice } from './slices/core-slice'
import { createEventSlice } from './slices/event-slice'
import { createOpenCodeSlice } from './slices/opencode-slice'


/**
 * Bind the serialized catalog writer to one project's slice of the store.
 *
 * Kept out of `writeProjectExtraDirs` so that helper stays store-agnostic and
 * unit-testable without standing up a zustand instance.
 */
function projectDirsSink(
  projectPath: string,
  set: (updater: (s: ChatStore) => Partial<ChatStore>) => void,
): ProjectExtraDirsSink {
  return {
    commit: (dirs) => set((s) => updateProjectState(s, projectPath, () => ({ projectExtraDirs: dirs }))),
  }
}

export const useChatStore = create<ChatStore>((set, get, store) => ({
  ...createToolSlice(set, get, store),
  ...createClaudeSlice(set, get, store),
  ...createAcpSlice(set, get, store),
  ...createCursorSlice(set, get, store),
  ...createCodexSlice(set, get, store),
  ...createSessionSlice(set, get, store),
  ...createCoreSlice(set, get, store),
  ...createEventSlice(set, get, store),
  ...createOpenCodeSlice(set, get, store),

  projectSessions: {},
  activeProject: null,
  remoteSessions: {},
  mountedSessions: {},
  _previousFocusedSession: null,
  agentTitles: {},

  isOpen: false,
  corner: 'br',
  cursorApiKeyPromptOpen: false,
  harnessResources: { claude: null, codex: null, 'acp-grok': null, 'acp-antigravity': null, opencode: null, cursor: null, dsh: null },
  initializedHarnesses: new Set<HarnessId>(),
  claudeResourcesLoading: false,
  disabledSkills: [],

  setHarnessResources: (harness, resources) => {
    const handler = harnessHandlers[harness] as HarnessHandler<typeof harness>
    set((s) => handler.apply(s, resources))
  },

  initializeHarness: async (harness, opts) => {
    if (!opts?.force && get().initializedHarnesses.has(harness)) return
    set((s) => ({ initializedHarnesses: new Set([...s.initializedHarnesses, harness]) }))
    try {
      const handler = harnessHandlers[harness] as HarnessHandler<typeof harness>
      const resources = await handler.connect({ force: opts?.force })
      get().setHarnessResources(harness, resources)
      // ACP: re-pull once after main's per-launch model probe (cache-first, then refresh).
      if (isAcpProtocolHarness(harness)) {
        void refreshAcpModels().then((fresh) => {
          if (fresh) get().setHarnessResources(harness, fresh)
        })
      }
    } catch (err) {
      set((s) => {
        const next = new Set(s.initializedHarnesses)
        next.delete(harness)
        return { initializedHarnesses: next }
      })
      console.warn(`[initializeHarness:${harness}] failed:`, err)
    }
  },

  setDisabledSkills: (list: string[]) => {
    set((s) => {
      const claude = s.harnessResources.claude
      const disabledSet = new Set(list)
      const projects = { ...s.projectSessions }
      let changed = false
      for (const [path, project] of Object.entries(projects)) {
        if (!project._activeSessionId) continue
        projects[path] = {
          ...project,
          slashCommands: buildSlashCommands(
            claude?.slashCommands ?? [], claude?.skills ?? [], claude?.commands ?? [],
            project._projectSkills, project._projectCommands,
            disabledSet,
          ),
        }
        changed = true
      }
      return changed
        ? { disabledSkills: list, projectSessions: projects }
        : { disabledSkills: list }
    })
  },

  // handleAgentEvent + syncLiveSnapshots now provided by createEventSlice

  focusProject: async (projectPath, opts) => focusProjectImpl(set, get, projectPath, opts),

  ensureSession: (projectPath) => ensureSessionImpl(set, projectPath, get),

  sendMessage: async (content, segments, explicitMentions, attachments, target, options) => sendMessageImpl(set, get, content, segments, explicitMentions, attachments, target, options),

  sendInputRequest: async (requestId, values, target) => sendInputRequestImpl(set, get, requestId, values, target),
  approveCodexPlan: async () => approveCodexPlanImpl(set, get),

  rejectCodexPlan: async (feedback) => rejectCodexPlanImpl(set, get, feedback),

  disconnectRemoteSession: () => disconnectRemoteSessionImpl(set, get),

  interrupt: async (target) => interruptImpl(set, get, target),

  clearMessages: () => clearMessagesImpl(set, get),

  resetSessionForWorktreeSwitch: (projectPath, opts) => resetSessionForWorktreeSwitchImpl(set, get, projectPath, opts),

  resetSession: async () => resetSessionImpl(set, get),

  // rewindFiles / rewindCodeAndChat / rewindConversation / previewRewind
  // editQueuedMessage / deleteQueuedMessage / setDraftText / assignSubagentColor /
  // setDetailedUsage now provided by createSessionSlice

  // setSelectedModel / setSelectedEffort / setFastMode now provided by createClaudeSlice
  // setSelectedCodexModel / setSelectedCodexReasoningEffort / setSelectedCodexPermissionPreset /
  // setSelectedCodexCollaborationMode / refreshCodexModels / refreshCodexSkills now provided by createCodexSlice

  setDshPreset: async (preset, target) => {
    const { projectPath, sessionId, session } = resolveWriteScope(get(), target)
    if (!projectPath) return
    // Held per session and never persisted: once the session has an agent,
    // dsh's own durable log is authoritative and the picker reads that instead.
    set((s) => commitPerSession(s, target, () => ({ dshPreset: preset })))
    // Folded into the session's provider config on its host, which is what the
    // backend reads when it creates the dsh agent.
    if (sessionId) await patchSessionSettings(projectPath, sessionId, session, { agentPreset: preset })
  },

  setPreferredProvider: (provider, opts) => setPreferredProviderImpl(set, get, provider, opts),
  setAcpAgentId: (agentId, opts) => setAcpAgentIdImpl(set, get, agentId, opts),
  ensureAcpSlashCommands: () => ensureAcpSlashCommandsImpl(set, get),

  // addAttachment / removeAttachment / clearAttachments now provided by createCoreSlice

  respondToPermission: async (requestId, allow, alwaysAllow, reason, selectedSuggestions, decision, formAnswers, target) =>
    respondToPermissionImpl(set, get, requestId, allow, alwaysAllow, reason, selectedSuggestions, decision, formAnswers, target),
  setPermissionMode: async (mode, target) => setPermissionModeImpl(set, get, mode, target),
  answerQuestion: (requestId, answers, annotations, target) => answerQuestionImpl(set, get, requestId, answers, annotations, target),
  dismissQuestion: (requestId, target) => dismissQuestionImpl(set, get, requestId, target),
  respondToPlanApproval: (requestId, approved, feedback, postApprovalMode, target) =>
    respondToPlanApprovalImpl(set, get, requestId, approved, feedback, postApprovalMode, target),
  setSandboxMode: async (mode, target) => setSandboxModeImpl(set, get, mode, target),
  cyclePermissionMode: (target) => cyclePermissionModeImpl(get, target),
  togglePlanModeShortcut: (target) => togglePlanModeShortcutImpl(get, target),

  // dismissSlashCommandOutput / openProviderPopup / openMcpPopup now provided by createCoreSlice

  setSessionApiProviderId: async (apiProviderId, target) => setSessionApiProviderIdImpl(set, get, apiProviderId, target),

  // toggleTodos / addMention / removeMention / setMiniAppContext / clearMiniAppContext /
  // toggleMiniAppContext / addUserSelection / removeUserSelectionAt / clearUserSelections
  // now provided by createCoreSlice

  fetchSessions: async () => {
    const { activeProject } = get()
    if (!activeProject) return
    try {
      const { parseRemoteProjectKey } = await import('@superone/shared/remote-resource-key')
      const { listSessionsPage, sessionsPageHasMore } = await import('@/lib/session-list-ops')
      // Local ignores projectId (path is authoritative). Remote may use currentProjectId.
      const projectId = parseRemoteProjectKey(activeProject)
        ? useAppStore.getState().currentProjectId
        : null
      const sessions = await listSessionsPage(activeProject, {
        limit: SESSIONS_PAGE_SIZE,
        offset: 0,
        projectId,
      })
      set((s) => updateProjectState(s, activeProject, () => ({
        sessions,
        sessionsPage: 1,
        sessionsHasMore: sessionsPageHasMore(sessions, SESSIONS_PAGE_SIZE),
      })))
    } catch (err) { console.warn('[chat] fetchSessions failed:', err) }
  },

  fetchSessionsPage: async () => {
    const { activeProject } = get()
    if (!activeProject) return
    const project = getProject(get())
    if (!project.sessionsHasMore) return
    const pageToFetch = project.sessionsPage
    const offset = pageToFetch * SESSIONS_PAGE_SIZE
    try {
      const { parseRemoteProjectKey } = await import('@superone/shared/remote-resource-key')
      const { listSessionsPage, sessionsPageHasMore } = await import('@/lib/session-list-ops')
      const projectId = parseRemoteProjectKey(activeProject)
        ? useAppStore.getState().currentProjectId
        : null
      const page = await listSessionsPage(activeProject, {
        limit: SESSIONS_PAGE_SIZE,
        offset,
        projectId,
      })
      set((s) => updateProjectState(s, activeProject, (proj) => {
        if (proj.sessionsPage !== pageToFetch) return {}
        return {
          sessions: [...proj.sessions, ...page],
          sessionsPage: pageToFetch + 1,
          sessionsHasMore: sessionsPageHasMore(page, SESSIONS_PAGE_SIZE),
        }
      }))
    } catch (err) { console.warn('[chat] fetchSessionsPage failed:', err) }
  },

  switchToSession: (projectPath, sessionId) => switchToProjectSession(get, projectPath, sessionId),

  renameSession: async (sessionId, title) => {
    const { activeProject } = get()
    if (!activeProject) return
    const { renameSession } = await import('@/lib/session-client')
    await renameSession(activeProject, sessionId, title)
    set((s) => updateProjectState(s, activeProject, (proj) => ({
      sessions: proj.sessions.map((entry) =>
        entry.sessionId === sessionId ? { ...entry, title } : entry
      ),
    })))
    // Keep live title in sync when the session is open.
    set((s) => {
      const proj = s.projectSessions[activeProject]
      const sess = proj?._sessions[sessionId]
      if (!proj || !sess) return {}
      return {
        projectSessions: {
          ...s.projectSessions,
          [activeProject]: {
            ...proj,
            _sessions: { ...proj._sessions, [sessionId]: { ...sess, _title: title } },
          },
        },
      }
    })
  },

  switchSession: async (sessionId) => {
    const { activeProject } = get()
    if (!activeProject) return
    window.app?.trace?.('drafts', 'switchSession_enter', {
      activeProject,
      from: getProject(get())._activeSessionId,
      to: sessionId,
    }, sessionId)
    const project = getProject(get())
    {
      const activeSession = getActivePerSession(get())
      window.app.trace?.('session.lifecycle', 'switchSession', {
        from: project._activeSessionId,
        to: sessionId,
        fromStatus: activeSession.status,
        fromAwaitingReply: activeSession.awaitingAssistantReply,
        fromProvider: activeSession.sessionProvider,
        toInSessions: !!project._sessions[sessionId],
        knownSids: Object.keys(project._sessions),
      })
    }

    // Track the outgoing session as "previous" so Ctrl+Tab can bounce back even if it's idle.
    const prevSid = project._activeSessionId
    const remoteKey = parseRemoteProjectKey(activeProject)
    if (prevSid && prevSid !== sessionId) {
      // Leaving an unsent composer with text in it: persist as a draft before
      // the session state stops being reachable from the sidebar.
      // A remote switch paints the next session first; saving the draft must not
      // hold the old transcript on screen.
      const promote = promoteDraftIfUnsent(get(), activeProject, prevSid)
      if (remoteKey) void promote.catch((err) => console.warn('[chat] promoteDraftIfUnsent failed:', err))
      else await promote
      set((s) => ({
        ...updateProjectState(s, activeProject, () => ({ _previousSessionId: prevSid })),
        _previousFocusedSession: { projectPath: activeProject, sessionId: prevSid },
      }))
    }

    if (project.unseenCompletedSessions.has(sessionId)) {
      set((s) => clearUnseenCompleted(s, activeProject, sessionId))
    }

    // Remote node: show the session immediately, then fill it from the snapshot.
    if (remoteKey) {
      const prev = project._sessions[sessionId] ?? null
      const cached = prev?._historyHydrated === true ? prev : null
      set((s) => {
        const proj = getProject(s, activeProject)
        const current = proj._sessions[sessionId]
        const listed = proj.sessions.find((entry) => entry.sessionId === sessionId)
        const base = current ?? createDefaultPerSessionState()
        // The list already knows the branch. Painting a blank stub first made the
        // status chip flash "Local Checkout" until the snapshot arrived.
        const next = current?._historyHydrated
          ? current
          : {
              ...base,
              _historyHydrated: false,
              _gitBranch: base._gitBranch ?? listed?.gitBranch ?? null,
              _worktreePath: base._worktreePath ?? listed?.worktreePath ?? null,
            }
        return {
          projectSessions: {
            ...s.projectSessions,
            [activeProject]: {
              ...proj,
              _activeSessionId: sessionId,
              _sessions: { ...proj._sessions, [sessionId]: next },
            },
          },
        }
      })
      const painted = useChatStore.getState().projectSessions[activeProject]?._sessions[sessionId]
      const remoteCachedWorktree = cached
        ? _getSessionWorktreePath(cached)
        : _getSessionWorktreePath(painted)
      logWorktreeWrite('switchSession.remoteCached', {
        projectPath: activeProject,
        sessionId,
        before: useAppStore.getState().getWorktreeState(activeProject).activePath,
        after: remoteCachedWorktree,
        unsent: isUnsentSession(cached ?? undefined),
      })
      useAppStore.getState().setActiveWorktree(activeProject, remoteCachedWorktree)
      // The first turn and its error belong to this window until the node creates a session.
      if (painted?.firstSendDraft && !painted.hostSessionOwned) return
      const { hydrateRemoteSession, followRemoteSessionEvents, keepRendererOwnedState } = await import('@/lib/remote-session-ops')
      const result = await hydrateRemoteSession(
        activeProject,
        sessionId,
        prev,
        { adoptSession: true },
      ).catch(error => {
        if (hasFailedFirstSend(painted)) return null
        throw error
      })
      if (!result) return
      const { hydrated, snap } = result
      // Keep the composer typed into during the awaits above.
      // A later switch owns _activeSessionId; this hydrate must not steal it back.
      let applied = hydrated
      let stillActive = true
      set((s) => {
        const proj = getProject(s, activeProject)
        const current = proj._sessions[sessionId]
        // First-send creation can adopt the host id while this request is in flight.
        if (!current) {
          stillActive = false
          return {}
        }
        applied = keepRendererOwnedState(current, hydrated, prev)
        stillActive = proj._activeSessionId === sessionId
        return {
          projectSessions: {
            ...s.projectSessions,
            [activeProject]: {
              ...proj,
              ...(stillActive ? { _activeSessionId: sessionId } : {}),
              _sessions: { ...proj._sessions, [sessionId]: applied },
            },
          },
        }
      })
      if (!stillActive) return
      const remoteWorktree = _getSessionWorktreePath(applied)
      logWorktreeWrite('switchSession.remoteHydrated', {
        projectPath: activeProject,
        sessionId,
        before: useAppStore.getState().getWorktreeState(activeProject).activePath,
        after: remoteWorktree,
        unsent: isUnsentSession(applied),
      })
      useAppStore.getState().setActiveWorktree(activeProject, remoteWorktree)
      // Local parity: open a live session → keep agent:event flowing (Session resume).
      // Pass the node snapshot: a turn (or pending permission) that started while
      // this tab was closed is only visible there, not in the merged state.
      followRemoteSessionEvents(activeProject, sessionId, applied, snap)
      // Same as Case A: the read-only composer hides the turn's pending prompts, so the node stops it.
      if (applied._worktreeRemoved && _isBusyStatus(applied.status)) void callSession(activeProject, sessionId, 'session.reportWorktreeRemoved', {}).catch((err) => console.warn('[switchSession] reportWorktreeRemoved failed:', err))
      return
    }

    // Case A: Session already in _sessions (background streaming or parked)
    if (project._sessions[sessionId]) {
      const activeSession = getActivePerSession(get())
      if (_isBusyStatus(activeSession.status) || activeSession.awaitingAssistantReply) {
        await _parkActiveSession(activeProject, project._activeSessionId)
      }

      const cachedTarget = project._sessions[sessionId]
      const worktreeMissing =
        !!cachedTarget._worktreePath &&
        !cachedTarget._worktreeRemoved &&
        !(await window.app.worktreeExists(cachedTarget._worktreePath, activeProject))
      // The read-only composer hides pending prompts; main must stop the turn
      // that is waiting on them, or they stay pending in the sidebar.
      if (worktreeMissing) void callSession(activeProject, sessionId, 'session.reportWorktreeRemoved', {}).catch((err) => console.warn('[switchSession] reportWorktreeRemoved failed:', err))

      set((s) => {
        const proj = getProject(s, activeProject)
        const targetSession = proj._sessions[sessionId]
        const nextCwd = worktreeMissing ? activeProject : _getSessionCwd(activeProject, targetSession)
        const cwdPatched: PerSessionState = worktreeMissing
          ? { ...targetSession, _worktreeRemoved: true, cwd: activeProject }
          : targetSession.cwd === nextCwd
            ? targetSession
            : { ...targetSession, cwd: nextCwd }
        // An explicit history selection must not trust a provider-less empty cache.
        // This state can be produced by an earlier load that raced the first DB save;
        // mark it pending so Case A retries the persisted transcript below.
        // Also force rehydrate for legacy codex_local_* keys cached under the wrong provider.
        const providerMismatched = _isLocalCodexSessionId(sessionId)
          && cwdPatched.sessionProvider !== null
          && cwdPatched.sessionProvider !== 'codex'
        const providerMissingOrMismatched = !cwdPatched.sessionProvider || providerMismatched
        const patched = providerMissingOrMismatched
          && cwdPatched.messages.length === 0
          && cwdPatched._historyHydrated
          ? {
              ...cwdPatched,
              ...(providerMismatched ? { sessionProvider: null } : {}),
              _historyHydrated: false,
            }
          : cwdPatched
        return {
          projectSessions: {
            ...s.projectSessions,
            [activeProject]: {
              ...proj,
              _activeSessionId: sessionId,
              _sessions: patched === targetSession
                ? proj._sessions
                : { ...proj._sessions, [sessionId]: patched },
            },
          },
        }
      })

      let targetSession = get().projectSessions[activeProject]!._sessions[sessionId]

      if (!targetSession._historyHydrated) {
        const hydrated = await _ensureSessionHydrated(activeProject, sessionId, targetSession)
        if (hydrated) {
          set((s) => {
            const proj = s.projectSessions[activeProject]
            const currentSession = proj?._sessions[sessionId]
            if (!proj || !currentSession) return {}
            const merged = currentSession === targetSession
              ? hydrated
              : _mergeHydratedSessionState(currentSession, hydrated)
            return {
              projectSessions: {
                ...s.projectSessions,
                [activeProject]: {
                  ...proj,
                  _sessions: { ...proj._sessions, [sessionId]: merged },
                },
              },
            }
          })
          targetSession = get().projectSessions[activeProject]!._sessions[sessionId] ?? hydrated
        }
      }

      const runtimeSession = targetSession

      window.app.trace?.('agent.store', 'switchSession:A', {
        sessionId,
        _worktreePath: targetSession._worktreePath,
        _gitBranch: targetSession._gitBranch,
        _worktreeRemoved: targetSession._worktreeRemoved,
      })
      const caseWorktree = _getSessionWorktreePath(targetSession)
      logWorktreeWrite('switchSession.caseA', {
        projectPath: activeProject,
        sessionId,
        before: useAppStore.getState().getWorktreeState(activeProject).activePath,
        after: caseWorktree,
        unsent: isUnsentSession(targetSession),
      })
      useAppStore.getState().setActiveWorktree(activeProject, caseWorktree)

      // Unsent drafts already carry the user's harness/model/effort. Re-applying
      // catalog defaults here is what made "open draft" look like a fresh session
      // with only the text restored.
      const isParkedDraft = targetSession.messages.length === 0 && !!targetSession.draftText.trim()
      if (!isParkedDraft) {
        const defaultsPatch = applySessionAgentDefaults(
          targetSession,
          getProject(get(), activeProject),
          get().harnessResources.claude?.models ?? [],
        )
        if (Object.keys(defaultsPatch).length > 0) {
          window.app?.trace?.('drafts', 'switchSession_defaults', {
            sessionId,
            sessionProvider: targetSession.sessionProvider,
            preferredProvider: targetSession.preferredProvider,
            selectedModel: targetSession.selectedModel,
            defaultsPatch,
          }, sessionId)
          set((s) => updatePerSession(s, activeProject, sessionId, () => defaultsPatch))
        }
      } else {
        window.app?.trace?.('drafts', 'switchSession_skip_defaults', {
          sessionId,
          sessionProvider: targetSession.sessionProvider,
          preferredProvider: targetSession.preferredProvider,
          selectedModel: targetSession.selectedModel,
        }, sessionId)
      }
      // Mini-window / multi-window: live sync may leave acpModels empty until catalog hydrate.
      hydrateAcpCatalogForSession(set, get, activeProject, sessionId)

      try {
        await _syncAndResumeSession(activeProject, sessionId, set, _getSessionCwd(activeProject, runtimeSession))
      } catch (err) {
        console.warn('[chat] activateSession failed:', err)
      }
      return
    }

    // Case B: Load from DB
    let savedMessages: ChatMessage[] = []
    let savedCost = 0
    let savedTokens = 0
    let savedGitBranch: string | null = null
    let savedWorktreePath: string | undefined
    let savedProvider: string | null = null
    let savedApiProviderId: string | null = null
    let savedAcpAgentId: string | null = null
    let savedOpenCodeAgentId: string | null = null
    let savedTitle: string | null = null
    let savedState: PersistedSessionState | null = null
    try {
      const saved = await loadStoredSession(activeProject, sessionId)
      if (saved) {
        savedState = saved
        savedMessages = saved.messages
        savedCost = saved.totalCostUsd
        savedTokens = saved.contextTokens
        savedGitBranch = saved.gitBranch
        savedProvider = saved.provider
        savedWorktreePath = saved.worktreePath ?? undefined
        savedApiProviderId = saved.apiProviderId ?? null
        savedAcpAgentId = saved.acpAgentId ?? null
        savedOpenCodeAgentId = saved.messages.findLast((message) => message.role === 'assistant')?.metadata?.agent ?? null
        savedTitle = saved.title ?? null
      }
    } catch (err) { console.warn('[chat] loadStoredSession failed:', err) }

    const restoredProvider: ChatProvider = resolveLegacyHarnessId(savedProvider, { acpAgentId: savedAcpAgentId }) ?? DEFAULT_PROVIDER

    const freshProject = getProject(get())
    const freshActiveSession = getActivePerSession(get())
    if (_isBusyStatus(freshActiveSession.status)) {
      await _parkActiveSession(activeProject, freshProject._activeSessionId)
    }

    const defaultPermissionMode = await _getDefaultPermissionMode(restoredProvider, savedAcpAgentId)
    const baseSession: PerSessionState = {
      ...applyCachedCodexPermissionPreset(createDefaultPerSessionState()),
      permissionMode: defaultPermissionMode,
      cwd: _getSessionCwd(activeProject, { _worktreePath: savedWorktreePath ?? null, _worktreeRemoved: false }),
    }
    // ONE restore path. Everything derived from the persisted row + its messages
    // (messages, cost, tokens, title, model/effort, codex usage + todo list,
    // videoGenStatuses, …) is owned by _mergePersistedSessionState, shared with the
    // lazy-hydration path in Case A. Building this object by hand is what let the
    // two paths drift field by field. Only fields this call site alone can know
    // stay below: the provider fallback and the provider-gated agent ids.
    const restoredSession: PerSessionState = savedState
      ? {
          ..._mergePersistedSessionState(baseSession, savedState),
          preferredProvider: restoredProvider,
          sessionProvider: restoredProvider,
          acpAgentId: isAcpProtocolHarness(restoredProvider)
            ? (savedAcpAgentId ?? acpAgentIdForHarness(restoredProvider))
            : null,
          openCodeAgentId: restoredProvider === 'opencode'
            ? savedOpenCodeAgentId
            : null,
        }
      : {
          ...baseSession,
          preferredProvider: restoredProvider,
          sessionProvider: restoredProvider,
          _historyHydrated: true,
        }
    const restoreStrategy = HARNESS_STRATEGIES[restoredProvider]
    const claudeModels = get().harnessResources.claude?.models ?? []
    Object.assign(restoredSession, restoreStrategy.restore
      ? restoreStrategy.restore(restoredSession, { state: get(), project: freshProject, claudeModels })
      : restoreStrategy.missingDefaults(restoredSession, freshProject, claudeModels))

    set((s) => {
      const proj = getProject(s, activeProject)
      return {
        projectSessions: {
          ...s.projectSessions,
          [activeProject]: {
            ...proj,
            _activeSessionId: sessionId,
            _sessions: { ...proj._sessions, [sessionId]: restoredSession },
          },
        },
      }
    })

    window.app.trace?.('agent.store', 'switchSession:B', {
      sessionId,
      savedWorktreePath,
      savedGitBranch,
    })
    logWorktreeWrite('switchSession.savedWorktreePath', {
      projectPath: activeProject,
      sessionId,
      before: useAppStore.getState().getWorktreeState(activeProject).activePath,
      after: savedWorktreePath ?? null,
      unsent: savedMessages.length === 0,
    })
    if (savedWorktreePath) {
      useAppStore.getState().setActiveWorktree(activeProject, savedWorktreePath)
    } else {
      useAppStore.getState().setActiveWorktree(activeProject, null)
    }

    try {
      await _syncAndResumeSession(activeProject, sessionId, set, _getSessionCwd(activeProject, getProject(get())._sessions[sessionId]))
    } catch (err) {
      console.warn('[chat] activateSession failed:', err)
    }
    if (isAcpProtocolHarness(restoredProvider)) {
      hydrateAcpCatalogForSession(set, get, activeProject, sessionId)
      triggerPrewarm(get(), activeProject)
    }
  },

  mountSession: async (projectPath, sessionId) => {
    set((s) => ({ mountedSessions: addMountedSession(s.mountedSessions, projectPath, sessionId) }))
    if (!get().projectSessions[projectPath]?._sessions[sessionId]) {
      set((s) => {
        const proj = s.projectSessions[projectPath] ?? createDefaultProjectState()
        if (proj._sessions[sessionId]) return {}
        return {
          projectSessions: {
            ...s.projectSessions,
            [projectPath]: {
              ...proj,
              _sessions: { ...proj._sessions, [sessionId]: { ...applyCachedCodexPermissionPreset(createDefaultPerSessionState()), _historyHydrated: false } },
            },
          },
        }
      })
    }
    const sess = get().projectSessions[projectPath]?._sessions[sessionId]
    if (sess && !sess._historyHydrated) {
      _hydrateSessionState(set, projectPath, sessionId)
    } else if (sess && sess._title == null) {
      // Sessions hydrated via the live-message path are marked _historyHydrated
      // without ever loading the persisted title, so back-fill it from the DB
      // here — otherwise a mosaic tile would fall back to the first message while
      // the sidebar list shows the saved title.
      void loadStoredSession(projectPath, sessionId).then((saved) => {
        const title = saved?.title ?? null
        if (!title) return
        set((s) => {
          const proj = s.projectSessions[projectPath]
          const cur = proj?._sessions[sessionId]
          if (!proj || !cur || cur._title != null) return {}
          return { projectSessions: { ...s.projectSessions, [projectPath]: { ...proj, _sessions: { ...proj._sessions, [sessionId]: { ...cur, _title: title } } } } }
        })
      }).catch((err) => console.warn('[mountSession] title back-fill failed:', err))
    }
    if (sess && isAcpProtocolHarness(resolveProvider(sess)) && sess.acpModels.length === 0) {
      hydrateAcpCatalogForSession(set, get, projectPath, sessionId)
    }
  },

  unmountSession: (projectPath, sessionId) => {
    set((s) => ({ mountedSessions: removeMountedSession(s.mountedSessions, projectPath, sessionId) }))
  },

  refreshProjectExtraDirs: async (projectPath) => {
    const key = projectPath ?? get().activeProject
    if (!key) return
    const dirs = await readProjectExtraDirs(key)
    if (!dirs) return
    set((s) => updateProjectState(s, key, () => ({ projectExtraDirs: dirs })))
  },

  addDir: (path, scope, target) => {
    const projectPath = target?.projectPath ?? get().activeProject
    if (!projectPath) return
    if (scope === 'session') {
      set((s) => {
        const sess = getScopedPerSession(s, target)
        const proj = getProject(s, projectPath)
        // Already a workspace folder → nothing to add at session scope.
        if (sess.additionalDirs.includes(path) || proj.projectExtraDirs.includes(path)) return {}
        return commitPerSession(s, target, () => ({
          additionalDirs: [...sess.additionalDirs, path],
          additionalDirsDirty: true,
        }))
      })
      return
    }
    // Project scope is the SuperOne project record — no harness config file is
    // touched, so one folder serves claude, codex and ACP alike.
    const proj = getProject(get(), projectPath)
    if (proj.projectExtraDirs.includes(path)) return
    void writeProjectExtraDirs(
      projectPath,
      [...proj.projectExtraDirs, path],
      { addExtraDirs: [path] },
      projectDirsSink(projectPath, set),
    )
  },

  removeDir: (path, scope, target) => {
    const projectPath = target?.projectPath ?? get().activeProject
    if (!projectPath) return
    if (scope === 'session') {
      set((s) => commitPerSession(s, target, (sess) => ({
        additionalDirs: sess.additionalDirs.filter((d) => d !== path),
        additionalDirsDirty: true,
      })))
      return
    }
    const proj = getProject(get(), projectPath)
    if (!proj.projectExtraDirs.includes(path)) return
    void writeProjectExtraDirs(
      projectPath,
      proj.projectExtraDirs.filter((d) => d !== path),
      { removeExtraDirs: [path] },
      projectDirsSink(projectPath, set),
    )
  },

  // setShowDirManager / setShowReviewPanel now provided by createCoreSlice

  startCodexReview: (target) => {
    const { activeProject } = get()
    if (!activeProject) return
    set((s) => updateProjectState(s, activeProject, () => ({ showReviewPanel: false })))
    let command: string
    if (target.type === 'uncommittedChanges') command = '/review'
    else if (target.type === 'baseBranch') command = `/review branch ${target.branch}`
    else command = `/review commit ${target.sha}`
    get().sendMessage(command)
  },
}))

registerWorktreeSessionReader(() => useChatStore.getState())

export {
  useActiveSession,
  getActiveSessionView,
  useIsRemoteLocked,
  useSessionRemoteController,
  useRemoteControlReleased,
  useSessionControlHolder,
  useBashOutput,
  selectClaudeResources,
  selectCodexResources,
  selectClaudeModels,
  selectCodexModels,
  selectCursorModels,
  selectCodexPrompts,
  selectActiveCodexSkills,
  selectActiveCursorSlashItems,
  selectClaudeAccount,
  selectClaudeSlashCommands,
  selectClaudeSkills,
  selectClaudeCommands,
  selectClaudeAgents,
  selectClaudeOutputStyles,
} from './selectors'

export { selectOpenCodeAgents, selectOpenCodeCommands } from './opencode-selectors'

export { SessionScopeProvider, useSessionScope, markPaneTouched, lastTouchedPane, _resetLastTouchedPane, type SessionScope } from './session-scope'
export { useScopedSessionActions } from './use-scoped-session-actions'

const pendingScopedSessionMetadata = new Set<string>()

function _hydrateScopedSessionMetadata(projectPath: string, sessionId: string): void {
  if (typeof window === 'undefined' || typeof window.environment?.getSession !== 'function') return
  const key = `${projectPath}\0${sessionId}`
  if (pendingScopedSessionMetadata.has(key)) return
  pendingScopedSessionMetadata.add(key)
  void Promise.resolve(
    window.environment.getSession(connectionIdForProjectKey(projectPath), sessionId, { includeTranscript: false }),
  )
    .then((raw) => {
      const entry = mapEnvironmentSessionRecord(raw, sessionId)
      if (!entry) return
      useChatStore.setState((s) => {
        const proj = s.projectSessions[projectPath]
        if (!proj || proj.sessions.some((existing) => existing.sessionId === sessionId)) return {}
        return {
          projectSessions: {
            ...s.projectSessions,
            [projectPath]: {
              ...proj,
              sessions: [...proj.sessions, entry],
            },
          },
        }
      })
    })
    .catch((err) => console.warn('[scopedSessionMetadata] failed:', err))
    .finally(() => {
      pendingScopedSessionMetadata.delete(key)
    })
}

export function hydrateScopedSession(projectPath: string, sessionId: string): void {
  const state = useChatStore.getState()
  const existingProj = state.projectSessions[projectPath]
  const existingSess = existingProj?._sessions[sessionId]
  const hasSessionEntry = existingProj?.sessions.some((entry) => entry.sessionId === sessionId) ?? false
  if (!existingSess) {
    useChatStore.setState((s) => {
      const proj = s.projectSessions[projectPath] ?? createDefaultProjectState()
      if (proj._sessions[sessionId]) return {}
      const stub = createDefaultPerSessionState()
      stub.cwd = projectPath
      stub._historyHydrated = false
      return {
        projectSessions: {
          ...s.projectSessions,
          [projectPath]: {
            ...proj,
            _sessions: { ...proj._sessions, [sessionId]: stub },
          },
        },
      }
    })
  }
  if (!existingSess?._historyHydrated) {
    _hydrateSessionState(useChatStore.setState, projectPath, sessionId)
  }
  if (!hasSessionEntry) {
    _hydrateScopedSessionMetadata(projectPath, sessionId)
  }
}

export {
  type CodexCommand,
  accumulateCodexFooterTokens,
  findLatestCodexUsage,
  formatCodexLoginStart,
  getLatestCodexThreadId,
  parseCodexCommand,
  removeCodexItem,
  resolveCodexModelSelection,
  resolveCodexReasoningEffort,
} from './helpers/codex-helpers'

export {
  applyDelta,
  extractSessionTitle,
  mergeMessagesByMaxSeq,
} from './helpers/event-helpers'
