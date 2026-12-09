import type { AcpResources, EffortLevel, HarnessId, ModelOption, SandboxInfo } from '@superone/shared/agent-types'
import type { NodeAgentSettings } from '@superone/shared/environment'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { createDefaultProjectState, getDefaultEffortForModel } from '../defaults'
import { HARNESS_STRATEGIES } from '@/harness-ui/strategies'
import { getCachedAcpCatalog, sessionPatchFromAcpCatalog, sessionUsesAcpHarness } from '../harness/acp-handler'
import { resolveDefaultCodexSelection, useChatStore } from '../index'
import type { PerSessionState, ProjectState } from '../types'
import { cacheNodePrefs, nodePrefsFor, nodePrefsLoaded, nodeSessionDefaults, prefsFor, sandboxModeToInfo, seededPermissionMode, sessionDefaultsFor, type NodePrefs } from './prefs-cache'
import { isClaudeHarness } from '@/harness-ui/claude/is-claude-harness'
import { resolveProvider } from './provider-routing'
import { isUnhostedSession, isUnsentSession } from './session-liveness'
import { projectClaudeModels } from './store-helpers'

export function resolveDefaultClaudeModel(projectKey: string, models: ModelOption[]): ModelOption | undefined {
  const preferredId = prefsFor(projectKey).claudeSelection?.modelId
  if (preferredId) {
    const match = models.find((m) => m.id === preferredId)
    if (match) return match
  }
  return models[0]
}

export function resolveDefaultClaudeEffort(projectKey: string, model: ModelOption | undefined): EffortLevel | undefined {
  const preferredEffort = prefsFor(projectKey).claudeSelection?.effort
  const supported = model?.supportedEffortLevels
  if (preferredEffort && supported?.includes(preferredEffort)) {
    return preferredEffort
  }
  return getDefaultEffortForModel(model)
}

export function applyDefaultModel(projectKey: string, session: PerSessionState, models: ModelOption[]): void {
  const defaultModel = resolveDefaultClaudeModel(projectKey, models)
  if (defaultModel) {
    session.selectedModel = defaultModel.id
    const effort = resolveDefaultClaudeEffort(projectKey, defaultModel)
    if (effort) session.selectedEffort = effort
  }
}

/**
 * The model/effort defaults a switched-to or restored session still lacks,
 * resolved by the harness the session declares (data it already carries),
 * never by an out-of-band identity check. Returns a patch so it composes with
 * both updatePerSession and a freshly built restored session.
 */
export function applySessionAgentDefaults(
  projectKey: string,
  session: PerSessionState,
  project: ProjectState,
  claudeModels: ModelOption[],
): Partial<PerSessionState> {
  return HARNESS_STRATEGIES[resolveProvider(session)].missingDefaults(session, project, claudeModels, projectKey)
}

export function _computeClaudeDefaultPatch(projectKey: string, sess: PerSessionState, models: ModelOption[]): Partial<PerSessionState> | null {
  // selectedModel is shared across harnesses — never reapply Claude defaults onto ACP/OpenCode/Codex.
  if (!isClaudeHarness(resolveProvider(sess))) return null
  if (sess.modelUserChosen && sess.effortUserChosen) return null
  if (models.length === 0) return null
  const patch: Partial<PerSessionState> = {}
  if (!sess.modelUserChosen) {
    const nextModel = resolveDefaultClaudeModel(projectKey, models)
    if (nextModel && nextModel.id !== sess.selectedModel) patch.selectedModel = nextModel.id
    if (!sess.effortUserChosen) {
      const nextEffort = resolveDefaultClaudeEffort(projectKey, nextModel)
      if (nextEffort !== sess.selectedEffort) patch.selectedEffort = nextEffort
    }
  } else if (!sess.effortUserChosen) {
    const activeModel = models.find((m) => m.id === sess.selectedModel)
    const nextEffort = resolveDefaultClaudeEffort(projectKey, activeModel)
    if (nextEffort !== sess.selectedEffort) patch.selectedEffort = nextEffort
  }
  return Object.keys(patch).length === 0 ? null : patch
}

export function _computeCodexDefaultPatch(projectKey: string, sess: PerSessionState, models: ModelOption[]): Partial<PerSessionState> | null {
  if (resolveProvider(sess) !== 'codex') return null
  if (sess.codexModelUserChosen && sess.codexReasoningEffortUserChosen) return null
  if (models.length === 0) return null
  const selected = resolveDefaultCodexSelection(projectKey, models)
  const patch: Partial<PerSessionState> = {}
  if (!sess.codexModelUserChosen && selected.modelId && selected.modelId !== sess.selectedCodexModel) {
    patch.selectedCodexModel = selected.modelId
  }
  if (!sess.codexReasoningEffortUserChosen && selected.reasoningEffort !== sess.selectedCodexReasoningEffort) {
    patch.selectedCodexReasoningEffort = selected.reasoningEffort
  }
  return Object.keys(patch).length === 0 ? null : patch
}

export function _computeAcpDefaultPatch(
  projectKey: string,
  sess: PerSessionState,
  acpResources: AcpResources | null | undefined,
  harnessId?: HarnessId,
): Partial<PerSessionState> | null {
  if (harnessId && resolveProvider(sess) !== harnessId) return null
  if (!sessionUsesAcpHarness(sess) || !sess.acpAgentId) return null
  if (sess.modelUserChosen && sess.effortUserChosen) return null
  const catalog = getCachedAcpCatalog(acpResources, sess.acpAgentId)
  if (!catalog || catalog.models.length === 0) return null
  const catalogPatch = sessionPatchFromAcpCatalog(catalog, {
    projectKey,
    agentId: sess.acpAgentId,
    preferSelected: sess.modelUserChosen ? sess.selectedModel : null,
    preferModeId: sess.effortUserChosen ? sess.selectedAcpModeId : null,
  })
  const patch: Partial<PerSessionState> = {}
  if (!sess.modelUserChosen && catalogPatch.selectedModel && catalogPatch.selectedModel !== sess.selectedModel) {
    patch.selectedModel = catalogPatch.selectedModel
  }
  if (
    !sess.effortUserChosen
    && catalogPatch.selectedAcpModeId !== undefined
    && catalogPatch.selectedAcpModeId !== sess.selectedAcpModeId
  ) {
    patch.selectedAcpModeId = catalogPatch.selectedAcpModeId
  }
  return Object.keys(patch).length === 0 ? null : patch
}

type SessionDefaultsPatcher = (projectPath: string, project: ProjectState, session: PerSessionState) => Partial<PerSessionState> | null

/** Patch the sessions of the projects `includeProject` picks, in one store write. */
function patchSessions(includeProject: (projectPath: string) => boolean, patcher: SessionDefaultsPatcher): void {
  const state = useChatStore.getState()
  const nextProjects: Record<string, ProjectState> = { ...state.projectSessions }
  let changed = false
  for (const [projectPath, project] of Object.entries(state.projectSessions)) {
    if (!includeProject(projectPath)) continue
    let projectChanged = false
    const nextSessions: Record<string, PerSessionState> = { ...project._sessions }
    for (const [sid, sess] of Object.entries(project._sessions)) {
      const patch = patcher(projectPath, project, sess)
      if (patch) {
        nextSessions[sid] = { ...sess, ...patch }
        projectChanged = true
      }
    }
    if (projectChanged) {
      nextProjects[projectPath] = { ...project, _sessions: nextSessions }
      changed = true
    }
  }
  if (changed) useChatStore.setState({ projectSessions: nextProjects })
}

const isLocalProject = (projectPath: string): boolean => !parseRemoteProjectKey(projectPath)

function permissionDefaultPatch(projectPath: string, sess: PerSessionState): Partial<PerSessionState> | null {
  if (!isUnsentSession(sess)) return null
  const defaults = sessionDefaultsFor(projectPath, resolveProvider(sess), sess.acpAgentId)
  return defaults.permissionMode && defaults.permissionMode !== sess.permissionMode
    ? { permissionMode: defaults.permissionMode }
    : null
}

export function _reapplyPermissionDefaultsToUnsentSessions(): void {
  patchSessions(isLocalProject, (projectPath, _project, sess) => permissionDefaultPatch(projectPath, sess))
}

export function _reapplyAgentDefaultsToSessions(kind: 'claude' | 'codex' | 'acp-grok' | 'acp-antigravity'): void {
  const state = useChatStore.getState()
  const localClaudeModels = state.harnessResources.claude?.models ?? []
  patchSessions(isLocalProject, (projectPath, project, sess) => isClaudeHarness(kind)
    ? _computeClaudeDefaultPatch(projectPath, sess, localClaudeModels)
    : kind === 'codex'
      ? _computeCodexDefaultPatch(projectPath, sess, project.codexModels)
      : _computeAcpDefaultPatch(projectPath, sess, state.harnessResources[kind], kind))
}

/**
 * Re-seed one node's drafts from its defaults, a first turn the node has not
 * answered yet included. Sessions with a hosted turn keep what they run with:
 * a node default does not retarget them on their next turn.
 */
function reapplyNodeDefaults(connectionId: string, previous: NodePrefs): void {
  const state = useChatStore.getState()
  const ofNode = (projectPath: string) => parseRemoteProjectKey(projectPath)?.connectionId === connectionId
  patchSessions(ofNode, (projectPath, project, sess) => {
    if (!isUnhostedSession(sess)) return null
    const current = prefsFor(projectPath)
    const patch: Partial<PerSessionState> = {
      ..._computeClaudeDefaultPatch(projectPath, sess, projectClaudeModels(state, projectPath)),
      ..._computeCodexDefaultPatch(projectPath, sess, project.codexModels),
    }
    // Permission and preset carry no "user chose" flag: a draft follows the
    // node only while it still holds what the node seeded it with.
    const harnessId = resolveProvider(sess)
    const permissionMode = seededPermissionMode(current, harnessId, sess.acpAgentId)
    if (sess.permissionMode === seededPermissionMode(previous, harnessId, sess.acpAgentId) && sess.permissionMode !== permissionMode) {
      patch.permissionMode = permissionMode
    }
    if (sess.selectedCodexPermissionPreset === previous.codexPermissionPreset && sess.selectedCodexPermissionPreset !== current.codexPermissionPreset) {
      patch.selectedCodexPermissionPreset = current.codexPermissionPreset
    }
    return Object.keys(patch).length > 0 ? patch : null
  })
  // A draft's project sandbox follows the node the same way: only while it
  // still holds what the node seeded it with. A project starts sandbox-off.
  const seeded = (prefs: NodePrefs, harnessId: HarnessId, acpAgentId?: string | null) => {
    const mode = nodeSessionDefaults(prefs, harnessId, acpAgentId).sandboxMode
    return mode ? sandboxModeToInfo(mode) : createDefaultProjectState().sandboxInfo
  }
  const projects = useChatStore.getState().projectSessions
  let nextProjects: Record<string, ProjectState> | null = null
  for (const [projectPath, project] of Object.entries(projects)) {
    const active = project._activeSessionId ? project._sessions[project._activeSessionId] : undefined
    if (!ofNode(projectPath) || !active || !isUnhostedSession(active)) continue
    const harnessId = resolveProvider(active)
    const before = seeded(previous, harnessId, active.acpAgentId)
    const after = seeded(nodePrefsFor(connectionId), harnessId, active.acpAgentId)
    if (!sameSandbox(project.sandboxInfo, before) || sameSandbox(project.sandboxInfo, after)) continue
    nextProjects ??= { ...projects }
    nextProjects[projectPath] = { ...project, sandboxInfo: after }
  }
  if (nextProjects) useChatStore.setState({ projectSessions: nextProjects })
}

function sameSandbox(a: SandboxInfo, b: SandboxInfo): boolean {
  return a.enabled === b.enabled && a.autoAllowBash === b.autoAllowBash
}

/** Adopt a node's settings (a load, or the answer to a patch) and re-seed its drafts. */
export function applyNodeAgentSettings(
  connectionId: string,
  settings: NodeAgentSettings,
  sandboxCapability?: import('@superone/shared/agent-types').SandboxCapability | null,
): void {
  const previous = cacheNodePrefs(connectionId, settings, sandboxCapability)
  if (previous) reapplyNodeDefaults(connectionId, previous)
}

const nodePrefsLoads = new Map<string, Promise<void>>()

/**
 * Read a node's defaults, sharing one in-flight read per connection. A failed
 * read leaves the node unloaded — its drafts keep the harness defaults, never
 * this desktop's — and the next draft asks again.
 */
export function loadNodeSessionPrefs(connectionId: string): Promise<void> {
  const inflight = nodePrefsLoads.get(connectionId)
  if (inflight) return inflight
  const load = Promise.resolve()
    .then(() => Promise.all([
      window.environment.getRemoteAgentSettings(connectionId),
      window.environment.probeRemoteSandbox(connectionId).then((probe) => probe.capability, () => null),
    ]))
    .then(([settings, capability]) => applyNodeAgentSettings(connectionId, settings, capability))
    .catch(() => {})
    .finally(() => { nodePrefsLoads.delete(connectionId) })
  nodePrefsLoads.set(connectionId, load)
  return load
}

/**
 * Settle a remote project's node defaults before its draft becomes a node
 * session; the draft is re-seeded from them first. Resolves at once when they
 * are loaded, and for this desktop's own projects.
 */
export function nodePrefsReady(projectKey: string): Promise<void> {
  const remote = parseRemoteProjectKey(projectKey)
  if (!remote || nodePrefsLoaded(remote.connectionId)) return Promise.resolve()
  return loadNodeSessionPrefs(remote.connectionId)
}

/** Re-read a remote project's node defaults in the background; a new draft there asks. */
export function refreshNodePrefs(projectKey: string): void {
  const remote = parseRemoteProjectKey(projectKey)
  if (remote) void loadNodeSessionPrefs(remote.connectionId)
}
