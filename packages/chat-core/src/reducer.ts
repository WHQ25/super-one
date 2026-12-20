import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { reduceCodexMetadata } from './codex-metadata'

function acceptsAcpCatalog(provider: string | null | undefined): boolean {
  return provider === 'acp' || isAcpProtocolHarness(provider)
}
import type { AgentEvent, ChatMessage, EffortLevel } from '@superone/shared/agent-types'
import { isAcpEffortConfigId } from '@superone/shared/effort-labels'
import { acpEffortOptionsForModel, acpModeCatalog, clampAcpEffortForModel } from '@superone/shared/harness/acp-mode-catalog'
import { withCodexContent } from '@superone/shared/codex-content'
import { updateMcpAppAttachments } from '@superone/shared/mcp-apps-state'
import { applySuggestedTaskUpdate } from '@superone/shared/suggested-task'
import type { ChatCorePatch, ChatCoreSession } from './types'
import { defaultChatCorePorts, type ChatCorePorts } from './ports'
export type { ChatCorePorts }
export { defaultChatCorePorts }
import { reduceCodex } from './codex'
import { reduceContentDelta } from './content'
import { reduceLifecycle } from './lifecycle'
import { reduceMessageComplete } from './message-complete'
import { reducePermission } from './permission'
import { reduceQuestionPlan } from './question-plan'
import { reduceUserMessageSendFailed, reduceUserMessageSendRetried } from './send-failure'
import { reduceSlash } from './slash'
import { reduceTool } from './tool'
import { reduceTodosUpdated } from './todos'
import { reduceUsage } from './usage'
import { reduceRealtime } from './realtime'

/**
 * A config-option model row is id/name/description only. Grok's window list
 * lives on the models catalog, so a later `config_option_update` must not
 * wipe `contextWindow` / `contextWindows` already stored for that id.
 * A catalog row that names `contextWindow` is authoritative and may drop the list.
 */
function withKeptContextWindows<
  T extends {
    id: string
    contextWindow?: number
    contextWindows?: number[]
    supportsEffort?: boolean
    supportedEffortLevels?: EffortLevel[]
  },
>(
  previous: readonly T[],
  incoming: readonly T[],
): T[] {
  if (previous.length === 0 || incoming.length === 0) return incoming as T[]
  const prevById = new Map(previous.map((model) => [model.id, model]))
  let changed = false
  const models = incoming.map((model) => {
    const prior = prevById.get(model.id)
    if (!prior) return model
    const keepWindow =
      model.contextWindow == null &&
      model.contextWindows == null &&
      (prior.contextWindow != null || prior.contextWindows != null)
    const keepEffort =
      model.supportsEffort == null &&
      model.supportedEffortLevels == null &&
      (prior.supportsEffort != null || prior.supportedEffortLevels != null)
    if (!keepWindow && !keepEffort) return model
    changed = true
    return {
      ...model,
      ...(keepWindow && prior.contextWindow != null ? { contextWindow: prior.contextWindow } : {}),
      ...(keepWindow && prior.contextWindows != null ? { contextWindows: prior.contextWindows } : {}),
      ...(keepEffort && prior.supportsEffort != null ? { supportsEffort: prior.supportsEffort } : {}),
      ...(keepEffort && prior.supportedEffortLevels != null
        ? { supportedEffortLevels: prior.supportedEffortLevels }
        : {}),
    }
  })
  return changed ? models : incoming as T[]
}

/**
 * Apply one AgentEvent to a session, returning an exhaustive chat-core patch.
 *
 * Pure function — no side effects on Zustand state. The reducer family modules in this package
 * own their own event-type groups; this dispatcher delegates and falls through
 * to `{}` for events the renderer doesn't care about (hooks, auth, files, stream).
 */
export function applyEventToSession(
  session: ChatCoreSession,
  event: AgentEvent,
  ports: ChatCorePorts = defaultChatCorePorts,
): ChatCorePatch {
  const patch = reduceEvent(session, event, ports)
  return patch.messages ? { ...patch, messages: withLegacyCodexContent(patch.messages, session.messages) } : patch
}

/**
 * Re-derive the content of every legacy Codex message the event wrote, after
 * that reducer's own writes (a completion's final-response overwrite included).
 * Untouched messages keep their identity and are skipped by reference.
 */
function withLegacyCodexContent(next: ChatMessage[], previous: readonly ChatMessage[]): ChatMessage[] {
  let messages = next
  next.forEach((message, index) => {
    if (message === previous[index]) return
    const derived = withCodexContent(message)
    if (derived === message) return
    if (messages === next) messages = [...next]
    messages[index] = derived
  })
  return messages
}

function reduceEvent(
  session: ChatCoreSession,
  event: AgentEvent,
  ports: ChatCorePorts,
): ChatCorePatch {
  switch (event.type) {
    case 'transcript_replaced': return { messages: event.messages, lastAssistantMessageId: event.messages.findLast(message => message.role === 'assistant')?.id ?? null }
    case 'session_inbox_changed': return { sessionInbox: event.items }
    case 'harness_connection_changed': return { harnessConnection: event.connection }
    case 'queued_message_consumed':
    case 'queued_messages_changed':
    case 'message_start':
    case 'message_timestamp':
    case 'content_retracted':
    case 'user_message_appended':
    case 'message_interrupted':
    case 'message_error':
    case 'status_change':
    case 'session_init':
    case 'provider_session_id':
    case 'init_ready':
    case 'worktree_missing':
    case 'working_directory_changed':
      return reduceLifecycle(session, event, ports)

    case 'content_delta':
      return reduceContentDelta(session, event, ports)

    case 'mcp_app_updated':
      return { messages: updateMcpAppAttachments(session.messages, event.appInstanceId, event.update) }

    case 'suggested_task_updated':
      return { messages: applySuggestedTaskUpdate(session.messages, event.taskId, event.state) }

    case 'todos_updated':
      return reduceTodosUpdated(session, event)

    case 'message_complete':
      return reduceMessageComplete(session, event, ports)

    case 'user_message_send_failed':
      return reduceUserMessageSendFailed(session, event)

    case 'user_message_send_retried':
      return reduceUserMessageSendRetried(session, event)

    case 'tool_input_delta':
    case 'tool_progress':
    case 'subagent_usage':
    case 'task_started':
    case 'task_progress':
    case 'task_notification':
    case 'browser_download_update':
    case 'jev_run_update':
      return reduceTool(session, event, ports)

    case 'permission_request':
    case 'permission_mode_change':
    case 'agent_setting_change':
    case 'interaction_resolved':
      return reducePermission(session, event)

    case 'ask_user_question':
    case 'plan_approval':
      return reduceQuestionPlan(session, event)

    case 'prompt_suggestion':
    case 'slash_command_output':
    case 'slash_command_lifecycle':
    case 'compact_boundary':
    case 'checkpoint_captured':
    case 'turn_summary':
    case 'session_recap':
    case 'session_recap_unavailable':
      return reduceSlash(session, event, ports)

    case 'codex_turn_metadata':
    case 'codex_subagent_activity':
      return reduceCodexMetadata(session, event)

    case 'codex_thread_started':
    case 'codex_mcp_startup':
    case 'codex_plan_approval':
      return reduceCodex(session, event, ports)

    case 'mcp_status':
      return {
        ...(event.servers ? { mcpServers: event.servers } : {}),
        mcpInitProgress: event.init === undefined ? session.mcpInitProgress : event.init,
      }

    case 'agent_sleep':
      return { isSleeping: event.sleeping }

    case 'message_usage':
    case 'status_indicator':
    case 'rate_limit':
    case 'api_retry':
      return reduceUsage(session, event, ports)

    case 'runtime_handoff':
      return { runtimeHandoffWaiting: event.waiting }

    case 'hook_started':
    case 'hook_complete':
    case 'hook_progress':
    case 'auth_status':
    case 'files_persisted':
    case 'elicitation_complete':
      return event.type === 'elicitation_complete' ? { waitingElicitation: null } : {}
    // A plugin's `log` renders from the transcript row the main process appends
    // for it and a `toast` is a host side effect; only the pinned status is state.
    case 'plugin_notice':
      return event.kind === 'status' ? { pluginStatus: withPluginStatus(session.pluginStatus, event.plugin, event.text) } : {}

    // The swap is rendered from the transcript row the main process appends for
    // it, so there is no session state to patch here.
    case 'model_fallback':
    case 'stream_message_start':
    case 'stream_message_stop':
      return {}

    case 'acp_models': {
      // After harness switch, acpAgentId is kept for restore — but late prewarm must not
      // overwrite Claude/OpenCode/Codex selectedModel with Grok/ACP ids.
      const sessionProvider = session.sessionProvider ?? session.preferredProvider
      if (!acceptsAcpCatalog(sessionProvider)) return {}
      // Ignore catalogs from a different ACP agent (stale prewarm race grok → opencode).
      if (event.agentId && session.acpAgentId && event.agentId !== session.acpAgentId) {
        return {}
      }
      const status = event.status ?? 'ready'
      // Prefer already-hydrated cache while a background prewarm is still loading.
      if (status === 'loading' && session.acpModels.length > 0 && session.acpModelsStatus === 'ready') {
        return {}
      }
      const models = withKeptContextWindows(session.acpModels, event.models)
      const patch: ChatCorePatch = {
        acpModels: models,
        acpModelConfigId: event.configId,
        acpModelsStatus: status,
        acpModelsError: event.error ?? null,
      }
      if (status === 'loading') {
        return patch
      }
      if (event.selectedModelId && !session.modelUserChosen) {
        const current = session.selectedModel
        const currentListed = !!current && event.models.some((model) => model.id === current)
        // A composer model this catalog still offers stays. The agent's own
        // current model (Grok's config default is often a faster variant)
        // only fills an empty picker, or replaces an id the catalog dropped.
        if (!current || (event.models.length > 0 && !currentListed)) {
          patch.selectedModel = event.selectedModelId
        }
      } else if (event.selectedModelId && !session.selectedModel) {
        patch.selectedModel = event.selectedModelId
      }
      const currentId = patch.selectedModel ?? session.selectedModel
      if (
        event.models.length > 0
        && currentId
        && !event.models.some((m) => m.id === currentId)
      ) {
        patch.acpModels = [
          ...models,
          { id: currentId, name: currentId, description: 'Unavailable in current catalog' },
        ]
      }
      const activeModel = models.find((m) => m.id === currentId)
      if (
        isAcpEffortConfigId(session.acpModeConfigId) &&
        (activeModel?.supportsEffort !== undefined || activeModel?.supportedEffortLevels !== undefined)
      ) {
        const modeEfforts = acpModeCatalog({
          modes: session.acpModes,
          modeConfigId: session.acpModeConfigId,
          selectedModeId: session.selectedAcpModeId,
        }).efforts
        const clamped = clampAcpEffortForModel(
          acpEffortOptionsForModel(models, currentId, modeEfforts),
          session.selectedAcpModeId,
        )
        if (clamped !== session.selectedAcpModeId) {
          patch.selectedAcpModeId = clamped
        }
      }
      return patch
    }

    case 'acp_modes': {
      const sessionProvider = session.sessionProvider ?? session.preferredProvider
      if (!acceptsAcpCatalog(sessionProvider)) return {}
      if (event.agentId && session.acpAgentId && event.agentId !== session.acpAgentId) {
        return {}
      }
      const status = event.status ?? 'ready'
      if (status === 'loading' && session.acpModes.length > 0 && session.acpModesStatus === 'ready') {
        return {}
      }
      const patch: ChatCorePatch = {
        acpModes: event.modes,
        acpModeConfigId: event.configId,
        acpModesStatus: status,
      }
      if (status === 'loading') return patch
      let candidateModeId: string | null | undefined = session.selectedAcpModeId
      const isEffortMode = isAcpEffortConfigId(event.configId)
      if (event.selectedModeId) {
        const currentListed = Boolean(
          session.selectedAcpModeId && event.modes.some((m) => m.id === session.selectedAcpModeId),
        )
        if (!session.selectedAcpModeId || !currentListed) {
          candidateModeId = event.selectedModeId
        } else if (!isEffortMode && event.selectedModeId !== session.selectedAcpModeId) {
          candidateModeId = event.selectedModeId
        }
      } else if (event.modes.length === 0) {
        candidateModeId = null
      }
      const activeModel = session.acpModels.find((m) => m.id === session.selectedModel)
      if (
        isEffortMode &&
        (activeModel?.supportsEffort !== undefined || activeModel?.supportedEffortLevels !== undefined)
      ) {
        const modeEfforts = acpModeCatalog({
          modes: event.modes,
          modeConfigId: event.configId,
          selectedModeId: candidateModeId ?? null,
        }).efforts
        candidateModeId = clampAcpEffortForModel(
          acpEffortOptionsForModel(session.acpModels, session.selectedModel, modeEfforts),
          candidateModeId,
        )
      }
      if (candidateModeId !== session.selectedAcpModeId) {
        patch.selectedAcpModeId = candidateModeId ?? null
      }
      return patch
    }

    case 'session_capabilities':
      return { runtimeCapabilities: event.capabilities }

    case 'session_commands':
      return event.scope === 'session' ? { sessionSlashCommands: event.commands } : {}

    case 'session_agents': {
      // The project's own list is authoritative: a selection it lacks no longer exists.
      const known = session.openCodeAgentId === null || event.agents.some((agent) => agent.id === session.openCodeAgentId)
      return {
        sessionAgents: event.agents,
        ...(event.runtimeCapabilities ? { runtimeCapabilities: event.runtimeCapabilities }
          : session.runtimeCapabilities ? { runtimeCapabilities: undefined } : {}),
        ...(event.commands ? { sessionSlashCommands: event.commands }
          : session.sessionSlashCommands ? { sessionSlashCommands: undefined } : {}),
        ...(event.models ? { sessionModels: event.models }
          : session.sessionModels ? { sessionModels: undefined } : {}),
        ...(known ? {} : { openCodeAgentId: null }),
      }
    }

    case 'acp_commands': {
      const sessionProvider = session.sessionProvider ?? session.preferredProvider
      if (!acceptsAcpCatalog(sessionProvider)) return {}
      if (event.agentId && session.acpAgentId && event.agentId !== session.acpAgentId) {
        return {}
      }
      return {
        acpSlashCommands: event.commands,
        acpSlashCommandsStatus: 'ready' as const,
      }
    }

    case 'session_goal':
      return { sessionGoal: event.goal }

    case 'session_schedules':
      return { sessionSchedules: event.schedules }

    case 'realtime_started':
    case 'realtime_transcript_item':
    case 'realtime_closed':
      return reduceRealtime(session, event)
  }
  return {}
}

function withPluginStatus(current: Record<string, string>, plugin: string, text: string | null): Record<string, string> {
  if (text) return { ...current, [plugin]: text }
  if (!(plugin in current)) return current
  const { [plugin]: _cleared, ...rest } = current
  return rest
}
