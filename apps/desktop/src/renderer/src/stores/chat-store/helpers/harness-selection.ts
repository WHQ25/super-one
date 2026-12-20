import { acpAgentIdForHarness, isAcpProtocolHarness, isAntigravityAcpAgent, isGrokAcpAgent, isOpenCodeAcpAgent } from '@superone/shared/acp-brand'
import type { ModelOption, SlashCommandInfo } from '@superone/shared/agent-types'
import type { ComposerBorderReminder } from '@superone/shared/composer-mode'
import { HARNESS_STRATEGIES } from '@/harness-ui/strategies'
import { resetHostSession } from '@/lib/session-client'
import { getCachedAcpCatalog, resolveDefaultAcpModeId, sessionPatchFromAcpCatalog, sessionUsesAcpHarness } from '../harness/acp-handler'
import { acpHarnessForAgent, acpResourcesFor, type AcpHarnessId } from '../harness/acp-slots'
import type { ChatProvider, ChatStore } from '../types'
import { clearContextUsageHold, holdContextUsageUntilAgent } from './context-usage-hold'
import type { ChatStoreSet } from './lifecycle'
import { sessionDefaultsFor } from './prefs-cache'
import { resolveProvider } from './provider-routing'
import { getActivePerSession, getProject, triggerPrewarm, updateActivePerSession, updatePerSession } from './store-helpers'

/** Usage and resume identity belong to the runtime being left, even before the first send. */
function emptyDraftRuntimeReset() {
  return {
    apiProviderId: null,
    contextTokens: 0,
    contextWindow: null as number | null,
    detailedUsage: null,
    streamingTokens: { input: 0, output: 0 },
    totalCostUsd: 0,
    rateLimitInfo: null,
    codexUsageSnapshot: null,
    codexTurnLastUsage: null,
    composerBorderTurn: null as ComposerBorderReminder | null,
    composerBorderArmed: null as ComposerBorderReminder | null,
    _providerSessionId: null as string | null,
    status: 'idle' as const,
    awaitingAssistantReply: false,
    slashCommandOutput: null,
    // A runtime's own catalog; the next harness publishes its own after prewarm.
    sessionSlashCommands: undefined,
  }
}

export function setPreferredProviderImpl(
  set: ChatStoreSet,
  get: () => ChatStore,
  provider: ChatProvider,
  opts?: { userChosen?: boolean },
): void {
  const { activeProject } = get()
  if (!activeProject) return
  const session = getActivePerSession(get())
  if (!opts?.userChosen && session.hostSessionOwned) return
  if (session.sessionProvider && session.messages.length > 0) return
  if (resolveProvider(session) === provider) return
  // Empty drafts keep the same SuperOne session id across harness switches.
  // Main-process runtime for a prior harness is disposed eagerly below so stale
  // events cannot land on the shared sid before the next prewarm/send.

  const acpModeReset = {
    acpModes: [] as ModelOption[],
    acpModeConfigId: null as string | null,
    selectedAcpModeId: null as string | null,
    acpModesStatus: 'idle' as const,
    acpSlashCommands: [] as SlashCommandInfo[],
    acpSlashCommandsStatus: 'idle' as const,
    // A goal belongs to the harness that set it; carrying one across a switch
    // would leave the indicator pointing at a thread the new harness never saw.
    sessionGoal: null,
  }
  const emptyDraftHarnessReset = emptyDraftRuntimeReset()
  const strategy = HARNESS_STRATEGIES[provider]
  // ACP model ids (e.g. grok-4.6 / opencode/…) must not stick on another harness's selectors.
  const modelReset = {
    acpModels: [] as ModelOption[],
    acpModelConfigId: null as string | null,
    acpModelsStatus: 'idle' as const,
    acpModelsError: null as string | null,
    ...acpModeReset,
    ...strategy.resetFields(get(), activeProject),
  }

  const draftSid = getProject(get(), activeProject)._activeSessionId
  clearContextUsageHold(draftSid)

  const switchedPermissionMode = sessionDefaultsFor(
    activeProject,
    provider,
    isAcpProtocolHarness(provider) ? acpAgentIdForHarness(provider) : session.acpAgentId,
  ).permissionMode
  set((s) => updateActivePerSession(s, () => ({
    ...modelReset,
    ...emptyDraftHarnessReset,
    preferredProvider: provider,
    sessionProvider: provider,
    harnessUserChosen: opts?.userChosen === true,
    ...(switchedPermissionMode ? { permissionMode: switchedPermissionMode } : {}),
  })))

  // Drop any in-memory main session for this sid (wrong harness / prewarmed prior).
  // Awaited before ACP/OpenCode prewarm so recreate cannot race the dispose.
  // resetSession without newSessionId only disposes.
  const disposePriorMain: Promise<unknown> =
    draftSid
      ? resetHostSession(activeProject, draftSid).catch(() => null)
      : Promise.resolve(null)

  strategy.onSelect({
    set,
    get,
    projectPath: activeProject,
    session: () => getActivePerSession(get()),
    patch: (update) => set((s) => updateActivePerSession(s, () => update)),
    isCurrent: () => resolveProvider(getActivePerSession(get())) === provider,
    prewarmAfterDispose: async () => {
      await disposePriorMain
      triggerPrewarm(get())
    },
  })
}

/**
 * Fill ACP model/mode catalog when a session is opened without live acp_models
 * events (mini-window cold path, or Case A after live sync that only carried ids).
 * Prefers disk/startup cache; falls back to initializeHarness + refresh.
 */
export function hydrateAcpCatalogForSession(
  set: ChatStoreSet,
  get: () => ChatStore,
  projectPath: string,
  sessionId: string,
): void {
  const session = get().projectSessions[projectPath]?._sessions[sessionId]
  if (!session) return
  const harnessId = resolveProvider(session)
  if (!isAcpProtocolHarness(harnessId) || !session.acpAgentId) return
  if (
    session.acpModels.length > 0
    && session.acpModelsStatus === 'ready'
    && session.acpSlashCommands.length > 0
  ) {
    return
  }

  const agentId = session.acpAgentId
  const preferSelected = session.selectedModel || null

  const applyCatalog = (): void => {
    const current = get().projectSessions[projectPath]?._sessions[sessionId]
    if (!current || !isAcpProtocolHarness(resolveProvider(current))) return
    if (current.acpAgentId !== agentId) return
    const catalog = getCachedAcpCatalog(acpResourcesFor(get().harnessResources, harnessId), agentId)
    if (!catalog) return
    if (current.acpModels.length > 0 && current.acpModelsStatus === 'ready') {
      const needsModes = current.acpModes.length === 0 && catalog.modes.length > 0
      const needsSlash = current.acpSlashCommands.length === 0 && catalog.slashCommands.length > 0
      if (!needsModes && !needsSlash) return
      set((s) => updatePerSession(s, projectPath, sessionId, () => ({
        ...(needsModes
          ? {
              acpModes: catalog.modes,
              acpModeConfigId: catalog.modeConfigId,
              selectedAcpModeId:
                current.selectedAcpModeId
                ?? resolveDefaultAcpModeId(catalog, {
                  projectKey: projectPath,
                  preferSelected: current.selectedModel || null,
                  agentId,
                }),
              acpModesStatus: 'ready' as const,
            }
          : {}),
        ...(needsSlash
          ? {
              acpSlashCommands: catalog.slashCommands,
              acpSlashCommandsStatus: 'ready' as const,
            }
          : {}),
      })))
      return
    }
    set((s) => updatePerSession(s, projectPath, sessionId, () =>
      sessionPatchFromAcpCatalog(catalog, {
        projectKey: projectPath,
        preferSelected: current.selectedModel || preferSelected,
        preferModeId: current.selectedAcpModeId || null,
        agentId,
      }),
    ))
  }

  const cached = getCachedAcpCatalog(acpResourcesFor(get().harnessResources, harnessId), agentId)
  if (cached) {
    applyCatalog()
    return
  }

  void get().initializeHarness(harnessId).then(() => {
    applyCatalog()
    if (get().projectSessions[projectPath]?._sessions[sessionId]?.acpModels.length) return
    void window.app.refreshAcpModels?.(agentId).then((fresh) => {
      if (!fresh) return
      get().setHarnessResources(harnessId, fresh)
      applyCatalog()
    }).catch((err) => {
      console.warn('[acp] hydrate catalog refresh failed:', err)
    })
  })
}

export function setAcpAgentIdImpl(
  set: ChatStoreSet,
  get: () => ChatStore,
  agentId: string | null,
  opts?: { userChosen?: boolean },
): void {
  if (!agentId) return
  if (isOpenCodeAcpAgent(agentId)) {
    setPreferredProviderImpl(set, get, 'opencode', opts)
    set((s) => updateActivePerSession(s, () => ({ acpAgentId: null })))
    return
  }
  if (!isGrokAcpAgent(agentId) && !isAntigravityAcpAgent(agentId)) return
  const target: AcpHarnessId = acpHarnessForAgent(agentId)
  const canonical = acpAgentIdForHarness(target)
  const { activeProject } = get()
  const session = getActivePerSession(get())
  if (session.sessionProvider && session.messages.length > 0 && !isAcpProtocolHarness(session.sessionProvider)) return
  const userChosenPatch = session.messages.length === 0 && opts?.userChosen !== undefined
    ? { harnessUserChosen: opts.userChosen }
    : {}
  if (resolveProvider(session) === target && session.acpAgentId === canonical) {
    if (opts?.userChosen !== undefined && session.messages.length === 0 && session.harnessUserChosen !== opts.userChosen) {
      set((s) => updateActivePerSession(s, () => userChosenPatch))
    }
    return
  }
  const switchingEmpty = session.messages.length === 0
    && (session.acpAgentId !== canonical || resolveProvider(session) !== target)
  const catalog = getCachedAcpCatalog(acpResourcesFor(get().harnessResources, target), canonical)
  const draftSid = activeProject ? getProject(get(), activeProject)._activeSessionId : null
  if (switchingEmpty && draftSid && sessionUsesAcpHarness(session) && session.acpAgentId) {
    holdContextUsageUntilAgent(draftSid, canonical)
  }
  const switchedPermissionMode = session.messages.length === 0
    ? sessionDefaultsFor(activeProject ?? '', target).permissionMode
    : null
  set((s) => updateActivePerSession(s, () => ({
    preferredProvider: target,
    sessionProvider: target,
    acpAgentId: canonical,
    ...userChosenPatch,
    acpModes: [],
    acpModeConfigId: null,
    selectedAcpModeId: null,
    acpModesStatus: 'idle' as const,
    acpSlashCommands: [],
    acpSlashCommandsStatus: 'idle' as const,
    sessionGoal: null,
    ...(switchedPermissionMode ? { permissionMode: switchedPermissionMode } : {}),
    ...(catalog
      ? sessionPatchFromAcpCatalog(catalog, { projectKey: activeProject ?? '', agentId: canonical })
      : {
          acpModels: [],
          acpModelConfigId: null,
          acpModelsStatus: 'loading' as const,
          acpModelsError: null,
          selectedModel: '',
          modelUserChosen: false,
        }),
    ...(session.acpAgentId !== canonical ? { selectedAcpContextWindow: null } : {}),
    ...(switchingEmpty ? { ...emptyDraftRuntimeReset(), effortUserChosen: false } : {}),
  })))
  const disposePriorMain: Promise<unknown> = switchingEmpty && activeProject && draftSid
    ? resetHostSession(activeProject, draftSid).catch(() => null)
    : Promise.resolve(null)
  void (async () => {
    await disposePriorMain
    if (!catalog) {
      try {
        const fresh = await window.app.refreshAcpModels?.(canonical)
        if (fresh) {
          get().setHarnessResources(target, fresh)
          const nextCatalog = getCachedAcpCatalog(fresh, canonical)
          if (nextCatalog) {
            set((s) => updateActivePerSession(s, () => sessionPatchFromAcpCatalog(nextCatalog, { projectKey: activeProject ?? '', agentId: canonical })))
          }
        }
      } catch (err) {
        console.warn('[acp] refresh models for agent failed:', err)
      }
    }
    triggerPrewarm(get())
  })()
}

const ACP_SLASH_LOAD_TIMEOUT_MS = 10_000
const _acpSlashLoadTimeouts = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Lazy-load ACP slash commands when the user opens the / popup.
 * - Shows cached commands immediately when present
 * - Starts/ensures the agent runtime so available_commands_update can refresh the cache
 * - Sets loading status until the agent advertises commands (or timeout)
 */
export function ensureAcpSlashCommandsImpl(
  set: ChatStoreSet,
  get: () => ChatStore,
): void {
  const { activeProject } = get()
  if (!activeProject) return
  const session = getActivePerSession(get())
  const slashHarness = resolveProvider(session)
  if (!isAcpProtocolHarness(slashHarness)) return
  if (!session.acpAgentId) return
  if (session.acpSlashCommandsStatus === 'loading') return

  const key = `${activeProject}:${session.acpAgentId}`

  const cachedCommands =
    session.acpSlashCommands.length === 0
      ? getCachedAcpCatalog(acpResourcesFor(get().harnessResources, slashHarness), session.acpAgentId)?.slashCommands
      : undefined

  set((s) => updateActivePerSession(s, () => ({
    ...(cachedCommands?.length ? { acpSlashCommands: cachedCommands } : {}),
    acpSlashCommandsStatus: 'loading',
  })))

  triggerPrewarm(get())

  const prevTimer = _acpSlashLoadTimeouts.get(key)
  if (prevTimer) clearTimeout(prevTimer)
  const timer = setTimeout(() => {
    _acpSlashLoadTimeouts.delete(key)
    const current = getActivePerSession(get())
    if (!isAcpProtocolHarness(resolveProvider(current))) return
    if (current.acpAgentId !== session.acpAgentId) return
    if (current.acpSlashCommandsStatus !== 'loading') return
    set((s) => updateActivePerSession(s, () => ({ acpSlashCommandsStatus: 'ready' })))
  }, ACP_SLASH_LOAD_TIMEOUT_MS)
  _acpSlashLoadTimeouts.set(key, timer)
}
