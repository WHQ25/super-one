import { DEFAULT_PROVIDER } from '@superone/chat-core'
import { acpAgentIdForHarness, isAcpProtocolHarness, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import type { ChatMessage } from '@superone/shared/agent-types'
import { HARNESS_STRATEGIES } from '@/harness-ui/strategies'
import { loadStoredSession } from '@/lib/session-client'
import { createDefaultPerSessionState } from '../defaults'
import type { ChatProvider, ChatStore, PerSessionState, PersistedSessionState, ProjectState } from '../types'
import { _getSessionCwd, _mergePersistedSessionState } from './persistence'
import { _getDefaultPermissionMode, applyCachedCodexPermissionPreset } from './prefs-cache'
import { getProject, projectClaudeModels } from './store-helpers'

export interface ColdSessionRestoreResult {
  restoredSession: PerSessionState
  restoredProvider: ChatProvider
  savedWorktreePath: string | undefined
  savedGitBranch: string | null
  savedMessages: ChatMessage[]
}

export function prepareRemoteSessionStub(project: ProjectState, sessionId: string): PerSessionState {
  const current = project._sessions[sessionId]
  const listed = project.sessions.find((entry) => entry.sessionId === sessionId)
  const base = current ?? createDefaultPerSessionState()
  return current?._historyHydrated
    ? current
    : {
        ...base,
        _historyHydrated: false,
        _gitBranch: base._gitBranch ?? listed?.gitBranch ?? null,
        _worktreePath: base._worktreePath ?? listed?.worktreePath ?? null,
      }
}

export async function restoreColdLocalSession(
  get: () => ChatStore,
  projectPath: string,
  sessionId: string,
  onBeforeBuild?: () => Promise<void>,
): Promise<ColdSessionRestoreResult> {
  let savedMessages: ChatMessage[] = []
  let savedGitBranch: string | null = null
  let savedWorktreePath: string | undefined
  let savedProvider: string | null = null
  let savedAcpAgentId: string | null = null
  let savedOpenCodeAgentId: string | null = null
  let savedState: PersistedSessionState | null = null
  try {
    const saved = await loadStoredSession(projectPath, sessionId)
    if (saved) {
      savedState = saved
      savedMessages = saved.messages
      savedGitBranch = saved.gitBranch
      savedProvider = saved.provider
      savedWorktreePath = saved.worktreePath ?? undefined
      savedAcpAgentId = saved.acpAgentId ?? null
      savedOpenCodeAgentId = saved.messages.findLast((message) => message.role === 'assistant')?.metadata?.agent ?? null
    }
  } catch (err) {
    console.warn('[chat] loadStoredSession failed:', err)
  }

  const restoredProvider: ChatProvider = resolveLegacyHarnessId(savedProvider, { acpAgentId: savedAcpAgentId }) ?? DEFAULT_PROVIDER

  if (onBeforeBuild) await onBeforeBuild()

  const freshProject = getProject(get(), projectPath)
  const defaultPermissionMode = await _getDefaultPermissionMode(projectPath, restoredProvider, savedAcpAgentId)
  const baseSession: PerSessionState = {
    ...applyCachedCodexPermissionPreset(projectPath, createDefaultPerSessionState()),
    permissionMode: defaultPermissionMode,
    cwd: _getSessionCwd(projectPath, { _worktreePath: savedWorktreePath ?? null, _worktreeRemoved: false }),
  }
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
  const claudeModels = projectClaudeModels(get(), projectPath)
  Object.assign(restoredSession, restoreStrategy.restore
    ? restoreStrategy.restore(restoredSession, { state: get(), projectPath, project: freshProject, claudeModels })
    : restoreStrategy.missingDefaults(restoredSession, freshProject, claudeModels, projectPath))

  return {
    restoredSession,
    restoredProvider,
    savedWorktreePath,
    savedGitBranch,
    savedMessages,
  }
}
