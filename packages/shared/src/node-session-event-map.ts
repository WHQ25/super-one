/**
 * Map node durable `session.*` environment events → desktop `AgentEvent`s
 * for remote chat UI streaming.
 *
 * Lossless `session.agent_event` payloads pass through with local routing
 * metadata. Legacy text/tool/status durable events remain supported for other
 * harnesses and older nodes.
 *
 * Missing optional fields are skipped, unknown event types yield nothing,
 * and non-text payloads never throw.
 */
import { collaborationTaskMetadata, parseMessageDisplay } from './message-display'
import { voiceDelegationTurnId, voiceUserMetadata } from './voice-delegation'
import { isCodexPermissionPreset } from './agent-types'
import type {
  AgentEvent,
  AgentStatus,
  AskUserQuestionRequest,
  ChatMessage,
  CodexTimelineMetadata,
  PermissionMode,
  PermissionRequest,
  PlanApprovalRequest,
  UserQuestion,
} from './agent-types'
import { buildAgentErrorInfo } from './agent-error'
import { stampCompletedAt } from './message-completed-at'
import type { EnvironmentEventEnvelope } from './environment/events'
import { SESSION_DURABLE_EVENT } from './environment/session-events'
import { pendingSlashCommandFrom } from './slash-commands'

export type NodeSessionEventMapContext = {
  /** Desktop project key (`remote:<connectionId>:<hostPath>`) for chat routing. */
  projectPath?: string
  sessionId: string
  providerId?: string
  /** ISO timestamp factory (injectable for tests). */
  nowIso?: () => string
  /**
   * When true, skip `session.user_message` → `user_message_appended`.
   * Use when the desktop already echoed the user bubble optimistically
   * (older nodes may use blockIds different from the clientMessageId).
   */
  skipUserMessage?: boolean
}

export type NodeSessionEventMapper = {
  map(envelope: EnvironmentEventEnvelope): AgentEvent[]
  /** Last assistant message id started for this session (if any). */
  currentAssistantMessageId(): string | null
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

/** Coerce tool input to the string form desktop tool_use blocks expect. */
function coerceToolInput(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

/**
 * `seq` is the event's session version (streaming events share their durable
 * `sequence`); an event the mapper adds around the envelope's own carries none.
 */
function stamp(
  event: AgentEvent,
  ctx: NodeSessionEventMapContext,
  envelope?: EnvironmentEventEnvelope,
): AgentEvent {
  const seqNum = !envelope ? undefined : envelope.sessionVersion ?? (/^\d+$/.test(envelope.sequence ?? '') ? Number(envelope.sequence) : undefined)
  return {
    ...event,
    ...(ctx.projectPath ? { projectPath: ctx.projectPath } : {}),
    sessionId: ctx.sessionId,
    ...(seqNum !== undefined && Number.isFinite(seqNum) ? { seq: seqNum } : {}),
  }
}

function mapQuestionRequest(
  payload: Record<string, unknown>,
  fallbackId: string,
): AskUserQuestionRequest | null {
  const interactionId =
    asString(payload.interactionId) ?? asString(payload.requestId) ?? fallbackId
  const input = asRecord(payload.input)
  const rawQuestions = Array.isArray(payload.questions)
    ? payload.questions
    : Array.isArray(input.questions)
      ? input.questions
      : []
  const questions: UserQuestion[] = []
  for (const q of rawQuestions) {
    if (!q || typeof q !== 'object') continue
    const row = q as Record<string, unknown>
    const question = asString(row.question) ?? asString(row.header) ?? ''
    if (!question) continue
    const optionsRaw = Array.isArray(row.options) ? row.options : []
    const options = optionsRaw
      .map((opt) => {
        if (!opt || typeof opt !== 'object') return null
        const o = opt as Record<string, unknown>
        const label = asString(o.label) ?? asString(o.value) ?? ''
        if (!label) return null
        return {
          label,
          description: asString(o.description) ?? '',
          ...(asString(o.preview) ? { preview: asString(o.preview) } : {}),
        }
      })
      .filter((o): o is NonNullable<typeof o> => o != null)
    questions.push({
      question,
      header: asString(row.header) ?? question,
      options,
      multiSelect: row.multiSelect === true || row.multiple === true,
    })
  }
  if (questions.length === 0) {
    // Still surface a minimal prompt so the UI can answer and unblock the turn.
    questions.push({
      question: asString(payload.toolName) ? `Respond to ${asString(payload.toolName)}` : 'Continue?',
      header: 'Question',
      options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }],
      multiSelect: false,
    })
  }
  return { requestId: interactionId, lifetime: 'session', questions }
}

function mapPlanRequest(
  payload: Record<string, unknown>,
  fallbackId: string,
): PlanApprovalRequest | null {
  const interactionId =
    asString(payload.interactionId) ?? asString(payload.requestId) ?? fallbackId
  const input = asRecord(payload.input)
  let planContent =
    asString(payload.plan) ??
    asString(payload.planContent) ??
    asString(input.plan) ??
    asString(input.planContent) ??
    ''
  if (!planContent && input.plan && typeof input.plan === 'object') {
    try {
      planContent = JSON.stringify(input.plan)
    } catch {
      planContent = ''
    }
  }
  return {
    requestId: interactionId,
    lifetime: 'session',
    planContent: planContent || 'Plan approval required',
    planFilePath: asString(payload.planFilePath) ?? asString(input.planFilePath) ?? '',
    allowedPrompts: Array.isArray(payload.allowedPrompts)
      ? (payload.allowedPrompts as PlanApprovalRequest['allowedPrompts'])
      : Array.isArray(input.allowedPrompts)
        ? (input.allowedPrompts as PlanApprovalRequest['allowedPrompts'])
        : [],
  }
}

export function nodeUserMessage(ctx: NodeSessionEventMapContext, blockId: string, text: string, nowIso: string, payload: Record<string, unknown>): ChatMessage {
  let display: ReturnType<typeof parseMessageDisplay> = {}
  try { display = parseMessageDisplay(payload) } catch { /* Older/malformed optional display fields do not break the event stream. */ }
  const attachments = Array.isArray(payload.attachments) ? payload.attachments.flatMap(value => {
    const item = value as Record<string, unknown> | null
    return item && typeof item.mimeType === 'string' && typeof item.base64 === 'string'
      ? [{ name: typeof item.name === 'string' ? item.name : 'Attachment', mimeType: item.mimeType, base64: item.base64, ...(typeof item.id === 'string' ? { id: item.id } : {}) }] : []
  }) : undefined
  return {
    id: blockId,
    role: 'user',
    status: 'complete',
    content: display.userMessageContent ?? [
      ...(attachments ?? []).map(item => ({ type: item.mimeType === 'application/pdf' ? 'document' as const : 'image' as const, name: item.name, ...(item.id ? { id: item.id } : {}) })),
      ...(text ? [{ type: 'text' as const, text }] : []),
    ],
    ...(display.contexts ? { contexts: display.contexts } : {}),
    ...(display.userSelections ? { userSelections: display.userSelections } : {}),
    ...(display.replyComments ? { replyComments: display.replyComments } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(voiceUserFields(payload, blockId) || display.collaboration
      ? { metadata: {
          ...(display.collaboration ? collaborationTaskMetadata(display.collaboration) : {}),
          ...voiceUserFields(payload, blockId),
        } }
      : {}),
    createdAt: nowIso,
    providerId: ctx.providerId ?? 'codex',
  }
}

function voiceUserFields(payload: Record<string, unknown>, blockId: string): { source?: 'doubao-voice' | 'gemini-voice'; codexTimeline: CodexTimelineMetadata } | undefined {
  const voice = voiceUserMetadata(payload, blockId)
  if (!voice) return undefined
  return { ...(voice.source ? { source: voice.source } : {}), codexTimeline: voice.codexTimeline }
}

function withVoiceUserMetadata(message: ChatMessage, payload: Record<string, unknown>): ChatMessage {
  const voice = voiceUserFields(payload, message.id)
  if (!voice) return message
  if (voiceDelegationTurnId(message)) return message
  return { ...message, metadata: { ...message.metadata, ...voice } }
}

function assistantMessage(ctx: NodeSessionEventMapContext, blockId: string, nowIso: string, delegationTurnId: string | null): ChatMessage {
  return {
    id: blockId,
    role: 'assistant',
    status: 'streaming',
    content: [],
    createdAt: nowIso,
    providerId: ctx.providerId ?? 'codex',
    ...(delegationTurnId ? { metadata: { codexTimeline: { provenance: 'realtime-delegated', turnId: delegationTurnId } } } : {}),
  }
}

function withDelegationStamp(event: AgentEvent, delegationTurnId: string | null): AgentEvent {
  if (!delegationTurnId || event.type !== 'message_start' || event.message.role !== 'assistant') return event
  if (event.message.metadata?.codexTimeline?.provenance === 'realtime-delegated') return event
  return {
    ...event,
    message: {
      ...event.message,
      metadata: {
        ...event.message.metadata,
        codexTimeline: { provenance: 'realtime-delegated', turnId: delegationTurnId },
      },
    },
  }
}

function mapAgentStatus(status: string | undefined, fallback: AgentStatus): AgentStatus {
  if (status === 'streaming' || status === 'idle' || status === 'error' || status === 'background') {
    return status
  }
  // Node mid-turn / durable statuses that don't exist on AgentStatus.
  if (status === 'interrupted' || status === 'ended' || status === 'unknown') return 'idle'
  return fallback
}

/**
 * Stateful mapper: tracks which assistant blockIds already emitted `message_start`
 * so consecutive `session.assistant_delta` events only produce content deltas.
 */
export function createNodeSessionEventMapper(ctx: NodeSessionEventMapContext): NodeSessionEventMapper {
  const startedAssistantIds = new Set<string>()
  const completedAssistantIds = new Set<string>()
  let lastAssistantId: string | null = null
  let rawTerminalThisTurn = false
  /** Set by a voice user row so the next assistant inherits the voice card's turn. */
  let delegationTurnId: string | null = null
  /** The command the running turn's message sent; names the output the wire leaves unnamed. */
  let pendingSlashCommand = ''
  const nowIso = ctx.nowIso ?? (() => new Date().toISOString())
  const noteUser = (message: ChatMessage, queued: boolean): void => {
    const turnId = voiceDelegationTurnId(message)
    if (queued) {
      if (turnId) delegationTurnId = turnId
      return
    }
    delegationTurnId = turnId
  }

  /**
   * One sticky assistant message per turn for chat UI parity.
   * Claude may emit tools before any text block, and text blockIds from the
   * print stream differ from SessionRuntime's transcript assistant id — route
   * all turn content onto the first opened message.
   */
  const ensureAssistant = (
    push: (event: AgentEvent, positioned?: boolean) => void,
    preferredId?: string,
  ): string => {
    if (lastAssistantId) return lastAssistantId
    const id = preferredId && preferredId.length > 0
      ? preferredId
      : `assistant-${ctx.sessionId}`
    if (!startedAssistantIds.has(id)) {
      startedAssistantIds.add(id)
      // Unpositioned: the envelope's own event, which follows, carries its seq,
      // and a reducer would take a second event at the same seq for a replay.
      push(withDelegationStamp({
        type: 'message_start',
        message: assistantMessage(ctx, id, nowIso(), delegationTurnId),
      }, delegationTurnId), false)
    }
    lastAssistantId = id
    return id
  }

  const mapOne = (envelope: EnvironmentEventEnvelope): AgentEvent[] => {
    // Only session aggregate events for this session (tolerate broader logs).
    if (envelope.aggregateType && envelope.aggregateType !== 'session') return []
    if (envelope.aggregateId && envelope.aggregateId !== ctx.sessionId) return []

    const eventType = envelope.eventType
    const payload = asRecord(envelope.payload)
    const out: AgentEvent[] = []
    const push = (event: AgentEvent, positioned = true) => {
      // Provider agent events keep the lifetime they already carry. A missing
      // one stays turn-scoped. Node-owned permission, question, and plan rows
      // set lifetime when they are built.
      // The envelope time is when the node logged the event, not when this client saw it.
      out.push(stamp(stampCompletedAt(event, new Date(envelope.timestamp).toISOString()), ctx, positioned ? envelope : undefined))
    }

    switch (eventType) {
      case SESSION_DURABLE_EVENT.created:
      case SESSION_DURABLE_EVENT.settingsChanged: {
        const claudeFastMode = asBool(payload.claudeFastMode)
        const serviceTier = payload.serviceTier === null ? null : asString(payload.serviceTier)
        // A client's patch reaches the others, and the read model, as the mode it set.
        const permissionMode = asString(payload.permissionMode) as PermissionMode | undefined
        const preset = asString(payload.permissionPreset)
        const permissionPreset = isCodexPermissionPreset(preset) ? preset : undefined
        if (claudeFastMode !== undefined || serviceTier !== undefined || permissionMode || permissionPreset) {
          push({
            type: 'agent_setting_change',
            patch: {
              ...(claudeFastMode !== undefined ? { claudeFastMode } : {}),
              ...(serviceTier !== undefined ? { selectedCodexServiceTier: serviceTier } : {}),
              ...(permissionMode ? { permissionMode } : {}),
              ...(permissionPreset ? { selectedCodexPermissionPreset: permissionPreset } : {}),
            },
          })
        }
        break
      }
      case SESSION_DURABLE_EVENT.userMessage: {
        const blockId = asString(payload.blockId) ?? `user-${envelope.eventId}`
        const text = asString(payload.text) ?? ''
        const carried = (payload.message as ChatMessage | undefined)?.role === 'user'
          && typeof (payload.message as ChatMessage).id === 'string' && Array.isArray((payload.message as ChatMessage).content)
          ? payload.message as ChatMessage
          : nodeUserMessage(ctx, blockId, text, nowIso(), payload)
        const message = withVoiceUserMetadata(carried, payload)
        noteUser(message, payload.queued === true)
        if (payload.queued === true) break
        pendingSlashCommand = pendingSlashCommandFrom(text)
        if (ctx.skipUserMessage && payload.echoUserMessage !== true) break
        push({ type: 'user_message_appended', message })
        break
      }

      case SESSION_DURABLE_EVENT.turnStarted: {
        // New turn: drop sticky assistant so the next content opens a fresh message.
        lastAssistantId = null
        rawTerminalThisTurn = false
        push({
          type: 'status_change',
          status: mapAgentStatus(asString(payload.status), 'streaming'),
        })
        break
      }

      case SESSION_DURABLE_EVENT.agentEvent: {
        const rawEvent = asRecord(payload.event)
        const type = asString(rawEvent.type)
        if (!type) break

        // Routing metadata belongs to the receiving desktop connection, never
        // to the remote harness payload.
        const eventRecord = { ...rawEvent }
        delete eventRecord.projectPath
        delete eventRecord.sessionId
        delete eventRecord.draftSessionId
        delete eventRecord.seq
        delete eventRecord.epoch
        const event = eventRecord as AgentEvent
        // A host patch targets an existing historical row; it must not open a new assistant turn.
        if (event.type === 'mcp_app_updated' || event.type === 'transcript_replaced') { push(event); break }
        const rawMessageId = type === 'message_start'
          ? asString(asRecord(eventRecord.message).id)
          : asString(eventRecord.messageId)

        // `event` is narrowed past transcript rows above; the stamp helper returns the full union.
        let outgoing: AgentEvent = event
        if (type === 'message_start' && rawMessageId) {
          startedAssistantIds.add(rawMessageId)
          lastAssistantId = rawMessageId
          outgoing = withDelegationStamp(event, delegationTurnId)
        } else if (rawMessageId) {
          // A harness can finish a message and start the next one in the same
          // node turn (Claude taking queued input after a result). The finished
          // message takes no more content, so the new id opens its own row.
          if (lastAssistantId && completedAssistantIds.has(lastAssistantId) && !startedAssistantIds.has(rawMessageId)) {
            lastAssistantId = null
          }
          ensureAssistant(push, rawMessageId)
        }
        if (event.type === 'slash_command_output') {
          if (!event.command && pendingSlashCommand) outgoing = { ...event, command: pendingSlashCommand }
          pendingSlashCommand = ''
        }

        push(outgoing)
        if (
          rawMessageId
          && (type === 'message_complete' || type === 'message_error' || type === 'message_interrupted')
        ) {
          completedAssistantIds.add(rawMessageId)
          rawTerminalThisTurn = true
        }
        break
      }

      case SESSION_DURABLE_EVENT.assistantDelta: {
        const wireBlockId = asString(payload.blockId)
        const messageId = ensureAssistant(push, wireBlockId ?? `assistant-${envelope.eventId}`)
        const delta = asString(payload.delta) ?? asString(payload.text) ?? ''
        // Tolerate empty deltas (heartbeats / flushes) without emitting noise.
        if (delta) {
          push({
            type: 'content_delta',
            messageId,
            delta: { type: 'text', text: delta },
          })
        }
        break
      }

      case SESSION_DURABLE_EVENT.assistantText: {
        // Optional mid-turn full snapshot (onEvent text.final). Prefer when no
        // deltas were seen yet; otherwise skip to avoid doubling streamed text.
        const wireBlockId = asString(payload.blockId)
        const text = asString(payload.text) ?? ''
        const first = lastAssistantId == null
        const messageId = ensureAssistant(push, wireBlockId ?? `assistant-${envelope.eventId}`)
        if (first && text) {
          push({
            type: 'content_delta',
            messageId,
            delta: { type: 'text', text },
          })
        }
        break
      }

      case SESSION_DURABLE_EVENT.assistantMessage: {
        const wireBlockId = asString(payload.blockId)
        if (wireBlockId && completedAssistantIds.has(wireBlockId)) break
        const text = asString(payload.text)
        const wasOpen = lastAssistantId != null
        const messageId = ensureAssistant(push, wireBlockId ?? `assistant-${envelope.eventId}`)
        // Snapshot-only path (no prior deltas): seed full text on the message.
        if (!wasOpen && text) {
          push({
            type: 'content_delta',
            messageId,
            delta: { type: 'text', text },
          })
        }
        push({ type: 'message_complete', messageId })
        break
      }

      case SESSION_DURABLE_EVENT.toolStarted: {
        const toolUseId = asString(payload.toolUseId) ?? envelope.eventId
        const toolName = asString(payload.toolName) ?? 'tool'
        const input = coerceToolInput(payload.input)
        const parentToolUseId = asString(payload.parentToolUseId) ?? null
        const messageId = ensureAssistant(push, `assistant-${envelope.eventId}`)
        push({
          type: 'content_delta',
          messageId,
          delta: {
            type: 'tool_use',
            toolUseId,
            toolName,
            input,
            status: 'streaming',
            parentToolUseId,
          },
        })
        break
      }

      case SESSION_DURABLE_EVENT.toolInputDelta: {
        const toolUseId = asString(payload.toolUseId) ?? envelope.eventId
        const partialJson =
          asString(payload.inputDelta)
          ?? asString(payload.partialJson)
          ?? (typeof payload.input === 'string' ? payload.input : '')
        if (!partialJson) break
        const messageId = ensureAssistant(push, `assistant-${envelope.eventId}`)
        push({
          type: 'tool_input_delta',
          messageId,
          toolUseId,
          partialJson,
          parentToolUseId: asString(payload.parentToolUseId) ?? null,
        })
        break
      }

      case SESSION_DURABLE_EVENT.toolCompleted:
      case SESSION_DURABLE_EVENT.toolFailed: {
        const toolUseId = asString(payload.toolUseId) ?? envelope.eventId
        const toolName = asString(payload.toolName) ?? 'tool'
        const output = asString(payload.output) ?? ''
        const isError =
          eventType === SESSION_DURABLE_EVENT.toolFailed || asBool(payload.isError) === true
        const messageId = ensureAssistant(push, `assistant-${envelope.eventId}`)
        // Mark the tool_use block complete before attaching the result summary.
        push({
          type: 'content_delta',
          messageId,
          delta: {
            type: 'tool_use',
            toolUseId,
            toolName,
            input: coerceToolInput(payload.input),
            status: 'complete',
            parentToolUseId: asString(payload.parentToolUseId) ?? null,
          },
        })
        push({
          type: 'content_delta',
          messageId,
          delta: {
            type: 'tool_result',
            toolUseId,
            summary: output || (isError ? 'failed' : 'done'),
            isError,
            parentToolUseId: asString(payload.parentToolUseId) ?? null,
          },
        })
        break
      }

      case SESSION_DURABLE_EVENT.turnCompleted: {
        if (rawTerminalThisTurn) {
          lastAssistantId = null
          rawTerminalThisTurn = false
          break
        }
        lastAssistantId = null
        push({
          type: 'status_change',
          status: mapAgentStatus(asString(payload.status), 'idle'),
        })
        break
      }

      case SESSION_DURABLE_EVENT.turnInterrupted: {
        if (rawTerminalThisTurn) {
          lastAssistantId = null
          rawTerminalThisTurn = false
          break
        }
        // After a node restart the interrupted message is named in the event.
        const interruptedId = lastAssistantId ?? asString(payload.messageId)
        if (interruptedId) {
          push({ type: 'message_interrupted', messageId: interruptedId,
            ...(typeof payload.reason === 'string' ? { reason: payload.reason } : {}) })
        }
        lastAssistantId = null
        push({ type: 'status_change', status: 'idle' })
        break
      }

      case SESSION_DURABLE_EVENT.turnError: {
        if (rawTerminalThisTurn) {
          lastAssistantId = null
          rawTerminalThisTurn = false
          break
        }
        const message = asString(payload.message) ?? 'remote turn failed'
        // A turn can fail before any assistant content exists (harness process
        // exits during spawn). Open a block so the reason is visible instead of
        // leaving the UI on a bare error status with no message.
        const errorId = ensureAssistant(push)
        push({ type: 'message_error', messageId: errorId, error: message, errorInfo: buildAgentErrorInfo(message) })
        lastAssistantId = null
        push({ type: 'status_change', status: 'error' })
        break
      }

      case SESSION_DURABLE_EVENT.statusChanged: {
        push({
          type: 'status_change',
          status: mapAgentStatus(asString(payload.status), 'idle'),
        })
        break
      }

      case SESSION_DURABLE_EVENT.permissionRequested: {
        const interactionId =
          asString(payload.interactionId) ?? asString(payload.requestId) ?? envelope.eventId
        const toolName = asString(payload.toolName) ?? 'tool'
        const requestKind = asString(payload.requestKind)
        const sessionAgentsConfirm =
          payload.sessionAgentsConfirm && typeof payload.sessionAgentsConfirm === 'object'
            ? (payload.sessionAgentsConfirm as PermissionRequest['sessionAgentsConfirm'])
            : undefined
        const sessionCleanupConfirm =
          payload.sessionCleanupConfirm && typeof payload.sessionCleanupConfirm === 'object'
            ? (payload.sessionCleanupConfirm as PermissionRequest['sessionCleanupConfirm'])
            : undefined
        // Rebuilt field-by-field, so every prompt payload has to be let through explicitly or
        // the remote client renders an empty shell.
        const webmcpTrustConfirm =
          payload.webmcpTrustConfirm && typeof payload.webmcpTrustConfirm === 'object'
            ? (payload.webmcpTrustConfirm as PermissionRequest['webmcpTrustConfirm'])
            : undefined
        const configConfirm =
          payload.configConfirm && typeof payload.configConfirm === 'object'
            ? (payload.configConfirm as PermissionRequest['configConfirm'])
            : undefined
        const automationConfirm =
          payload.automationConfirm && typeof payload.automationConfirm === 'object'
            ? (payload.automationConfirm as PermissionRequest['automationConfirm'])
            : undefined
        const request: PermissionRequest = {
          requestId: interactionId,
          lifetime: 'session',
          toolName,
          toolUseId: asString(payload.toolUseId),
          input: asRecord(payload.input),
          ...(asString(payload.decisionReason) ? { decisionReason: asString(payload.decisionReason)! } : {}),
          ...(asString(payload.blockedPath) ? { blockedPath: asString(payload.blockedPath)! } : {}),
          ...(payload.requiresHumanApproval === true ? { requiresHumanApproval: true } : {}),
          ...(payload.defaultToNo === true ? { defaultToNo: true } : {}),
          allowAlwaysAllow:
            payload.requiresHumanApproval === true ? false :
            requestKind === 'session_agents_confirm'
              || requestKind === 'session_cleanup_confirm'
              || requestKind === 'config_confirm'
              || requestKind === 'automation_confirm'
              ? false
              : payload.allowAlwaysAllow !== false,
          ...(requestKind
            ? {
                requestKind: requestKind as PermissionRequest['requestKind'],
              }
            : {}),
          ...(asString(payload.serverName) ? { serverName: asString(payload.serverName)! } : {}),
          ...(asString(payload.message) ? { message: asString(payload.message)! } : {}),
          ...(payload.permissionDetails && typeof payload.permissionDetails === 'object'
            ? { permissionDetails: payload.permissionDetails as PermissionRequest['permissionDetails'] }
            : {}),
          ...(sessionAgentsConfirm ? { sessionAgentsConfirm } : {}),
          ...(sessionCleanupConfirm ? { sessionCleanupConfirm } : {}),
          ...(webmcpTrustConfirm ? { webmcpTrustConfirm } : {}),
          ...(configConfirm ? { configConfirm } : {}),
          ...(automationConfirm ? { automationConfirm } : {}),
          ...(payload.inputRequest && typeof payload.inputRequest === 'object'
            ? { inputRequest: payload.inputRequest as PermissionRequest['inputRequest'] }
            : {}),
          ...(payload.schemaForm && typeof payload.schemaForm === 'object' ? { schemaForm: payload.schemaForm as PermissionRequest['schemaForm'], allowAlwaysAllow: false } : {}),
          ...(Array.isArray(payload.elicitationForm) ? { elicitationForm: payload.elicitationForm as PermissionRequest['elicitationForm'] } : {}),
          ...(asString(payload.subtitle) ? { subtitle: asString(payload.subtitle)! } : {}),
          ...(['low', 'medium', 'high'].includes(String(payload.riskLevel)) ? { riskLevel: payload.riskLevel as PermissionRequest['riskLevel'] } : {}),
          ...(typeof payload.supportsAlwaysPersist === 'boolean' ? { supportsAlwaysPersist: payload.supportsAlwaysPersist } : {}),
        }
        push({ type: 'permission_request', request })
        break
      }

      case SESSION_DURABLE_EVENT.permissionResponded:
      case SESSION_DURABLE_EVENT.permissionTimeout:
      case SESSION_DURABLE_EVENT.permissionAborted: {
        const interactionId =
          asString(payload.interactionId) ?? asString(payload.requestId) ?? envelope.eventId
        const decision = asString(payload.decision)
        const approved = decision === 'allow' || decision === 'allow_always'
        push({
          type: 'interaction_resolved',
          interactionType: 'permission',
          requestId: interactionId,
          approved,
        })
        break
      }

      case SESSION_DURABLE_EVENT.questionRequested: {
        const request = mapQuestionRequest(payload, envelope.eventId)
        if (request) push({ type: 'ask_user_question', request })
        break
      }

      case SESSION_DURABLE_EVENT.questionResponded:
      case SESSION_DURABLE_EVENT.questionTimeout:
      case SESSION_DURABLE_EVENT.questionAborted: {
        const interactionId =
          asString(payload.interactionId) ?? asString(payload.requestId) ?? envelope.eventId
        push({
          type: 'interaction_resolved',
          interactionType: 'question',
          requestId: interactionId,
          approved: eventType === SESSION_DURABLE_EVENT.questionResponded,
        })
        break
      }

      case SESSION_DURABLE_EVENT.planRequested: {
        const request = mapPlanRequest(payload, envelope.eventId)
        if (request) push({ type: 'plan_approval', request })
        break
      }

      case SESSION_DURABLE_EVENT.planResponded:
      case SESSION_DURABLE_EVENT.planTimeout:
      case SESSION_DURABLE_EVENT.planAborted: {
        const interactionId =
          asString(payload.interactionId) ?? asString(payload.requestId) ?? envelope.eventId
        const decision = asString(payload.decision)
        const approved = decision === 'approve' || decision === 'approved'
        push({
          type: 'interaction_resolved',
          interactionType: 'plan_approval',
          requestId: interactionId,
          approved,
          ...(asString(payload.feedback) ? { feedback: asString(payload.feedback) } : {}),
        })
        break
      }

      case SESSION_DURABLE_EVENT.renamed: {
        const title = asString(payload.title)
        if (title != null) {
          const sourceRaw = asString(payload.source)
          const source = sourceRaw === 'agent' || sourceRaw === 'user' ? sourceRaw : 'user'
          push({
            type: 'session_title_changed',
            sessionId: ctx.sessionId,
            title,
            source,
          })
        }
        break
      }

      case SESSION_DURABLE_EVENT.closed:
      case SESSION_DURABLE_EVENT.removed: {
        push({ type: 'status_change', status: 'idle' })
        break
      }

      case SESSION_DURABLE_EVENT.reconciled:
      case SESSION_DURABLE_EVENT.uiFlags:
      case SESSION_DURABLE_EVENT.tagsChanged:
        // Lifecycle/metadata only — no chat stream side effects yet.
        break

      default:
        // Tolerate unknown / future rich events without throwing.
        break
    }

    return out
  }

  return {
    map: mapOne,
    currentAssistantMessageId: () => lastAssistantId,
  }
}

/** Map a batch of envelopes in order (shared mapper state). */
export function mapNodeSessionEvents(
  envelopes: EnvironmentEventEnvelope[],
  ctx: NodeSessionEventMapContext,
): AgentEvent[] {
  const mapper = createNodeSessionEventMapper(ctx)
  const out: AgentEvent[] = []
  for (const envelope of envelopes) {
    out.push(...mapper.map(envelope))
  }
  return out
}
