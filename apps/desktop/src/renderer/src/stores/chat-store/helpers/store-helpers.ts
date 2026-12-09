import type { AgentPrewarmHint, ModelOption } from '@superone/shared/agent-types'
import { HARNESS_STRATEGIES } from '@/harness-ui/strategies'
import { createDefaultPerSessionState, createDefaultProjectState } from '../defaults'
import type { ChatStore, PerSessionState, ProjectState, SessionWriteTarget } from '../types'
import { applyCachedCodexPermissionPreset } from './prefs-cache'
import { resolveProvider } from './provider-routing'
import { isUnsentSession, sessionDirectoryHint } from './session-liveness'
import { logWorktreeWrite } from '@superone/shared/session-worktree-log'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'

export function getProject(state: ChatStore, projectPath?: string | null): ProjectState {
  const key = projectPath ?? state.activeProject
  if (!key) return createDefaultProjectState()
  return state.projectSessions[key] ?? createDefaultProjectState()
}

/** Claude catalog for a project: the node's for a remote project, else this desktop's cache. */
export function projectClaudeModels(state: ChatStore, projectPath: string): ModelOption[] {
  return parseRemoteProjectKey(projectPath)
    ? (getProject(state, projectPath).claudeModels ?? [])
    : (state.harnessResources.claude?.models ?? [])
}

export function getActivePerSession(state: ChatStore, projectPath?: string | null): PerSessionState {
  const proj = getProject(state, projectPath)
  const key = projectPath ?? state.activeProject ?? ''
  if (!proj._activeSessionId) return applyCachedCodexPermissionPreset(key, createDefaultPerSessionState())
  return proj._sessions[proj._activeSessionId] ?? applyCachedCodexPermissionPreset(key, createDefaultPerSessionState())
}

/**
 * The half of the directory set this client owns — now just the session's own
 * `/add-dir` entries.
 *
 * Project workspace folders are deliberately excluded: `Session` unions those
 * in from its own authoritative read, on both `send` and `prewarm`. Echoing
 * them here would bake them into caller scope, and a later removal from Edit
 * Project could then never revoke access.
 */
export function mergeCallerScopedDirs(
  _project: ProjectState,
  session: PerSessionState,
): string[] {
  return [...new Set(session.additionalDirs)]
}

export function triggerPrewarm(state: ChatStore, projectPath?: string | null): void {
  const key = projectPath ?? state.activeProject
  if (!key) return
  if (parseRemoteProjectKey(key)) return
  const session = getActivePerSession(state, key)
  // Its host must create it on first send to hand over the old session's channels.
  if (session.continuesFrom) return
  const provider = resolveProvider(session)
  if (typeof window.agent?.prewarm !== 'function') return
  const dirs = mergeCallerScopedDirs(getProject(state, key), session)
  const project = getProject(state, key)
  const hint: AgentPrewarmHint = {
    provider,
    ...HARNESS_STRATEGIES[provider].prewarmHint(session),
    additionalDirs: dirs.length > 0 ? dirs : undefined,
    sessionId: project._activeSessionId ?? undefined,
    worktreePath: sessionDirectoryHint(session, key),
  }
  logWorktreeWrite('triggerPrewarm', {
    projectPath: key,
    sessionId: project._activeSessionId,
    before: session._worktreePath,
    after: hint.worktreePath ?? null,
    unsent: isUnsentSession(session),
  })
  void window.agent.prewarm(key, hint).catch(() => {})
}

const PREWARM_START_DELAY_MS = 10_000
const PREWARM_KEEPALIVE_INTERVAL_MS = 30_000
const _prewarmStartTimers = new Map<string, ReturnType<typeof setTimeout>>()
const _prewarmLastSentByKey = new Map<string, number>()

export function schedulePrewarm(getState: () => ChatStore, projectPath?: string | null): void {
  const key = projectPath ?? getState().activeProject
  if (!key) return
  const now = Date.now()
  const last = _prewarmLastSentByKey.get(key) ?? 0
  if (last > 0) {
    if (now - last < PREWARM_KEEPALIVE_INTERVAL_MS) return
    _prewarmLastSentByKey.set(key, now)
    triggerPrewarm(getState(), key)
    return
  }
  if (_prewarmStartTimers.has(key)) return
  const timer = setTimeout(() => {
    _prewarmStartTimers.delete(key)
    const state = getState()
    if (getActivePerSession(state, key).draftText.length === 0) return
    _prewarmLastSentByKey.set(key, Date.now())
    triggerPrewarm(state, key)
  }, PREWARM_START_DELAY_MS)
  _prewarmStartTimers.set(key, timer)
}

export function cancelPrewarm(projectPath?: string | null): void {
  if (!projectPath) {
    for (const timer of _prewarmStartTimers.values()) clearTimeout(timer)
    _prewarmStartTimers.clear()
    _prewarmLastSentByKey.clear()
    return
  }
  const timer = _prewarmStartTimers.get(projectPath)
  if (timer) {
    clearTimeout(timer)
    _prewarmStartTimers.delete(projectPath)
  }
  _prewarmLastSentByKey.delete(projectPath)
}

export async function inheritMiniAppToolsForNewSession(
  projectPath: string,
  previousSid: string | null | undefined,
): Promise<void> {
  if (typeof window === 'undefined' || !window.miniapp?.authorize) return
  if (!previousSid) return
  const [{ useMiniAppStore }, { useChatStore }] = await Promise.all([
    import('../../miniapp'),
    import('../index'),
  ])
  const newSid = useChatStore.getState().projectSessions[projectPath]?._activeSessionId
  if (!newSid || newSid === previousSid) return
  const inherited = Object.values(useMiniAppStore.getState().openApps)
    .filter((a) => a.projectDir === projectPath && a.holderSessions.has(previousSid))
  if (inherited.length === 0) return
  const appIds = inherited.map((a) => a.entry.id)
  window.app.trace?.('miniapp.session', 'inherit-tools', { projectPath, previousSid, newSid, appIds })
  try {
    await window.miniapp.authorize(appIds, projectPath, newSid)
    useMiniAppStore.setState((s) => {
      const nextOpen = { ...s.openApps }
      for (const [key, val] of Object.entries(s.openApps)) {
        if (val.projectDir === projectPath && appIds.includes(val.entry.id)) {
          nextOpen[key] = { ...val, holderSessions: new Set([...val.holderSessions, newSid]) }
        }
      }
      return { openApps: nextOpen }
    })
  } catch (err) {
    console.error('[inheritMiniAppToolsForNewSession] authorize failed:', err)
  }
}

export function updateProjectState(
  state: ChatStore,
  projectPath: string,
  updater: (p: ProjectState) => Partial<ProjectState>,
): Partial<ChatStore> {
  const project = state.projectSessions[projectPath] ?? createDefaultProjectState()
  const updates = updater(project)
  return {
    projectSessions: {
      ...state.projectSessions,
      [projectPath]: { ...project, ...updates },
    },
  }
}

export function updatePerSession(
  state: ChatStore,
  projectPath: string,
  sessionId: string,
  updater: (s: PerSessionState) => Partial<PerSessionState>,
): Partial<ChatStore> {
  const project = state.projectSessions[projectPath] ?? createDefaultProjectState()
  const session = project._sessions[sessionId] ?? applyCachedCodexPermissionPreset(projectPath, createDefaultPerSessionState())
  const updates = updater(session)
  return {
    projectSessions: {
      ...state.projectSessions,
      [projectPath]: {
        ...project,
        _sessions: {
          ...project._sessions,
          [sessionId]: { ...session, ...updates },
        },
      },
    },
  }
}

export function updateActivePerSession(
  state: ChatStore,
  updater: (s: PerSessionState) => Partial<PerSessionState>,
): Partial<ChatStore> {
  const key = state.activeProject
  if (!key) return {}
  const project = state.projectSessions[key] ?? createDefaultProjectState()
  const sid = project._activeSessionId
  if (!sid) return {}
  return updatePerSession(state, key, sid, updater)
}

/** The project holding a session id in this window's store, if loaded here. */
export function findSessionTarget(
  state: Pick<ChatStore, 'projectSessions'>, sessionId: string, acceptsProject?: (projectPath: string) => boolean,
): SessionWriteTarget | null {
  for (const [projectPath, project] of Object.entries(state.projectSessions)) {
    if (project._sessions[sessionId] && (!acceptsProject || acceptsProject(projectPath))) return { projectPath, sessionId }
  }
  return null
}

export function resolveActiveSessionId(project: ProjectState): string | null {
  return project._activeSessionId ?? null
}

export function getScopedPerSession(state: ChatStore, target?: SessionWriteTarget): PerSessionState {
  if (!target) return getActivePerSession(state)
  const project = state.projectSessions[target.projectPath]
  return project?._sessions[target.sessionId] ?? applyCachedCodexPermissionPreset(target.projectPath, createDefaultPerSessionState())
}

export function commitPerSession(
  state: ChatStore,
  target: SessionWriteTarget | undefined,
  updater: (s: PerSessionState) => Partial<PerSessionState>,
): Partial<ChatStore> {
  if (target) return updatePerSession(state, target.projectPath, target.sessionId, updater)
  return updateActivePerSession(state, updater)
}

/**
 * Where a per-session write lands, resolved once for both the store patch and
 * the environment call that mirrors it into the host.
 *
 * `target` is the pane's `SessionScope` (a mosaic pane, or the side chat docked
 * in the activity panel). Without one the write is the project's active session,
 * which is what an unscoped call has always meant.
 *
 */
export function resolveWriteScope(
  state: ChatStore,
  target?: SessionWriteTarget,
): {
  projectPath: string | null
  sessionId: string | null
  session: PerSessionState
} {
  const projectPath = target?.projectPath ?? state.activeProject
  const project = projectPath ? state.projectSessions[projectPath] : undefined
  const sessionId = target?.sessionId ?? project?._activeSessionId ?? null
  return {
    projectPath,
    sessionId,
    session: getScopedPerSession(state, target),
  }
}
